-- Contract v2 of POST /internal/v1/institutions: an institution is founded
-- only by a platform operator, so every request names the person it is sent
-- for (ARH-B5).
--
-- * operator_subject: the Institution_server account id of the operator who
--   signed in through Institution_server and created or retried the request.
--   It never comes from configuration. NULL means that the request waits for
--   a signed-in operator and is not sent: rows from before this migration,
--   rows created with the local admin login, and rows whose operator
--   Institution_server refused (403 nije_operater).
-- * requestRef of the contract is 'aps:' || institution_id, so it needs no
--   column.
ALTER TABLE institutions.instance_provisioning
  ADD COLUMN operator_subject uuid;

-- As 0003, and:
-- * nothing enters u_izradi without an operator;
-- * greska -> u_izradi is allowed for neispravan_unos only. slug_zauzet,
--   domena_zauzeta and every other code stay final;
-- * the operator of a finished request does not change.
CREATE OR REPLACE FUNCTION institutions.provisioning_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF NEW.payload IS DISTINCT FROM OLD.payload OR NEW.institution_id <> OLD.institution_id
     OR NEW.requested_at <> OLD.requested_at THEN
    RAISE EXCEPTION 'provisioning request is immutable' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.state <> OLD.state AND NOT (
       (OLD.state = 'zatrazena' AND NEW.state = 'u_izradi')
       OR (OLD.state = 'u_izradi' AND NEW.state IN ('aktivna', 'greska'))
       OR (OLD.state = 'greska' AND OLD.error_code = 'neispravan_unos' AND NEW.state = 'u_izradi')) THEN
    RAISE EXCEPTION 'provisioning state cannot go from % to %', OLD.state, NEW.state
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.state <> OLD.state AND NEW.state = 'u_izradi' AND NEW.operator_subject IS NULL THEN
    RAISE EXCEPTION 'provisioning needs an operator' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.operator_subject IS DISTINCT FROM OLD.operator_subject AND NEW.state IN ('aktivna', 'greska') THEN
    RAISE EXCEPTION 'operator of a finished request is immutable' USING ERRCODE = 'check_violation';
  END IF;
  NEW.updated_at := pg_catalog.now();
  RETURN NEW;
END
$$;
