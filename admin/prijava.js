// Handlers of /api/admin/prijava, /api/admin/odjava and /api/admin/ja
// (contract Ductus#2028 c.6993786629 §3.4). A platform admin signs in with a
// user name and a password; the answer to every failed attempt is the same
// 401 prijava_neuspjesna, and the password hash is checked even when the name
// does not exist. Attempts are limited per name and per client address; the
// address comes from Aplication_front together with DUCTURA_ADMIN_FRONT_TOKEN
// (lib/adresa-klijenta.js), never from a forwarding header.
//
// O1 (ARH-S7): this local password login is outside provisioning; the identity
// of an operator moves to Institution_server (AAI + FIDO2). Kept until then,
// see docs/arh-s7-trag-radnji.md.
import { dohvatiPool } from "../institutions/db.js";
import {
  KORISNICKO_IME,
  adminIzZahtjeva,
  izdajToken,
  kolacicOdjave,
  kolacicPrijave,
  prijavaIzSrv,
  tajna,
} from "../lib/admin-sesija.js";
import { BEZ_ADRESE, BEZ_DOKAZA, klijentIzZahtjeva } from "../lib/adresa-klijenta.js";
import { procitajOgranicenTekst } from "../lib/ograniceno-tijelo.js";
import { MAX_DULJINA, lazniHash, provjeriLozinku } from "./lozinka.js";
import { OgranicenjePokusaja } from "./ogranicenje.js";
import { zapisiTrag } from "./trag.js";

export const MAX_TIJELO = 4 * 1024;
const NO_STORE = { "Cache-Control": "no-store" };
const POLJA = new Set(["korisnickoIme", "lozinka"]);

const json = (body, status, headers = {}) => Response.json(body, { status, headers: { ...NO_STORE, ...headers } });

/** Trim and lower case; null unless the result is a valid user name. */
export function normalizirajIme(ime) {
  if (typeof ime !== "string" || ime.length > 200) return null;
  const n = ime.trim().toLowerCase();
  return KORISNICKO_IME.test(n) ? n : null;
}

async function nadjiHashIzBaze(korisnickoIme) {
  const { rows } = await dohvatiPool().query(
    "SELECT lozinka_hash FROM admin.platform_admin WHERE korisnicko_ime = $1",
    [korisnickoIme],
  );
  return rows[0]?.lozinka_hash ?? null;
}

const zadanoOgranicenje = new OgranicenjePokusaja();
// Requests without a known address share a key, so it allows far more attempts:
// it only bounds the work of hashing, and the limit per name still holds.
const zadanoZajednicko = new OgranicenjePokusaja({ najvise: 100 });

/** Reserves an attempt by name and by client, or none of them. */
function zauzmiPokusaj({ ime, klijent, ogranicenje, zajednicko, now }) {
  const poImenu = ime ? [`ime:${ime}`] : [];
  if (klijent !== BEZ_ADRESE && klijent !== BEZ_DOKAZA) return ogranicenje.zauzmi([`ip:${klijent}`, ...poImenu], now);
  const skupno = zajednicko.zauzmi([klijent], now);
  if (!skupno.dopusteno) return skupno;
  const pokusaj = ogranicenje.zauzmi(poImenu, now);
  if (!pokusaj.dopusteno) {
    skupno.otpusti();
    return pokusaj;
  }
  return {
    dopusteno: true,
    otpusti: () => {
      pokusaj.otpusti();
      skupno.otpusti();
    },
  };
}

export function napraviPrijavu({
  nadjiHash = nadjiHashIzBaze,
  ogranicenje = zadanoOgranicenje,
  zajednicko = zadanoZajednicko,
  provjeri = provjeriLozinku,
  sad = Date.now,
  zapisi = zapisiTrag,
} = {}) {
  return async function POST(request) {
    // With the login from Institution_server on, the local password login is off.
    if (prijavaIzSrv()) return json({ greska: "nije_dostupno" }, 404);
    if (!tajna()) return json({ greska: "prijava_nije_dostupna" }, 503);
    if (!/^application\/json\s*(;|$)/i.test(request.headers.get("content-type") ?? "")) {
      return json({ greska: "ocekuje_se_json" }, 415);
    }
    let ulaz;
    try {
      const tekst = await procitajOgranicenTekst(request, MAX_TIJELO);
      if (tekst === null) return json({ greska: "prevelik_zahtjev" }, 413);
      ulaz = JSON.parse(tekst);
    } catch {
      return json({ greska: "neispravan_json" }, 400);
    }

    const objekt = ulaz !== null && typeof ulaz === "object" && !Array.isArray(ulaz);
    const ime = objekt ? normalizirajIme(ulaz.korisnickoIme) : null;
    const klijent = klijentIzZahtjeva(request, process.env.DUCTURA_ADMIN_FRONT_TOKEN);
    const pokusaj = zauzmiPokusaj({ ime, klijent, ogranicenje, zajednicko, now: sad() });
    if (!pokusaj.dopusteno) {
      return json({ greska: "previse_pokusaja" }, 429, { "Retry-After": String(pokusaj.retryAfterS) });
    }

    const lozinka = objekt ? ulaz.lozinka : undefined;
    const ispravanOblik = objekt && ime !== null
      && Object.keys(ulaz).every((k) => POLJA.has(k))
      && typeof lozinka === "string" && lozinka.length >= 1 && lozinka.length <= MAX_DULJINA;
    const hash = ispravanOblik ? await nadjiHash(ime) : null;
    // Always one argon2id verification, so the answer takes as long for an
    // unknown name or a malformed body as for a wrong password.
    const tocna = await provjeri(ispravanOblik ? lozinka : "-", hash ?? (await lazniHash()));
    if (!ispravanOblik || hash === null || !tocna) return json({ greska: "prijava_neuspjesna" }, 401);

    pokusaj.otpusti();
    // No session without its row in admin.trag_radnji: a failed write throws
    // and the answer is 500 without a cookie.
    await zapisi({ akter: ime, radnja: "prijava" });
    return json({ korisnickoIme: ime }, 200, { "Set-Cookie": kolacicPrijave(izdajToken(ime, sad())) });
  };
}

/** Logout always clears the cookie; the trail row of a signed-in admin is best effort. */
export function napraviOdjavu({ zapisi = zapisiTrag } = {}) {
  return async function POST(request) {
    const admin = adminIzZahtjeva(request);
    if (admin) {
      try {
        await zapisi({ akter: admin.korisnickoIme, radnja: "odjava" });
      } catch (err) {
        console.error("odjava: trag nije zapisan", err);
      }
    }
    return new Response(null, { status: 204, headers: { ...NO_STORE, "Set-Cookie": kolacicOdjave() } });
  };
}

export function ja(request) {
  const admin = adminIzZahtjeva(request);
  if (admin) return json({ korisnickoIme: admin.korisnickoIme }, 200);
  // Aplication_front shows the way to sign in that this server accepts.
  return json({ greska: "nije_prijavljen", ...(prijavaIzSrv() ? { prijava: "srv" } : {}) }, 401);
}

/** OPTIONS and 405 handlers for a route that allows `allow`. */
export function ostaleMetode(allow) {
  const headers = { ...NO_STORE, Allow: allow };
  return {
    OPTIONS: () => new Response(null, { status: 204, headers }),
    nedopusteno: () => new Response(null, { status: 405, headers }),
  };
}
