// The platform admin session: a token signed with HMAC-SHA256 in the
// `ductura_admin` cookie (contract Ductus#2028 c.6993786629 §3.4). The token
// is stateless: it names the admin and its expiry (8 h). The secret is
// DUCTURA_ADMIN_TOKEN_SECRET (at least 32 characters); rotating it ends every
// session. Without the secret nobody is an admin.
//
// adminIzZahtjeva(request) is the one guard every admin route uses.
import { createHmac, timingSafeEqual } from "node:crypto";

export const KOLACIC = "ductura_admin";
export const TRAJANJE_S = 8 * 60 * 60;
export const KORISNICKO_IME = /^[a-z0-9._-]{3,40}$/;
const VERZIJA = "v1";
const TOKEN = /^v1\.([A-Za-z0-9_-]{1,400})\.([A-Za-z0-9_-]{43})$/;

/** The signing secret, or null when it is missing or too short. */
export function tajna() {
  const s = process.env.DUCTURA_ADMIN_TOKEN_SECRET;
  return typeof s === "string" && s.length >= 32 ? s : null;
}

const potpis = (secret, payload) =>
  createHmac("sha256", secret).update(`${KOLACIC}.${VERZIJA}.${payload}`, "utf8").digest();

/** Issue a token for a normalised user name. Throws without a secret. */
export function izdajToken(korisnickoIme, nowMs = Date.now()) {
  const secret = tajna();
  if (!secret) throw new Error("DUCTURA_ADMIN_TOKEN_SECRET is not set");
  if (typeof korisnickoIme !== "string" || !KORISNICKO_IME.test(korisnickoIme)) throw new TypeError("invalid user name");
  const iat = Math.floor(nowMs / 1000);
  const payload = Buffer.from(JSON.stringify({ sub: korisnickoIme, iat, exp: iat + TRAJANJE_S })).toString("base64url");
  return `${VERZIJA}.${payload}.${potpis(secret, payload).toString("base64url")}`;
}

