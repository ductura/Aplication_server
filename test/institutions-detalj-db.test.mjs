// Detail and retry of one institution against the real database
// (`pnpm test:db`, DATABASE_URL) and a fake Institution_server over HTTP.
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";

import pg from "pg";

import * as detaljRoute from "../app/api/admin/institutions/[id]/route.js";
import * as ponoviRoute from "../app/api/admin/institutions/[id]/ponovi/route.js";
import { primijeniMigracije as primijeniAdminMigracije } from "../admin/migrate.js";
import { primijeniMigracije } from "../institutions/migrate.js";
import { obradiPonovi } from "../institutions/detalj.js";
import { podigniInstance } from "../institutions/podigni.js";
import { stvoriInstituciju } from "../institutions/stvori.js";
import { LAZNI_TOKEN, pokreniLazniInstitutionServer } from "../institutions/test-fixtures/lazni-institution-server.js";
import { izdajSrvToken, izdajToken } from "../lib/admin-sesija.js";

const DATABASE_URL = process.env.DATABASE_URL;
const ISSUER = "http://localhost:8090";
const ENV = ["INSTITUTION_SERVER_URL", "DUCTURA_PROVISIONING_TOKEN", "DUCTURA_ADMIN_TOKEN_SECRET", "DUCTURA_ADMIN_PRIJAVA_SRV"];
const OPERATER = "11111111-1111-4111-8111-111111111111";
const DRUGI = "22222222-2222-4222-8222-222222222222";
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
let pool;
let lazni;

before(async () => {
  assert.ok(DATABASE_URL, "DATABASE_URL must be set for pnpm test:db");
  assert.match(new globalThis.URL(DATABASE_URL).pathname, /test/, "DATABASE_URL must name a test database");
  pool = new pg.Pool({ connectionString: DATABASE_URL, max: 6 });
  await pool.query("DROP SCHEMA IF EXISTS institutions CASCADE; DROP TABLE IF EXISTS public.institutions_migration");
  await primijeniMigracije(pool);
  // Admin routes write admin.trag_radnji (ARH-S7).
  await primijeniAdminMigracije(pool);
  lazni = await pokreniLazniInstitutionServer();
});

after(async () => {
  await pool?.end();
  await lazni?.zatvori();
  const { dohvatiPool } = await import("../institutions/db.js");
  await dohvatiPool().end();
});

beforeEach(async () => {
  await pool.query("TRUNCATE institutions.instance_provisioning, institutions.account, institutions.institution");
  lazni.zahtjevi.length = 0;
  lazni.vratiZadano();
  process.env.DUCTURA_ADMIN_TOKEN_SECRET = "t".repeat(40);
  process.env.DUCTURA_ADMIN_PRIJAVA_SRV = "1";
  process.env.INSTITUTION_SERVER_URL = lazni.url;
  process.env.DUCTURA_PROVISIONING_TOKEN = LAZNI_TOKEN;
});

