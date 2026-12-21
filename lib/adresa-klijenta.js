// The client address of a request that came through Aplication_front.
//
// The browser never reaches this server directly, so a forwarding header alone
// proves nothing: any caller on the internal network could send one. The
// address counts only together with the secret this server shares with
// Aplication_front (DUCTURA_ADMIN_FRONT_TOKEN). Every other request is limited
// under one shared key, apart from the front's clients; the front's requests
// without an address (no trusted source is set there) share another one.
import { createHash, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";

export const ZAGLAVLJE_ADRESE = "x-ductura-klijent";
export const ZAGLAVLJE_TOKENA = "x-ductura-front-token";
export const BEZ_DOKAZA = "bez-dokaza";
export const BEZ_ADRESE = "bez-adrese";

const hash = (s) => createHash("sha256").update(s, "utf8").digest();

/**
 * One key per client: an IPv4 address as it is (also when mapped into IPv6),
 * an IPv6 address by its /64, which one client holds whole. Null when `adresa`
 * is not an IP address.
 */
export function kljucAdrese(adresa) {
  const a = adresa.trim().toLowerCase();
  if (isIP(a) === 4) return a;
  if (isIP(a) !== 6 || a.includes("%")) return null;
  // The URL parser gives the one canonical form (compressed, all groups hex).
  const kanonska = new URL(`http://[${a}]/`).hostname.slice(1, -1);
  const [lijevo, desno] = kanonska.split("::");
  const l = lijevo ? lijevo.split(":") : [];
  const d = desno ? desno.split(":") : [];
  const skupine = desno === undefined ? l : [...l, ...Array(8 - l.length - d.length).fill("0"), ...d];
  if (skupine.slice(0, 5).every((s) => s === "0") && skupine[5] === "ffff") {
    const [v, n] = [parseInt(skupine[6], 16), parseInt(skupine[7], 16)];
    return [v >> 8, v & 255, n >> 8, n & 255].join(".");
  }
  return `${skupine.slice(0, 4).join(":")}::/64`;
}

/** The key of the client's address, BEZ_ADRESE when the front knows none, or BEZ_DOKAZA when the request is not the front's. */
export function klijentIzZahtjeva(request, frontToken) {
  const token = request.headers.get(ZAGLAVLJE_TOKENA);
  if (!token || typeof frontToken !== "string" || frontToken.length < 32) return BEZ_DOKAZA;
  if (!timingSafeEqual(hash(token), hash(frontToken))) return BEZ_DOKAZA;
  return kljucAdrese(request.headers.get(ZAGLAVLJE_ADRESE) ?? "") ?? BEZ_ADRESE;
}