/** The user name of a valid, unexpired token, or null. */
export function provjeriToken(token, nowMs = Date.now()) {
  const secret = tajna();
  if (!secret || typeof token !== "string") return null;
  const m = TOKEN.exec(token);
  if (!m) return null;
  const sig = Buffer.from(m[2], "base64url");
  if (sig.length !== 32 || !timingSafeEqual(sig, potpis(secret, m[1]))) return null;
  let claims;
  try {
    claims = JSON.parse(Buffer.from(m[1], "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (claims === null || typeof claims !== "object") return null;
  const { sub, iat, exp } = claims;
  const now = Math.floor(nowMs / 1000);
  if (typeof sub !== "string" || !KORISNICKO_IME.test(sub)) return null;
  if (!Number.isSafeInteger(iat) || !Number.isSafeInteger(exp) || exp - iat !== TRAJANJE_S) return null;
  if (iat > now + 60 || exp <= now) return null;
  return sub;
}

/** Value of the admin cookie in a Cookie header; null when absent or sent twice. */
export function tokenIzKolacica(cookieHeader) {
  if (typeof cookieHeader !== "string") return null;
  const values = [];
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq !== -1 && part.slice(0, eq).trim() === KOLACIC) values.push(part.slice(eq + 1).trim());
  }
  return values.length === 1 ? values[0] : null;
}

// --- Login issued by Institution_server (ARH-S7b, decision O1) -------------
// Behind DUCTURA_ADMIN_PRIJAVA_SRV=1, off by default. When it is on, only
// operator sessions that Institution_server vouched for (admin/prijava-srv.js)
// are admins here, and the local password login and its v1 tokens are refused.
// The v2 token carries the operator's Institution_server account id and lives
// at most SRV_TRAJANJE_MAX_S, never longer than Institution_server allowed.
export const SRV_TRAJANJE_MAX_S = 15 * 60;
const SRV_TRAJANJE_MIN_S = 60;
const SRV_VERZIJA = "v2";
const SRV_TOKEN = /^v2\.([A-Za-z0-9_-]{1,400})\.([A-Za-z0-9_-]{43})$/;
export const SRV_SUBJEKT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** True only when DUCTURA_ADMIN_PRIJAVA_SRV is exactly "1". */
export const prijavaIzSrv = (env = process.env) => env.DUCTURA_ADMIN_PRIJAVA_SRV === "1";

const srvPotpis = (secret, payload) =>
  createHmac("sha256", secret).update(`${KOLACIC}.${SRV_VERZIJA}.${payload}`, "utf8").digest();

/**
 * Issue a v2 token for an Institution_server account id, valid until
 * `istjeceMs` but at most SRV_TRAJANJE_MAX_S. Throws without a secret.
 * @returns {{token: string, maxAgeS: number}}
 */
export function izdajSrvToken(subjekt, istjeceMs, nowMs = Date.now()) {
  const secret = tajna();
  if (!secret) throw new Error("DUCTURA_ADMIN_TOKEN_SECRET is not set");
  if (typeof subjekt !== "string" || !SRV_SUBJEKT.test(subjekt)) throw new TypeError("invalid subject");
  const iat = Math.floor(nowMs / 1000);
  const exp = Math.min(iat + SRV_TRAJANJE_MAX_S, Math.floor(istjeceMs / 1000));
  if (!Number.isSafeInteger(exp) || exp - iat < SRV_TRAJANJE_MIN_S) throw new RangeError("session too short");
  const payload = Buffer.from(JSON.stringify({ sub: subjekt, iat, exp })).toString("base64url");
  return { token: `${SRV_VERZIJA}.${payload}.${srvPotpis(secret, payload).toString("base64url")}`, maxAgeS: exp - iat };
}

/** The account id of a valid, unexpired v2 token, or null. */
export function provjeriSrvToken(token, nowMs = Date.now()) {
  const secret = tajna();
  if (!secret || typeof token !== "string") return null;
  const m = SRV_TOKEN.exec(token);
  if (!m) return null;
  const sig = Buffer.from(m[2], "base64url");
  if (sig.length !== 32 || !timingSafeEqual(sig, srvPotpis(secret, m[1]))) return null;
  let claims;
  try {
    claims = JSON.parse(Buffer.from(m[1], "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (claims === null || typeof claims !== "object") return null;
  const { sub, iat, exp } = claims;
  const now = Math.floor(nowMs / 1000);
  if (typeof sub !== "string" || !SRV_SUBJEKT.test(sub)) return null;
  if (!Number.isSafeInteger(iat) || !Number.isSafeInteger(exp)) return null;
  if (exp - iat < SRV_TRAJANJE_MIN_S || exp - iat > SRV_TRAJANJE_MAX_S) return null;
  if (iat > now + 60 || exp <= now) return null;
  return sub;
}

/**
 * @returns {null | {korisnickoIme: string, izvor?: "srv"}} the signed-in
 *   platform admin; with the SRV login on, korisnickoIme is the operator's
 *   Institution_server account id.
 */
export function adminIzZahtjeva(request, nowMs = Date.now()) {
  const token = tokenIzKolacica(request.headers.get("cookie"));
  if (prijavaIzSrv()) {
    const subjekt = provjeriSrvToken(token, nowMs);
    return subjekt ? { korisnickoIme: subjekt, izvor: "srv" } : null;
  }
  const korisnickoIme = provjeriToken(token, nowMs);
  return korisnickoIme ? { korisnickoIme } : null;
}

const atributi = () => `HttpOnly; SameSite=Strict; Path=/${process.env.NODE_ENV === "production" ? "; Secure" : ""}`;

export const kolacicPrijave = (token, maxAgeS = TRAJANJE_S) => `${KOLACIC}=${token}; Max-Age=${maxAgeS}; ${atributi()}`;
export const kolacicOdjave = () => `${KOLACIC}=; Max-Age=0; ${atributi()}`;
