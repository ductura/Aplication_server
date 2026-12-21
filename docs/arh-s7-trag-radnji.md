# ARH-S7: radnje administratora platforme i njihov trag

Plan ARHITEKTURA-ULOGA (ductura/.github#232), odluka O1: operater, admin aplikacije i mrežni inženjer imaju jedan model identiteta, AAI@EduHr uz FIDO2 u Institution_serveru. Aplication_server (APS) služi samo za podizanje instance. Operater je zaseban račun (D-172, D-305).

## Stanje prije ARH-S7

- Računi: tablica `admin.platform_admin`, korisničko ime i lozinka (argon2id). Stvara ih `pnpm admin:stvori` na poslužitelju.
- Prijava: `POST /api/admin/prijava`, samo ime i lozinka. **Drugog faktora nema.** Sesija je HMAC token u kolačiću `ductura_admin`, 8 h.
- Trag: nije postojao. `instance_provisioning` broji pokušaje, ali ne bilježi tko ih je pokrenuo.

## Radnje

| Radnja | Tko je smije | Trag | Što O1 traži |
| --- | --- | --- | --- |
| prijava (`POST /api/admin/prijava`) | račun iz `admin.platform_admin` | da, `prijava` | identitet seli u SRV (AAI + FIDO2); lozinka u APS-u otpada |
| odjava (`POST /api/admin/odjava`) | prijavljeni admin | da, `odjava` | kao prijava |
| tko sam (`GET /api/admin/ja`) | prijavljeni admin | ne (samo čitanje) | kao prijava |
| stvaranje admina, nova lozinka (`pnpm admin:stvori`) | tko ima ljusku na poslužitelju | da, `admin_stvoren` / `admin_lozinka_zamijenjena`, izvor `konzola` | **izvan podizanja**: računi operatera sele u SRV |
| stvaranje institucije i prvi pokušaj podizanja (`POST /api/admin/institutions`) | prijavljeni admin | da, `institucija_stvorena`, u istoj transakciji | ostaje u APS-u (podizanje) |
| novi pokušaj podizanja (`POST /api/admin/institutions/{id}/ponovi`) | prijavljeni admin | da, `podizanje_ponovljeno`, prije poziva | ostaje u APS-u |
| podizanje iz konzole (`pnpm instance:podigni`) | tko ima ljusku na poslužitelju | da, `podizanje_konzola`, prije slanja | ostaje u APS-u |
| popis i detalj institucija, popis fakulteta (`GET`) | prijavljeni admin | ne (samo čitanje) | ostaje u APS-u |
| vezanje osobe uz račun (`institutions.bind_account`, SQL funkcija) | nitko je iz koda ne zove | ne | **izvan podizanja**: identitet osobe pripada SRV-u |

## Trag

Tablica `admin.trag_radnji` (`admin/migrations/0002_trag_radnji.sql`): `vrijeme`, `izvor` (`web` ili `konzola`), `akter` (korisničko ime; prazno samo za konzolu, gdje nitko nije prijavljen), `radnja`, `institution_id` i kratke `pojedinosti`. Okidači odbijaju `UPDATE`, `DELETE` i `TRUNCATE`. Lozinka, token i kolačić nikad se ne upisuju.

Radnja koja nešto mijenja ne događa se ako se red traga ne može upisati. Jedina iznimka je odjava: kolačić se briše uvijek.

## Sljedeći koraci (ne u ovom PR-u)

1. Prijava u APS bez drugog faktora: O1 je rješava selidbom identiteta u SRV. Novi način prijave ovdje se ne uvodi; odluku čeka koordinator.
2. `admin.platform_admin`, `pnpm admin:stvori`, `/api/admin/prijava`, `/odjava`, `/ja`: zamijeniti identitetom iz SRV-a, zatim ukloniti.
3. `institutions.bind_account`: ukloniti novom migracijom kad SRV preuzme vezanje osobe uz račun.
4. Konzolne radnje bilježe se bez imena osobe; nakon selidbe identiteta i one trebaju aktera.
5. Čitanja (`GET`) se ne bilježe; odlučiti trebaju li.
