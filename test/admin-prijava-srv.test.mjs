// Login issued by Institution_server (ARH-S7b): admin/prijava-srv.js and the
// v2 session token in lib/admin-sesija.js. No database and no network: the
// exchange with Institution_server is a fake fetch.
import assert from "node:assert/strict";
import { afterEach, before, beforeEach, test } from "node:test";

import { napraviPrijavu } from "../admin/prijava.js";
import {
  POCETAK_PUTANJA,
  RAZMJENA_PUTANJA,
  STATE_KOLACIC,
  iskoristiKod,
  napraviPocetak,
  napraviPovratak,
  srvKonfiguracija,
} from "../admin/prijava-srv.js";
import * as povratakRoute from "../app/api/admin/prijava/srv/povratak/route.js";
import * as pocetakRoute from "../app/api/admin/prijava/srv/route.js";
import {
  SRV_TRAJANJE_MAX_S,
  adminIzZahtjeva,
  izdajSrvToken,
  izdajToken,
  provjeriSrvToken,
  provjeriToken,
} from "../lib/admin-sesija.js";

const NOW = Date.UTC(2026, 11, 21, 12, 0, 0);
const SUBJEKT = "5b0c1d2e-3f40-4a5b-8c6d-7e8f90a1b2c3";
const STATE = "s".repeat(43);
const KOD = "k".repeat(43);
const KONFIG = { javniUrl: "https://srv.example.hr", interniUrl: "http://srv.interno:4000", token: "t".repeat(40) };
const ENV = {
  DUCTURA_ADMIN_TOKEN_SECRET: "q".repeat(48),
  DUCTURA_ADMIN_PRIJAVA_SRV: "1",
  INSTITUTION_SERVER_PUBLIC_URL: "https://srv.example.hr/",
  INSTITUTION_SERVER_URL: "http://srv.interno:4000",
  DUCTURA_OPERATOR_EXCHANGE_TOKEN: "a".repeat(40),
  DUCTURA_PROVISIONING_TOKEN: "p".repeat(40),
};

let spremljeno;
before(() => {
  spremljeno = { ...process.env };
});
beforeEach(() => {
  delete process.env.NODE_ENV;
  Object.assign(process.env, ENV);
});
afterEach(() => {
  for (const k of Object.keys(process.env)) if (!(k in spremljeno)) delete process.env[k];
  Object.assign(process.env, spremljeno);
});

const cookie = (header) => (header ?? "").split(";")[0];
const povratakZahtjev = (upit, kolacic) =>
  new Request(`http://localhost/api/admin/prijava/srv/povratak?${upit}`, { headers: kolacic ? { cookie: kolacic } : {} });
const odgovorSrv = (over = {}) => ({
  subjekt: SUBJEKT,
  uloga: "operator",
  fido2PotvrdenoU: new Date(NOW - 60_000).toISOString(),
  istjece: new Date(NOW + 30 * 60_000).toISOString(),
  ...over,
});

test("flag off (the default): both SRV routes are 404 and only v1 sessions count", async () => {
  delete process.env.DUCTURA_ADMIN_PRIJAVA_SRV;
  assert.equal(pocetakRoute.GET().status, 404);
  assert.equal((await povratakRoute.GET(povratakZahtjev(`code=${KOD}&state=${STATE}`, `${STATE_KOLACIC}=${STATE}`))).status, 404);
  const v2 = izdajSrvToken(SUBJEKT, NOW + 600_000).token;
  const zahtjev = (t) => new Request("http://localhost/", { headers: { cookie: `ductura_admin=${t}` } });
  assert.equal(adminIzZahtjeva(zahtjev(v2)), null);
  assert.deepEqual(adminIzZahtjeva(zahtjev(izdajToken("ana"))), { korisnickoIme: "ana" });
  for (const v of ["0", "true", "yes", " 1"]) {
    process.env.DUCTURA_ADMIN_PRIJAVA_SRV = v;
    assert.equal(pocetakRoute.GET().status, 404, v);
  }
});

