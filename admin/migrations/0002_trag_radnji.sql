-- Trail of every platform admin action on the application server (ARH-S7,
-- decision O1). One row says who (akter), what (radnja), when (vrijeme) and
-- on which institution. Rows are only ever added: UPDATE, DELETE and
-- TRUNCATE are refused by triggers. No password, token or cookie value is
-- ever stored here.
CREATE TABLE admin.trag_radnji (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  vrijeme timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- web: a signed-in admin through an /api/admin route; konzola: a pnpm
  -- script on the server, where nobody is signed in and akter is null.
  izvor text NOT NULL CHECK (izvor IN ('web', 'konzola')),
  akter text CHECK (akter ~ ('^[a-z0-9._-]{3,40}$' COLLATE "C")),
  radnja text NOT NULL CHECK (radnja IN (
    'prijava', 'odjava', 'institucija_stvorena', 'podizanje_ponovljeno',
    'podizanje_konzola', 'admin_stvoren', 'admin_lozinka_zamijenjena'
  )),
  -- No foreign key: the trail outlives the institution row.
  institution_id uuid,
  pojedinosti jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (
    jsonb_typeof(pojedinosti) = 'object' AND octet_length(pojedinosti::text) <= 2000
  ),
  CHECK (izvor = 'konzola' OR akter IS NOT NULL)
);

CREATE FUNCTION admin.trag_radnji_samo_dodavanje() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'admin.trag_radnji is append-only' USING ERRCODE = '55000';
END
$$;

CREATE TRIGGER trag_radnji_bez_izmjene BEFORE UPDATE OR DELETE ON admin.trag_radnji
  FOR EACH ROW EXECUTE FUNCTION admin.trag_radnji_samo_dodavanje();
CREATE TRIGGER trag_radnji_bez_brisanja BEFORE TRUNCATE ON admin.trag_radnji
  FOR EACH STATEMENT EXECUTE FUNCTION admin.trag_radnji_samo_dodavanje();
