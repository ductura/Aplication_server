// POST /api/admin/odjava: clears the ductura_admin cookie.
import { napraviOdjavu, ostaleMetode } from "../../../../admin/prijava.js";

export const POST = napraviOdjavu();
const { OPTIONS, nedopusteno } = ostaleMetode("POST, OPTIONS");
export { OPTIONS, nedopusteno as GET, nedopusteno as PUT, nedopusteno as PATCH, nedopusteno as DELETE };