test("flag on: the local password login is 404 and v1 sessions no longer count", async () => {
  const res = await napraviPrijavu({ nadjiHash: () => assert.fail("database reached") })(
    new Request("http://localhost/api/admin/prijava", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }),
  );
  assert.equal(res.status, 404);
  const zahtjev = new Request("http://localhost/", { headers: { cookie: `ductura_admin=${izdajToken("ana")}` } });
  assert.equal(adminIzZahtjeva(zahtjev), null);
});

test("configuration: both URLs and a login token distinct from the provisioning token", () => {
  assert.deepEqual(srvKonfiguracija(ENV), {
    javniUrl: "https://srv.example.hr",
    interniUrl: "http://srv.interno:4000",
    token: ENV.DUCTURA_OPERATOR_EXCHANGE_TOKEN,
  });
  for (const over of [
    { DUCTURA_OPERATOR_EXCHANGE_TOKEN: "" },
    { DUCTURA_OPERATOR_EXCHANGE_TOKEN: "a".repeat(31) },
    { DUCTURA_OPERATOR_EXCHANGE_TOKEN: ENV.DUCTURA_PROVISIONING_TOKEN },
    { INSTITUTION_SERVER_PUBLIC_URL: undefined },
    { INSTITUTION_SERVER_PUBLIC_URL: "ftp://srv.example.hr" },
    { INSTITUTION_SERVER_URL: "https://u:p@srv.interno" },
  ]) {
    assert.throws(() => srvKonfiguracija({ ...ENV, ...over }), Error, JSON.stringify(over));
  }
});

test("start: 303 to Institution_server with a fresh state that is also in a short Lax cookie", () => {
  const res = napraviPocetak({ konfiguriraj: () => KONFIG, slucajno: () => Buffer.alloc(32, 7) })();
  assert.equal(res.status, 303);
  assert.equal(res.headers.get("cache-control"), "no-store");
  const state = Buffer.alloc(32, 7).toString("base64url");
  assert.equal(res.headers.get("location"), `https://srv.example.hr${POCETAK_PUTANJA}?state=${state}`);
  assert.equal(
    res.headers.get("set-cookie"),
    `${STATE_KOLACIC}=${state}; Max-Age=300; HttpOnly; SameSite=Lax; Path=/api/admin/prijava/srv`,
  );
  assert.equal(napraviPocetak({ konfiguriraj: () => { throw new Error("x"); } })().status, 503);
  delete process.env.DUCTURA_ADMIN_TOKEN_SECRET;
  assert.equal(napraviPocetak({ konfiguriraj: () => KONFIG })().status, 503);
});

test("return: a missing, repeated or different state is 400 before Institution_server is asked", async () => {
  const povratak = napraviPovratak({
    konfiguriraj: () => KONFIG,
    iskoristi: () => assert.fail("Institution_server reached"),
    zapisi: () => assert.fail("trail written"),
  });
  for (const [upit, kolacic] of [
    [`code=${KOD}&state=${STATE}`, undefined],
    [`code=${KOD}&state=${STATE}`, `${STATE_KOLACIC}=${"x".repeat(43)}`],
    [`code=${KOD}&state=${STATE}`, `${STATE_KOLACIC}=${STATE}; ${STATE_KOLACIC}=${STATE}`],
    [`state=${STATE}`, `${STATE_KOLACIC}=${STATE}`],
    [`code=${KOD}&code=${KOD}&state=${STATE}`, `${STATE_KOLACIC}=${STATE}`],
    [`code=kratko&state=${STATE}`, `${STATE_KOLACIC}=${STATE}`],
  ]) {
    const res = await povratak(povratakZahtjev(upit, kolacic));
    assert.equal(res.status, 400, upit);
    assert.deepEqual(await res.json(), { greska: "neispravan_povratak" });
    assert.match(res.headers.get("set-cookie"), new RegExp(`^${STATE_KOLACIC}=; Max-Age=0;`));
  }
});

