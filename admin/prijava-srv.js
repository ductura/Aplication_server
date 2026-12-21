// Platform admin login issued by Institution_server (ARH-S7b, decision O1:
// one identity model, AAI + FIDO2 in Institution_server; only an operator
// may raise instances here). Off unless DUCTURA_ADMIN_PRIJAVA_SRV=1.
//
// The flow is a one-time code with a server-to-server exchange:
//   1. GET /api/admin/prijava/srv: a fresh state goes into a short cookie and
//      the browser is sent to Institution_server, POCETAK_PUTANJA?state=...
//   2. Institution_server checks its own session, operator membership and the
//      fresh FIDO2 confirmation, then sends the browser back to
//      /api/admin/prijava/srv/povratak?code=...&state=...
//   3. The code is redeemed once, server to server, at RAZMJENA_PUTANJA with
//      DUCTURA_OPERATOR_EXCHANGE_TOKEN (the same name and value as on
//      Institution_server); the answer names the operator's account id. Any
//      answer but 200 is a refusal.
//   4. This server writes the trail row and issues its own short session.
// No password is involved here. Paths, body and answers follow the contract of
// Institution_server (ARH-S7c, Institution_server #1868 and #1872).
import { randomBytes, timingSafeEqual } from "node:crypto";

import {
  SRV_SUBJEKT,
  izdajSrvToken,
  kolacicPrijave,
  prijavaIzSrv,
  tajna,
} from "../lib/admin-sesija.js";
import { procitajOgranicenoTijelo } from "../lib/ograniceno-tijelo.js";
import { zapisiTrag } from "./trag.js";

export const POCETAK_PUTANJA = "/api/v1/ops/aps-prijava";
export const RAZMJENA_PUTANJA = "/internal/v1/operator-prijava/iskoristi";
export const STATE_KOLACIC = "ductura_admin_srv_state";
const STATE_PUTANJA = "/api/admin/prijava/srv";
const STATE_TRAJANJE_S = 300;
const SLUCAJNO = /^[A-Za-z0-9_-]{43}$/;
const MAX_ODGOVOR = 4 * 1024;
const TIMEOUT_MS = 10_000;
// Institution_server's FIDO2 confirmation of a session lasts 15 minutes.
const FIDO2_SVJEZINA_MS = 15 * 60 * 1000;
const NO_STORE = { "Cache-Control": "no-store" };

const json = (body, status, kolacici = []) => {
  const headers = new Headers(NO_STORE);
  for (const k of kolacici) headers.append("Set-Cookie", k);
  return Response.json(body, { status, headers });
};

const stateAtributi = () =>
  `HttpOnly; SameSite=Lax; Path=${STATE_PUTANJA}${process.env.NODE_ENV === "production" ? "; Secure" : ""}`;
const kolacicStatea = (state) => `${STATE_KOLACIC}=${state}; Max-Age=${STATE_TRAJANJE_S}; ${stateAtributi()}`;
const brisanjeStatea = () => `${STATE_KOLACIC}=; Max-Age=0; ${stateAtributi()}`;

function bazniUrl(vrijednost, ime) {
  let u;
  try {
    u = new URL(vrijednost);
  } catch {
    throw new Error(`${ime} nije zadan ili nije ispravan URL`);
  }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password || u.search || u.hash) {
    throw new Error(`${ime} mora biti http(s) URL bez korisnika, upita i sidra`);
  }
  return `${u.origin}${u.pathname.replace(/\/+$/, "")}`;
}

/**
 * Where the browser and this server reach Institution_server for the login.
 * @returns {{javniUrl: string, interniUrl: string, token: string}}
 */
export function srvKonfiguracija(env = process.env) {
  const token = env.DUCTURA_OPERATOR_EXCHANGE_TOKEN;
  if (typeof token !== "string" || token.length < 32 || !/^[!-~]+$/.test(token)) {
    throw new Error("DUCTURA_OPERATOR_EXCHANGE_TOKEN nije zadan (najmanje 32 znaka)");
  }
  if (token === env.DUCTURA_PROVISIONING_TOKEN) {
    throw new Error("DUCTURA_OPERATOR_EXCHANGE_TOKEN mora se razlikovati od DUCTURA_PROVISIONING_TOKEN");
  }
  return {
    javniUrl: bazniUrl(env.INSTITUTION_SERVER_PUBLIC_URL, "INSTITUTION_SERVER_PUBLIC_URL"),
    interniUrl: bazniUrl(env.INSTITUTION_SERVER_URL, "INSTITUTION_SERVER_URL"),
    token,
  };
}

function vrijednostiKolacica(cookieHeader, ime) {
  if (typeof cookieHeader !== "string") return [];
  const out = [];
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq !== -1 && part.slice(0, eq).trim() === ime) out.push(part.slice(eq + 1).trim());
  }
  return out;
}

const isti = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Common refusals before anything else runs; null when the flow may go on. */
function predUvjeti(konfiguriraj) {
  if (!prijavaIzSrv()) return { odbij: new Response(null, { status: 404, headers: NO_STORE }) };
  if (!tajna()) return { odbij: json({ greska: "prijava_nije_dostupna" }, 503) };
  try {
    return { konfiguracija: konfiguriraj() };
  } catch {
    return { odbij: json({ greska: "prijava_nije_dostupna" }, 503) };
  }
}

/** GET /api/admin/prijava/srv */
export function napraviPocetak({ konfiguriraj = srvKonfiguracija, slucajno = () => randomBytes(32) } = {}) {
  return function GET() {
    const { odbij, konfiguracija } = predUvjeti(konfiguriraj);
    if (odbij) return odbij;
    const state = slucajno().toString("base64url");
    const headers = new Headers(NO_STORE);
    headers.set("Location", `${konfiguracija.javniUrl}${POCETAK_PUTANJA}?state=${state}`);
    headers.append("Set-Cookie", kolacicStatea(state));
    return new Response(null, { status: 303, headers });
  };
}