afterEach(() => {
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

const stvori = (fakultetId, aaiDomena, operater = OPERATER) =>
  stvoriInstituciju({ fakultetId, aaiDomena, issuer: ISSUER, racuni: { student: 3, teacher: 2, institution_admin: 1 } }, { pool, operater });

const srvToken = (subjekt = OPERATER) => izdajSrvToken(subjekt, Date.now() + 10 * 60_000, Date.now()).token;
const zahtjev = (id, method, sufiks = "", token = srvToken()) =>
  new Request(`http://localhost/api/admin/institutions/${id}${sufiks}`, {
    method,
    headers: { cookie: `ductura_admin=${token}` },
  });
const get = (id) => detaljRoute.GET(zahtjev(id, "GET"), { params: Promise.resolve({ id }) });
const ponovi = (id, token) => ponoviRoute.POST(zahtjev(id, "POST", "/ponovi", token), { params: Promise.resolve({ id }) });
const klijent = () => ({ url: `${lazni.url}/internal/v1/institutions`, token: LAZNI_TOKEN, timeoutMs: 300 });

test("GET returns the institution with its request state, account counts and attempts", async () => {
  const { id } = await stvori("fpzg", "fpzg.example.hr");
  const res = await get(id);
  assert.equal(res.status, 200);
  const { institucija } = await res.json();
  assert.equal(institucija.id, id);
  assert.equal(institucija.slug, "fpzg");
  assert.deepEqual(institucija.racuni, { student: 3, teacher: 2, institution_admin: 1 });
  assert.equal(institucija.provisioning.stanje, "zatrazena");
  assert.deepEqual(institucija.pokusaji, { ukupno: 0, zadnji: null, zadnjaGreska: null, kodGreske: null });
  assert.equal(JSON.stringify(institucija).includes("payload"), false);
  assert.equal((await get("3f1c2b8e-7a4d-4e1b-9c2a-5d6e7f8a9b0c")).status, 404);
  assert.equal((await get("nije-uuid")).status, 404);
});

test("ponovi turns u_izradi into aktivna and records a new attempt", async () => {
  const { id } = await stvori("fpzg", "fpzg.example.hr");
  lazni.odgovor = () => ({ status: 503, body: {} });
  assert.equal((await podigniInstance({ pool, klijent: klijent() }))[0].stanje, "u_izradi");
  let { institucija } = await (await get(id)).json();
  assert.equal(institucija.provisioning.stanje, "u_izradi");
  assert.equal(institucija.pokusaji.ukupno, 1);
  assert.match(institucija.pokusaji.zadnjaGreska, /greška 503/);

  lazni.vratiZadano();
  const res = await ponovi(id);
  assert.equal(res.status, 200);
  institucija = (await res.json()).institucija;
  assert.equal(institucija.provisioning.stanje, "aktivna");
  assert.match(institucija.provisioning.institutionServerId, /^[0-9a-f-]{36}$/);
  assert.equal(institucija.pokusaji.ukupno, 2);
  assert.equal(institucija.pokusaji.zadnjaGreska, null);
  assert.ok(institucija.pokusaji.zadnji);
  assert.equal(lazni.zahtjevi.length, 2);
  const trag = async () =>
    (await pool.query("SELECT akter, radnja FROM admin.trag_radnji WHERE institution_id = $1", [id])).rows;
  assert.deepEqual(await trag(), [{ akter: OPERATER, radnja: "podizanje_ponovljeno" }]);

  const opet = await ponovi(id);
  assert.equal(opet.status, 409);
  assert.deepEqual(await opet.json(), { error: "stanje_konacno", stanje: "aktivna" });
  assert.equal((await trag()).length, 1, "a refused retry leaves no trail row");
  assert.equal(lazni.zahtjevi.length, 2, "aktivna: Institution_server is not called again");
});

test("ponovi on a request still zatrazena raises it; greska slug_zauzet is 409 without a call", async () => {
  const a = await stvori("fpzg", "fpzg.example.hr");
  const b = await stvori("fer", "fer.example.hr");
  assert.equal((await ponovi(a.id)).status, 200);
  assert.equal(lazni.zahtjevi.length, 1);
  lazni.odgovor = () => ({ status: 409, body: { greska: "slug_zauzet" } });
  const rez = await ponovi(b.id);
  assert.equal(rez.status, 200);
  assert.equal((await rez.json()).institucija.provisioning.stanje, "greska");
  const n = lazni.zahtjevi.length;
  const konacno = await ponovi(b.id);
  assert.equal(konacno.status, 409);
  assert.deepEqual(await konacno.json(), { error: "stanje_konacno", stanje: "greska" });
  assert.equal(lazni.zahtjevi.length, n);
});

test("two simultaneous ponovi calls make exactly one attempt", async () => {
  const { id } = await stvori("fpzg", "fpzg.example.hr");
  const [x, y] = await Promise.all([ponovi(id), ponovi(id)]);
  assert.deepEqual([x.status, y.status].sort(), [200, 409]);
  assert.equal(lazni.zahtjevi.length, 1);
  const { institucija } = await (await get(id)).json();
  assert.equal(institucija.pokusaji.ukupno, 1);
  assert.equal(institucija.provisioning.stanje, "aktivna");
});

test("ponovi while another run holds the request is 409 u_toku and makes no attempt", async () => {
  const { id } = await stvori("fpzg", "fpzg.example.hr");
  const holder = await pool.connect();
  try {
    await holder.query("SELECT pg_advisory_lock(110902, hashtext($1::text))", [id]);
    const res = await ponovi(id);
    assert.equal(res.status, 409);
    assert.deepEqual(await res.json(), { error: "u_toku", stanje: "zatrazena" });
    assert.equal(lazni.zahtjevi.length, 0);
    assert.equal((await (await get(id)).json()).institucija.pokusaji.ukupno, 0);
  } finally {
    await holder.query("SELECT pg_advisory_unlock(110902, hashtext($1::text))", [id]);
    holder.release();
  }
});

const red = async (id) =>
  (
    await pool.query(
      "SELECT state, attempts, error_code, operator_subject FROM institutions.instance_provisioning WHERE institution_id = $1",
      [id],
    )
  ).rows[0];
const tragPodizanja = async (id) =>
  (await pool.query("SELECT akter, pojedinosti FROM admin.trag_radnji WHERE institution_id = $1 ORDER BY id", [id])).rows;

test("a request without an operator, also one left in u_izradi before v2, is completed by the one who retries it", async () => {
  const novi = await stvori("fpzg", "fpzg.example.hr", null);
  const zamrznut = await stvori("fer", "fer.example.hr", null);
  // The row as the version before 0004 left it: the guard does not allow this today.
  await pool.query("ALTER TABLE institutions.instance_provisioning DISABLE TRIGGER USER");
  await pool.query(
    "UPDATE institutions.instance_provisioning SET state = 'u_izradi', attempts = 1, last_attempt_at = now(), last_error = 'greška 503' WHERE institution_id = $1",
    [zamrznut.id],
  );
  await pool.query("ALTER TABLE institutions.instance_provisioning ENABLE TRIGGER USER");

  for (const [{ id }, stanje] of [
    [novi, "zatrazena"],
    [zamrznut, "u_izradi"],
  ]) {
    assert.equal((await (await get(id)).json()).institucija.provisioning.cekaOperatera, true);
    const res = await ponovi(id);
    assert.equal(res.status, 200);
    const { provisioning } = (await res.json()).institucija;
    assert.equal(provisioning.stanje, "aktivna");
    assert.equal(provisioning.cekaOperatera, false);
    const { tijelo } = lazni.zahtjevi.at(-1);
    assert.equal(tijelo.operatorSubject, OPERATER);
    assert.equal(tijelo.requestRef, `aps:${id}`);
    assert.deepEqual(await tragPodizanja(id), [{ akter: OPERATER, pojedinosti: { stanje } }]);
  }
});

test("greska neispravan_unos is reopened by ponovi, and the trail names the code", async () => {
  const { id } = await stvori("fpzg", "fpzg.example.hr");
  lazni.odgovor = () => ({ status: 400, body: { greska: "neispravan_unos", polje: "requestRef" } });
  assert.equal((await (await ponovi(id)).json()).institucija.provisioning.stanje, "greska");
  lazni.vratiZadano();
  const res = await ponovi(id, srvToken(DRUGI));
  assert.equal(res.status, 200);
  assert.equal((await res.json()).institucija.provisioning.stanje, "aktivna");
  assert.deepEqual(await red(id), { state: "aktivna", attempts: 2, error_code: null, operator_subject: DRUGI });
  assert.deepEqual(await tragPodizanja(id), [
    { akter: OPERATER, pojedinosti: { stanje: "zatrazena" } },
    { akter: DRUGI, pojedinosti: { stanje: "greska", kodGreske: "neispravan_unos" } },
  ]);
});

test("403 nije_operater leaves the request waiting; another operator completes it", async () => {
  const { id } = await stvori("fpzg", "fpzg.example.hr");
  lazni.odgovor = () => ({ status: 403, body: { greska: "nije_operater" } });
  const odbijen = (await (await ponovi(id)).json()).institucija.provisioning;
  assert.equal(odbijen.stanje, "u_izradi");
  assert.equal(odbijen.cekaOperatera, true);
  assert.match(odbijen.zadnjaGreska, /nije_operater/);
  lazni.vratiZadano();
  assert.equal((await (await ponovi(id, srvToken(DRUGI))).json()).institucija.provisioning.stanje, "aktivna");
  assert.equal(lazni.zahtjevi.at(-1).tijelo.operatorSubject, DRUGI);
});

test("the local password login cannot retry: 403, nothing sent or changed", async () => {
  delete process.env.DUCTURA_ADMIN_PRIJAVA_SRV;
  const { id } = await stvori("fpzg", "fpzg.example.hr", null);
  const prije = await red(id);
  const res = await ponovi(id, izdajToken("ana"));
  assert.equal(res.status, 403);
  assert.equal((await res.json()).error, "potreban_operater");
  assert.deepEqual(await red(id), prije);
  assert.deepEqual(await tragPodizanja(id), []);
  assert.equal(lazni.zahtjevi.length, 0);
});

test("a trail row that cannot be written rolls the attempt back and nothing is sent", async () => {
  const { id } = await stvori("fpzg", "fpzg.example.hr", null);
  const prije = await red(id);
  await assert.rejects(
    obradiPonovi(zahtjev(id, "POST", "/ponovi"), id, {
      zapisi: async () => {
        throw new Error("trag nedostupan");
      },
    }),
    /trag nedostupan/,
  );
  assert.deepEqual(await red(id), prije);
  assert.equal(lazni.zahtjevi.length, 0);
});
