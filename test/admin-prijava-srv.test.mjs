// Login issued by Institution_server (ARH-S7b): admin/prijava-srv.js and the
// v2 session token in lib/admin-sesija.js. No database and no network: the
// exchange with Institution_server is a fake fetch.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { afterEach, before, beforeEach, test } from "node:test";

import { OgranicenjePokusaja } from "../admin/ogranicenje.js";
import { ja, napraviPrijavu } from "../admin/prijava.js";
import {
  POCETAK_PUTANJA,
  RAZMJENA_PUTANJA,
  STATE_KOLACIC,
  imeStatea,
  iskoristiKod,
  napraviPocetak as pocetakUz,
  napraviPovratak as povratakUz,
  srvKonfiguracija,
  stateIzTajne,
} from "../admin/prijava-srv.js";
import * as povratakRoute from "../app/api/admin/prijava/srv/povratak/route.js";
import * as pocetakRoute from "../app/api/admin/prijava/srv/route.js";
import { kljucAdrese } from "../lib/adresa-klijenta.js";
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
const TAJNA = "s".repeat(43);
const STATE = stateIzTajne(TAJNA);
const KOLACIC = `${STATE_KOLACIC}=${TAJNA}`;
const KOD = "k".repeat(43);
const KONFIG = { javniUrl: "https://srv.example.hr", interniUrl: "http://srv.interno:4000", token: "t".repeat(40), frontToken: "f".repeat(40) };
const ENV = {
  DUCTURA_ADMIN_TOKEN_SECRET: "q".repeat(48),
  DUCTURA_ADMIN_PRIJAVA_SRV: "1",
  INSTITUTION_SERVER_PUBLIC_URL: "https://srv.example.hr/",
  INSTITUTION_SERVER_URL: "http://srv.interno:4000",
  DUCTURA_OPERATOR_EXCHANGE_TOKEN: "a".repeat(40),
  DUCTURA_PROVISIONING_TOKEN: "p".repeat(40),
  DUCTURA_ADMIN_FRONT_TOKEN: "f".repeat(40),
};
// Every handler gets its own limiter unless a test hands it one.
const napraviPocetak = (o = {}) => pocetakUz({ ogranicenje: new OgranicenjePokusaja({ najvise: 20 }), ...o });
const napraviPovratak = (o = {}) => povratakUz({ ogranicenje: new OgranicenjePokusaja({ najvise: 10 }), ...o });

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
const pocetakZahtjev = (headers = {}) => new Request("http://localhost/api/admin/prijava/srv", { headers });
const povratakZahtjev = (upit, kolacic, headers = {}) =>
  new Request(`http://localhost/api/admin/prijava/srv/povratak?${upit}`, {
    headers: { ...headers, ...(kolacic ? { cookie: kolacic } : {}) },
  });
const odFronta = (adresa, token = KONFIG.frontToken) => ({ "x-ductura-klijent": adresa, "x-ductura-front-token": token });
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
  assert.equal((await povratakRoute.GET(povratakZahtjev(`code=${KOD}&state=${STATE}`, KOLACIC))).status, 404);
  const v2 = izdajSrvToken(SUBJEKT, Date.now() + 600_000).token;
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
    frontToken: ENV.DUCTURA_ADMIN_FRONT_TOKEN,
  });
  for (const over of [
    { DUCTURA_OPERATOR_EXCHANGE_TOKEN: "" },
    { DUCTURA_OPERATOR_EXCHANGE_TOKEN: "a".repeat(31) },
    { DUCTURA_OPERATOR_EXCHANGE_TOKEN: ENV.DUCTURA_PROVISIONING_TOKEN },
    { DUCTURA_ADMIN_FRONT_TOKEN: undefined },
    { DUCTURA_ADMIN_FRONT_TOKEN: "f".repeat(31) },
    { DUCTURA_ADMIN_FRONT_TOKEN: ENV.DUCTURA_PROVISIONING_TOKEN },
    { DUCTURA_ADMIN_FRONT_TOKEN: ENV.DUCTURA_OPERATOR_EXCHANGE_TOKEN },
    { INSTITUTION_SERVER_PUBLIC_URL: undefined },
    { INSTITUTION_SERVER_PUBLIC_URL: "ftp://srv.example.hr" },
    { INSTITUTION_SERVER_URL: "https://u:p@srv.interno" },
  ]) {
    assert.throws(() => srvKonfiguracija({ ...ENV, ...over }), Error, JSON.stringify(over));
  }
});