test("return: success writes the trail row, then issues a session of at most 15 minutes", async () => {
  const redoslijed = [];
  const povratak = napraviPovratak({
    konfiguriraj: () => KONFIG,
    sad: () => NOW,
    iskoristi: async (ulaz, konfig) => {
      redoslijed.push("iskoristi");
      assert.deepEqual(ulaz, { code: KOD, state: STATE });
      assert.equal(konfig, KONFIG);
      return { subjekt: SUBJEKT, istjeceMs: NOW + 60 * 60_000 };
    },
    zapisi: async (z) => redoslijed.push(z),
  });
  const res = await povratak(povratakZahtjev(`code=${KOD}&state=${STATE}`, `${STATE_KOLACIC}=${STATE}`));
  assert.equal(res.status, 303);
  assert.equal(res.headers.get("location"), "/");
  assert.deepEqual(redoslijed, ["iskoristi", { akter: SUBJEKT, radnja: "prijava", pojedinosti: { identitet: "srv" } }]);
  const [sesija, brisanje] = res.headers.getSetCookie();
  assert.match(sesija, new RegExp(`; Max-Age=${SRV_TRAJANJE_MAX_S}; HttpOnly; SameSite=Strict; Path=/$`));
  assert.match(brisanje, new RegExp(`^${STATE_KOLACIC}=; Max-Age=0;`));
  const token = cookie(sesija).slice("ductura_admin=".length);
  assert.equal(provjeriSrvToken(token, NOW), SUBJEKT);
  assert.equal(provjeriSrvToken(token, NOW + SRV_TRAJANJE_MAX_S * 1000), null);
  const zahtjev = new Request("http://localhost/", { headers: { cookie: cookie(sesija) } });
  assert.deepEqual(adminIzZahtjeva(zahtjev, NOW), { korisnickoIme: SUBJEKT, izvor: "srv" });
});

test("return: no trail row means no session; refusals map to closed answers without a row", async () => {
  const zahtjev = () => povratakZahtjev(`code=${KOD}&state=${STATE}`, `${STATE_KOLACIC}=${STATE}`);
  const bezTraga = napraviPovratak({
    konfiguriraj: () => KONFIG,
    sad: () => NOW,
    iskoristi: async () => ({ subjekt: SUBJEKT, istjeceMs: NOW + 600_000 }),
    zapisi: async () => {
      throw new Error("trag nedostupan");
    },
  });
  await assert.rejects(bezTraga(zahtjev()), /trag nedostupan/);

  const greska = console.error;
  console.error = () => {};
  try {
    for (const [odbijeno, status, kod] of [
      ["kod", 401, "prijava_istekla"],
      ["uloga", 403, "nije_operater"],
      ["odgovor", 502, "prijava_nije_dostupna"],
      ["token", 503, "prijava_nije_dostupna"],
      ["nedostupno", 503, "prijava_nije_dostupna"],
    ]) {
      const res = await napraviPovratak({
        konfiguriraj: () => KONFIG,
        iskoristi: async () => ({ odbijeno }),
        zapisi: () => assert.fail("trail written"),
      })(zahtjev());
      assert.equal(res.status, status, odbijeno);
      const poruka = odbijeno === "kod" ? { poruka: "Prijava je istekla, pokušaj ponovno." } : {};
      assert.deepEqual(await res.json(), { greska: kod, ...poruka });
      assert.equal(res.headers.getSetCookie().length, 1, "only the state cookie is cleared");
    }
    const kratko = await napraviPovratak({
      konfiguriraj: () => KONFIG,
      sad: () => NOW,
      iskoristi: async () => ({ subjekt: SUBJEKT, istjeceMs: NOW + 30_000 }),
      zapisi: () => assert.fail("trail written"),
    })(zahtjev());
    assert.equal(kratko.status, 401, "a session of under a minute is not issued");
  } finally {
    console.error = greska;
  }
});

