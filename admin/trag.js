// The append-only trail of platform admin actions (admin/migrations/0002,
// ARH-S7, decision O1): who, what, when and on which institution.
//
// Every action that changes something writes its row before or together with
// the change, and the action does not happen when the row cannot be written
// (fail closed). Logout is the one exception: it always clears the cookie.
import { dohvatiPool } from "../institutions/db.js";

export const RADNJE = Object.freeze([
  "prijava",
  "odjava",
  "institucija_stvorena",
  "podizanje_ponovljeno",
  "podizanje_konzola",
  "admin_stvoren",
  "admin_lozinka_zamijenjena",
]);

/**
 * Adds one row. `izvrsitelj` is a pg Pool or a client inside a transaction.
 * @param {{akter?: string | null, izvor?: "web" | "konzola", radnja: string, institutionId?: string | null, pojedinosti?: object}} zapis
 */
export async function zapisiTrag(zapis, izvrsitelj = dohvatiPool()) {
  const { akter = null, izvor = "web", radnja, institutionId = null, pojedinosti = {} } = zapis;
  if (!RADNJE.includes(radnja)) throw new TypeError(`nepoznata radnja: ${radnja}`);
  if (izvor === "web" && typeof akter !== "string") throw new TypeError("radnja kroz web mora imati aktera");
  await izvrsitelj.query(
    `INSERT INTO admin.trag_radnji (izvor, akter, radnja, institution_id, pojedinosti)
     VALUES ($1, $2, $3, $4, $5)`,
    [izvor, akter, radnja, institutionId, pojedinosti],
  );
}
