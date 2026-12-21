// GET /api/admin/prijava/srv: starts the login issued by Institution_server
// (admin/prijava-srv.js). 404 unless DUCTURA_ADMIN_PRIJAVA_SRV=1.
import { ostaleMetode } from "../../../../../admin/prijava.js";
import { napraviPocetak } from "../../../../../admin/prijava-srv.js";

export const GET = napraviPocetak();
const { OPTIONS, nedopusteno } = ostaleMetode("GET, HEAD, OPTIONS");
export { OPTIONS, nedopusteno as POST, nedopusteno as PUT, nedopusteno as PATCH, nedopusteno as DELETE };