test("exchange: one POST with the login token; the answer is checked field by field", async () => {
  const pozivi = [];
  const dohvati = (status, tijelo) => async (url, opcije) => {
    pozivi.push({ url, opcije });
    return new Response(typeof tijelo === "string" ? tijelo : JSON.stringify(tijelo), { status });
  };
  const sad = () => NOW;
  const r = await iskoristiKod({ code: KOD, state: STATE }, KONFIG, {
    dohvati: dohvati(200, odgovorSrv({ subjekt: SUBJEKT.toUpperCase() })),
    sad,
  });
  assert.deepEqual(r, { subjekt: SUBJEKT, istjeceMs: NOW + 30 * 60_000 });
  const [{ url, opcije }] = pozivi;
  assert.equal(url, `http://srv.interno:4000${RAZMJENA_PUTANJA}`);
  assert.equal(opcije.method, "POST");
  assert.equal(opcije.redirect, "error");
  assert.equal(opcije.headers.authorization, `Bearer ${KONFIG.token}`);
  assert.equal(opcije.headers["content-type"], "application/json");
  assert.deepEqual(JSON.parse(opcije.body), { code: KOD, state: STATE });
  assert.ok(opcije.body.length <= 1024, "the contract caps the body at 1024 B");

  const ocekivano = [
    [dohvati(410, {}), "kod"],
    [dohvati(401, ""), "token"],
    [dohvati(400, { greska: "neispravan_unos" }), "odgovor"],
    [dohvati(404, {}), "nedostupno"],
    [dohvati(503, {}), "nedostupno"],
    [dohvati(403, {}), "nedostupno"],
    [dohvati(409, {}), "nedostupno"],
    [dohvati(201, odgovorSrv()), "nedostupno"],
    [dohvati(500, {}), "nedostupno"],
    [dohvati(302, {}), "nedostupno"],
    [async () => { throw new TypeError("fetch failed"); }, "nedostupno"],
    [dohvati(200, odgovorSrv({ uloga: "app_admin" })), "uloga"],
    [dohvati(200, odgovorSrv({ uloga: "network_engineer" })), "uloga"],
    [dohvati(200, { ...odgovorSrv(), dodatno: 1 }), "odgovor"],
    [dohvati(200, odgovorSrv({ subjekt: "ana" })), "odgovor"],
    [dohvati(200, odgovorSrv({ fido2PotvrdenoU: new Date(NOW - 16 * 60_000).toISOString() })), "odgovor"],
    [dohvati(200, odgovorSrv({ fido2PotvrdenoU: new Date(NOW + 5 * 60_000).toISOString() })), "odgovor"],
    [dohvati(200, odgovorSrv({ istjece: new Date(NOW - 1).toISOString() })), "odgovor"],
    [dohvati(200, odgovorSrv({ istjece: "sutra" })), "odgovor"],
    [dohvati(200, "nije json"), "odgovor"],
    [dohvati(200, "[]"), "odgovor"],
    [dohvati(200, JSON.stringify(odgovorSrv()) + " ".repeat(5000)), "odgovor"],
  ];
  for (const [d, odbijeno] of ocekivano) {
    assert.deepEqual(await iskoristiKod({ code: KOD, state: STATE }, KONFIG, { dohvati: d, sad }), { odbijeno });
  }
});

test("v2 token: capped at 15 minutes, signed apart from v1, refuses tampering", () => {
  const { token, maxAgeS } = izdajSrvToken(SUBJEKT, NOW + 3_600_000, NOW);
  assert.equal(maxAgeS, SRV_TRAJANJE_MAX_S);
  assert.equal(izdajSrvToken(SUBJEKT, NOW + 120_000, NOW).maxAgeS, 120);
  assert.throws(() => izdajSrvToken(SUBJEKT, NOW + 59_000, NOW), RangeError);
  assert.throws(() => izdajSrvToken("ana", NOW + 600_000, NOW), TypeError);
  assert.equal(provjeriSrvToken(token, NOW), SUBJEKT);
  assert.equal(provjeriToken(token, NOW), null, "a v2 token is never a v1 token");
  assert.equal(provjeriSrvToken(token.replace(/^v2\./, "v1."), NOW), null);
  assert.equal(provjeriSrvToken(`${token.slice(0, -2)}AA`, NOW), null);
  assert.equal(provjeriSrvToken(izdajToken("ana", NOW), NOW), null);
  const [, payload, sig] = token.split(".");
  const dulje = Buffer.from(JSON.stringify({ sub: SUBJEKT, iat: NOW / 1000, exp: NOW / 1000 + 3600 })).toString("base64url");
  assert.equal(provjeriSrvToken(`v2.${dulje}.${sig}`, NOW), null);
  assert.ok(payload);
  process.env.DUCTURA_ADMIN_TOKEN_SECRET = "r".repeat(48);
  assert.equal(provjeriSrvToken(token, NOW), null, "another secret");
});
