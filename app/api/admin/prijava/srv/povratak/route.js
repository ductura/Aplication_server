// GET /api/admin/prijava/srv/povratak: Institution_server sends the browser
// back here with a one-time code (admin/prijava-srv.js). 404 unless
// DUCTURA_ADMIN_PRIJAVA_SRV=1.
import { ostaleMetode } from "../../../../../../admin/prijava.js";
import { napraviPovratak } from "../../../../../../admin/prijava-srv.js";

export const GET = napraviPovratak();
const { OPTIONS, nedopusteno } = ostaleMetode("GET, HEAD, OPTIONS");
export { OPTIONS, nedopusteno as POST, nedopusteno as PUT, nedopusteno as PATCH, nedopusteno as DELETE };