/**
 * The redeemed identity, or the closed reason it was refused.
 * @returns {Promise<{subjekt: string, istjeceMs: number} | {odbijeno: "kod" | "uloga" | "odgovor" | "token" | "nedostupno"}>}
 */
export async function iskoristiKod({ code, state }, { interniUrl, token }, { dohvati = fetch, sad = Date.now } = {}) {
  let res;
  let tijelo;
  try {
    res = await dohvati(`${interniUrl}${RAZMJENA_PUTANJA}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ code, state }),
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    tijelo = res.status === 200 ? await procitajOgranicenoTijelo(res, MAX_ODGOVOR) : null;
  } catch {
    return { odbijeno: "nedostupno" };
  }
  // 410: unknown, used or expired code, another state or a revoked operator.
  // 401: Institution_server refuses this server's token (configuration).
  // 400: this side sent a malformed body. 404: the exchange is not configured
  // there. Anything else but 200 is a refusal too.
  const s = res.status;
  if (s === 410) return { odbijeno: "kod" };
  if (s === 401) return { odbijeno: "token" };
  if (s === 400) return { odbijeno: "odgovor" };
  if (s !== 200) return { odbijeno: "nedostupno" };
  let o;
  try {
    o = tijelo === null ? null : JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(tijelo));
  } catch {
    return { odbijeno: "odgovor" };
  }
  if (o === null || typeof o !== "object" || Array.isArray(o)) return { odbijeno: "odgovor" };
  const kljucevi = Object.keys(o).sort().join(",");
  if (kljucevi !== "fido2PotvrdenoU,istjece,subjekt,uloga") return { odbijeno: "odgovor" };
  const subjekt = typeof o.subjekt === "string" ? o.subjekt.toLowerCase() : "";
  if (!SRV_SUBJEKT.test(subjekt)) return { odbijeno: "odgovor" };
  // Only an operator raises instances (decision of 21 Dec 2026); an
  // application admin of Institution_server is refused here.
  if (o.uloga !== "operator") return { odbijeno: "uloga" };
  const istjeceMs = typeof o.istjece === "string" ? Date.parse(o.istjece) : NaN;
  const potvrdaMs = typeof o.fido2PotvrdenoU === "string" ? Date.parse(o.fido2PotvrdenoU) : NaN;
  const now = sad();
  if (!Number.isFinite(istjeceMs) || !Number.isFinite(potvrdaMs)) return { odbijeno: "odgovor" };
  if (potvrdaMs > now + 60_000 || potvrdaMs < now - FIDO2_SVJEZINA_MS) return { odbijeno: "odgovor" };
  if (istjeceMs <= now) return { odbijeno: "odgovor" };
  return { subjekt, istjeceMs };
}

const STATUS = { kod: 401, uloga: 403, odgovor: 502, token: 503, nedostupno: 503 };
const GRESKA = {
  kod: "prijava_istekla",
  uloga: "nije_operater",
  odgovor: "prijava_nije_dostupna",
  token: "prijava_nije_dostupna",
  nedostupno: "prijava_nije_dostupna",
};

/** GET /api/admin/prijava/srv/povratak */
export function napraviPovratak({
  konfiguriraj = srvKonfiguracija,
  iskoristi = iskoristiKod,
  zapisi = zapisiTrag,
  sad = Date.now,
} = {}) {
  return async function GET(request) {
    const { odbij, konfiguracija } = predUvjeti(konfiguriraj);
    if (odbij) return odbij;
    // The state cookie is single use: it is cleared on every answer below.
    const obrisi = brisanjeStatea();
    const upit = new URL(request.url).searchParams;
    const code = upit.getAll("code");
    const state = upit.getAll("state");
    const kolacic = vrijednostiKolacica(request.headers.get("cookie"), STATE_KOLACIC);
    const ispravno =
      code.length === 1 && state.length === 1 && kolacic.length === 1
      && SLUCAJNO.test(code[0]) && SLUCAJNO.test(state[0]) && SLUCAJNO.test(kolacic[0])
      && isti(state[0], kolacic[0]);
    if (!ispravno) return json({ greska: "neispravan_povratak" }, 400, [obrisi]);

    const r = await iskoristi({ code: code[0], state: state[0] }, konfiguracija, { sad });
    if (r.odbijeno) {
      if (r.odbijeno !== "kod") console.error(JSON.stringify({ event: "admin_prijava_srv", razlog: r.odbijeno }));
      const tijelo = { greska: GRESKA[r.odbijeno] };
      if (r.odbijeno === "kod") tijelo.poruka = "Prijava je istekla, pokušaj ponovno.";
      return json(tijelo, STATUS[r.odbijeno], [obrisi]);
    }
    let sesija;
    try {
      sesija = izdajSrvToken(r.subjekt, r.istjeceMs, sad());
    } catch (err) {
      if (err instanceof RangeError) return json({ greska: "prijava_neuspjesna" }, 401, [obrisi]);
      throw err;
    }
    // No session without its row in admin.trag_radnji (ARH-S7).
    await zapisi({ akter: r.subjekt, radnja: "prijava", pojedinosti: { identitet: "srv" } });
    const headers = new Headers(NO_STORE);
    headers.set("Location", "/");
    headers.append("Set-Cookie", kolacicPrijave(sesija.token, sesija.maxAgeS));
    headers.append("Set-Cookie", obrisi);
    return new Response(null, { status: 303, headers });
  };
}