test("start: the cookie holds a fresh secret and the address only its SHA-256", () => {
  const start = napraviPocetak({ konfiguriraj: () => KONFIG, slucajno: () => Buffer.alloc(32, 7) });
  const res = start(pocetakZahtjev());
  assert.equal(res.status, 303);
  assert.equal(res.headers.get("cache-control"), "no-store");
  const tajna = Buffer.alloc(32, 7).toString("base64url");
  const state = createHash("sha256").update(tajna).digest("base64url");
  assert.match(state, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(res.headers.get("location"), `https://srv.example.hr${POCETAK_PUTANJA}?state=${state}`);
  assert.ok(!res.headers.get("location").includes(tajna), "the secret never leaves in the address");
  assert.equal(res.headers.get("set-cookie"), `${STATE_KOLACIC}=${tajna}; Max-Age=300; HttpOnly; SameSite=Lax; Path=/`);
  assert.equal(napraviPocetak({ konfiguriraj: () => { throw new Error("x"); } })(pocetakZahtjev()).status, 503);
  delete process.env.DUCTURA_ADMIN_TOKEN_SECRET;
  assert.equal(napraviPocetak({ konfiguriraj: () => KONFIG })(pocetakZahtjev()).status, 503);
});

test("production: the state cookie is __Host-, Secure, on Path=/ and is read only under that name", async () => {
  process.env.NODE_ENV = "production";
  assert.equal(imeStatea(), `__Host-${STATE_KOLACIC}`);
  const set = napraviPocetak({ konfiguriraj: () => KONFIG })(pocetakZahtjev()).headers.get("set-cookie");
  assert.match(set, new RegExp(`^__Host-${STATE_KOLACIC}=[A-Za-z0-9_-]{43}; Max-Age=300; HttpOnly; SameSite=Lax; Path=/; Secure$`));
  const povratak = () => napraviPovratak({
    konfiguriraj: () => KONFIG,
    sad: () => NOW,
    iskoristi: async () => ({ subjekt: SUBJEKT, istjeceMs: NOW + 600_000 }),
    zapisi: async () => {},
  });
  const upit = `code=${KOD}&state=${STATE}`;
  const res = await povratak()(povratakZahtjev(upit, `__Host-${KOLACIC}`));
  assert.equal(res.status, 303);
  assert.equal(res.headers.getSetCookie()[1], `__Host-${STATE_KOLACIC}=; Max-Age=0; HttpOnly; SameSite=Lax; Path=/; Secure`);
  assert.equal((await povratak()(povratakZahtjev(upit, KOLACIC))).status, 400, "a cookie without the prefix does not count");
});

test("return: a malformed address is 400 before Institution_server is asked", async () => {
  const povratak = napraviPovratak({
    konfiguriraj: () => KONFIG,
    // Fewer attempts than requests below: a malformed address is no attempt.
    ogranicenje: new OgranicenjePokusaja({ najvise: 1 }),
    iskoristi: () => assert.fail("Institution_server reached"),
    zapisi: () => assert.fail("trail written"),
  });
  for (const upit of [
    `state=${STATE}`,
    `code=${KOD}`,
    `code=${KOD}&code=${KOD}&state=${STATE}`,
    `code=${KOD}&state=${STATE}&state=${STATE}`,
    `code=kratko&state=${STATE}`,
    `code=${KOD}&state=kratko`,
  ]) {
    const res = await povratak(povratakZahtjev(upit, KOLACIC));
    assert.equal(res.status, 400, upit);
    assert.deepEqual(await res.json(), { greska: "neispravan_povratak" });
    assert.match(res.headers.get("set-cookie"), new RegExp(`^${STATE_KOLACIC}=; Max-Age=0;`));
  }
});

test("return: without the matching cookie it is 400, and the code is spent with its answer discarded", async (t) => {
  const dnevnik = t.mock.method(console, "error", () => {});
  for (const kolacic of [
    undefined,
    `${STATE_KOLACIC}=${"x".repeat(43)}`,
    `${STATE_KOLACIC}=kratko`,
    `${KOLACIC}; ${KOLACIC}`,
    // The state is in the address; whoever has only the address cannot sign in.
    `${STATE_KOLACIC}=${STATE}`,
  ]) {
    for (const ishod of [
      async () => ({ subjekt: SUBJEKT, istjeceMs: NOW + 600_000 }),
      async () => ({ odbijeno: "kod" }),
      async () => { throw new Error("mreza"); },
    ]) {
      const pozivi = [];
      const res = await napraviPovratak({
        konfiguriraj: () => KONFIG,
        sad: () => NOW,
        iskoristi: (ulaz) => {
          pozivi.push(ulaz);
          return ishod();
        },
        zapisi: () => assert.fail("trail written"),
      })(povratakZahtjev(`code=${KOD}&state=${STATE}`, kolacic));
      assert.equal(res.status, 400, String(kolacic));
      assert.deepEqual(await res.json(), { greska: "neispravan_povratak" });
      assert.equal(pozivi.length, 1, "the code is spent once");
      assert.deepEqual(Object.keys(pozivi[0]).sort(), ["code", "state"]);
      assert.equal(pozivi[0].code, KOD);
      assert.match(pozivi[0].state, /^[A-Za-z0-9_-]{43}$/);
      assert.notEqual(pozivi[0].state, STATE, "Institution_server must record a refusal, not a sign-in");
      assert.deepEqual(dnevnik.mock.calls.map((c) => c.arguments), [['{"event":"admin_prijava_srv","razlog":"state"}']]);
      dnevnik.mock.resetCalls();
      assert.equal(res.headers.getSetCookie().length, 1, "no session");
      assert.match(res.headers.get("set-cookie"), new RegExp(`^${STATE_KOLACIC}=; Max-Age=0;`));
    }
  }
});

test("attempts are limited per client address, and only Aplication_front may name it", async () => {
  let poziva = 0;
  const povratak = napraviPovratak({
    konfiguriraj: () => KONFIG,
    sad: () => NOW,
    ogranicenje: new OgranicenjePokusaja({ najvise: 2 }),
    iskoristi: async () => {
      poziva += 1;
      return { odbijeno: "kod" };
    },
    zapisi: () => assert.fail("trail written"),
  });
  const vrati = async (headers) => povratak(povratakZahtjev(`code=${KOD}&state=${STATE}`, KOLACIC, headers));
  assert.equal((await vrati(odFronta("203.0.113.7"))).status, 401);
  assert.equal((await vrati(odFronta("::ffff:203.0.113.7"))).status, 401, "the same client, mapped");
  const res = await vrati(odFronta("203.0.113.7"));
  assert.equal(res.status, 429);
  assert.equal(res.headers.get("retry-after"), "900");
  assert.deepEqual(await res.json(), { greska: "previse_pokusaja" });
  assert.match(res.headers.get("set-cookie"), new RegExp(`^${STATE_KOLACIC}=; Max-Age=0;`));
  assert.equal(poziva, 2, "a refused attempt does not reach Institution_server");
  assert.equal((await vrati(odFronta("203.0.113.8"))).status, 401, "another client still gets in");

  // Without the front's token no header names the client: one shared key.
  assert.equal((await vrati({ "x-forwarded-for": "198.51.100.1" })).status, 401);
  assert.equal((await vrati(odFronta("198.51.100.2", "g".repeat(40)))).status, 401);
  assert.equal((await vrati(odFronta("198.51.100.3", ""))).status, 429);
  assert.equal((await vrati(odFronta("nije adresa"))).status, 401, "the front without an address: a key apart from unvouched callers");
  assert.equal((await vrati({ "x-ductura-front-token": KONFIG.frontToken })).status, 401);
  assert.equal((await vrati(odFronta("ni ovo"))).status, 429, "a malformed address is not a key of its own");
  assert.equal((await vrati(odFronta("203.0.113.9"))).status, 401, "vouched clients are not affected");

  const start = napraviPocetak({ konfiguriraj: () => KONFIG, sad: () => NOW, ogranicenje: new OgranicenjePokusaja({ najvise: 1 }) });
  assert.equal(start(pocetakZahtjev(odFronta("203.0.113.7"))).status, 303);
  const odbijen = start(pocetakZahtjev(odFronta("203.0.113.7")));
  assert.equal(odbijen.status, 429);
  assert.equal(odbijen.headers.get("set-cookie"), null);
  assert.equal(start(pocetakZahtjev(odFronta("203.0.113.8"))).status, 303);
});

test("a front without a source of the client address is reported once per process, without the request", async (t) => {
  const { napraviPocetak: svjezi } = await import(`../admin/prijava-srv.js?svjezi=${Date.now()}`);
  const upozorenja = t.mock.method(console, "warn", () => {});
  const start = svjezi({ konfiguriraj: () => KONFIG });
  start(pocetakZahtjev());
  start(pocetakZahtjev(odFronta("203.0.113.7")));
  assert.equal(upozorenja.mock.callCount(), 0);
  start(pocetakZahtjev({ "x-ductura-front-token": KONFIG.frontToken }));
  start(pocetakZahtjev({ "x-ductura-front-token": KONFIG.frontToken }));
  assert.deepEqual(upozorenja.mock.calls.map((c) => c.arguments), [
    ['{"event":"admin_prijava_srv","upozorenje":"front_bez_izvora_adrese"}'],
  ]);
});

test("a successful login gives its attempt back", async () => {
  const povratak = napraviPovratak({
    konfiguriraj: () => KONFIG,
    sad: () => NOW,
    ogranicenje: new OgranicenjePokusaja({ najvise: 1 }),
    iskoristi: async () => ({ subjekt: SUBJEKT, istjeceMs: NOW + 600_000 }),
    zapisi: async () => {},
  });
  for (let i = 0; i < 3; i += 1) {
    assert.equal((await povratak(povratakZahtjev(`code=${KOD}&state=${STATE}`, KOLACIC, odFronta("203.0.113.7")))).status, 303);
  }
});

test("the client key: IPv4 as it is, IPv6 by /64, anything else is no address", () => {
  for (const [adresa, kljuc] of [
    ["203.0.113.7", "203.0.113.7"],
    ["::ffff:203.0.113.7", "203.0.113.7"],
    ["::FFFF:cb00:7107", "203.0.113.7"],
    ["2001:db8:1:2:3:4:5:6", "2001:db8:1:2::/64"],
    ["2001:DB8:1:2::9", "2001:db8:1:2::/64"],
    ["2001:db8::1", "2001:db8:0:0::/64"],
    ["::1", "0:0:0:0::/64"],
    ["fe80::1%eth0", null],
    ["203.0.113.7, 10.0.0.1", null],
    ["203.0.113.007", null],
    ["", null],
  ]) {
    assert.equal(kljucAdrese(adresa), kljuc, adresa);
  }
});

test("GET ja tells a signed-out front which login this server accepts", async () => {
  const pitaj = async () => (await ja(new Request("http://localhost/api/admin/ja"))).json();
  assert.deepEqual(await pitaj(), { greska: "nije_prijavljen", prijava: "srv" });
  delete process.env.DUCTURA_ADMIN_PRIJAVA_SRV;
  assert.deepEqual(await pitaj(), { greska: "nije_prijavljen" });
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
  const res = await povratak(povratakZahtjev(`code=${KOD}&state=${STATE}`, KOLACIC));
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
  const zahtjev = () => povratakZahtjev(`code=${KOD}&state=${STATE}`, KOLACIC);
  const bezTraga = napraviPovratak({
    konfiguriraj: () => KONFIG,
    sad: () => NOW,
    iskoristi: async () => ({ subjekt: SUBJEKT, istjeceMs: NOW + 600_000 }),
    zapisi: async () => {
      throw new Error("trag nedostupan");
    },
  });
  const greska = console.error;
  console.error = () => {};
  try {
    const pad = await bezTraga(zahtjev());
    assert.equal(pad.status, 500);
    assert.deepEqual(await pad.json(), { greska: "prijava_nije_dostupna" });
    const kolacici = pad.headers.getSetCookie();
    assert.equal(kolacici.length, 1, "no session cookie");
    assert.match(kolacici[0], new RegExp(`^${STATE_KOLACIC}=; Max-Age=0;`), "the state cookie is cleared");

    for (const [odbijeno, status, kod] of [
      ["kod", 401, "prijava_istekla"],
      ["uloga", 403, "nije_operater"],
      ["istjece", 409, "potvrda_istjece"],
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
      const poruke = {
        kod: "Prijava je istekla, pokušaj ponovno.",
        istjece: "Potvrda sigurnosnim ključem uskoro istječe. Potvrdi ponovno ključem, pa pokreni prijavu.",
      };
      const poruka = poruke[odbijeno] ? { poruka: poruke[odbijeno] } : {};
      assert.deepEqual(await res.json(), { greska: kod, ...poruka });
      assert.equal(res.headers.getSetCookie().length, 1, "only the state cookie is cleared");
    }
    const kratko = await napraviPovratak({
      konfiguriraj: () => KONFIG,
      sad: () => NOW,
      iskoristi: async () => ({ subjekt: SUBJEKT, istjeceMs: NOW + 30_000 }),
      zapisi: () => assert.fail("trail written"),
    })(zahtjev());
    assert.equal(kratko.status, 409, "a session of under a minute is not issued");
    const tijelo = await kratko.json();
    assert.equal(tijelo.greska, "potvrda_istjece");
    assert.match(tijelo.poruka, /Potvrdi ponovno ključem/);
    assert.equal(kratko.headers.getSetCookie().length, 1, "only the state cookie is cleared");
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
    // This server's clock slightly ahead: still refused, with its own reason.
    [dohvati(200, odgovorSrv({ istjece: new Date(NOW).toISOString() })), "istjece"],
    [dohvati(200, odgovorSrv({ istjece: new Date(NOW - 30_000).toISOString() })), "istjece"],
    [dohvati(200, odgovorSrv({ istjece: new Date(NOW - 61_000).toISOString() })), "odgovor"],
    [dohvati(200, odgovorSrv({ fido2PotvrdenoU: new Date(NOW - 15 * 60_000 - 30_000).toISOString() })), "istjece"],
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
