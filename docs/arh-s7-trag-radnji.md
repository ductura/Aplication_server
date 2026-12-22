# ARH-S7: radnje administratora platforme i njihov trag

Plan ARHITEKTURA-ULOGA (ductura/.github#232), odluka O1: operater, admin aplikacije i mrežni inženjer imaju jedan model identiteta, AAI@EduHr uz FIDO2 u Institution_serveru. Aplication_server (APS) služi samo za podizanje instance. Operater je zaseban račun (D-172, D-305).

## Stanje prije ARH-S7

- Računi: tablica `admin.platform_admin`, korisničko ime i lozinka (argon2id). Stvara ih `pnpm admin:stvori` na poslužitelju.
- Prijava: `POST /api/admin/prijava`, ime i lozinka (ugovor Ductus#2028 §3.4). Sesija je potpisani token u kolačiću `ductura_admin`, 8 h.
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

1. FIDO2 za operatere dolazi s identitetom iz SRV-a (O1). Ovaj PR ne uvodi nov način prijave; redoslijed određuje koordinator.
2. `admin.platform_admin`, `pnpm admin:stvori`, `/api/admin/prijava`, `/odjava`, `/ja`: zamijeniti identitetom iz SRV-a, zatim ukloniti.
3. `institutions.bind_account`: ukloniti novom migracijom kad SRV preuzme vezanje osobe uz račun.
4. Konzolne radnje bilježe se bez imena osobe; nakon selidbe identiteta i one trebaju aktera.
5. Čitanja (`GET`) se ne bilježe; odlučiti trebaju li.

## ARH-S7b: prijava iz Institution_servera

Odluka 21. 12. 2026.: jednokratni kod uz razmjenu između servisa. Instance podiže samo operater; admin aplikacije ne smije u APS. APS ne čuva lozinke. Do prijelaza APS radi samo na internoj mreži.

Zastavica `DUCTURA_ADMIN_PRIJAVA_SRV=1` (zadano isključena). Kad je uključena, lokalna prijava i sesije v1 ne vrijede; kad je isključena, ponašanje je isto kao prije.

| Korak | Tko | Što |
| --- | --- | --- |
| 1 | APS `GET /api/admin/prijava/srv` | nova tajna (32 bajta, base64url) u kolačiću `ductura_admin_srv_state` (5 min, HttpOnly, SameSite=Lax, `Path=/`; u produkciji `__Host-ductura_admin_srv_state` uz Secure); `state` je njezin SHA-256 (base64url, 43 znaka); `303` na `{INSTITUTION_SERVER_PUBLIC_URL}/api/v1/ops/aps-prijava?state=…` |
| 2 | SRV (ARH-S7c, Institution_server #1868 i #1872) | živa sesija, operater, svjež FIDO2, dopuštena mreža; jednokratni kod (43 znaka, najviše 60 s), vezan uz `state`; `303` na `DUCTURA_APS_OPERATOR_LOGIN_URL?code=…&state=…` iz okoline SRV-a. Bez koda SRV (#1872) može vratiti preglednik s `error=login_required`, `second_factor_required` ili `access_denied`; to obrađuje Aplication_front, a izravan poziv APS-a daje `400` |
| 3 | APS `GET /api/admin/prijava/srv/povratak?code=…&state=…` | `state` mora biti SHA-256 tajne iz kolačića. Ako nije, odgovor je `400`, a kod se pošalje na razmjenu s drugim ispravnim stateom i rezultat odbaci. SRV tako kod potroši i zapiše odbijanje, da ga nitko kasnije ne može iskoristiti. Neispravan upit je `400` bez poziva SRV-a |
| 4 | APS → SRV `POST {INSTITUTION_SERVER_URL}/internal/v1/operator-prijava/iskoristi` | `Authorization: Bearer DUCTURA_OPERATOR_EXCHANGE_TOKEN`, tijelo `{code, state}` (najviše 1024 B); odgovor `200 {subjekt, uloga, fido2PotvrdenoU, istjece}` |
| 5 | APS | `uloga` mora biti `operator` (inače `403`), potvrda FIDO2 ne starija od 15 min, `istjece` u budućnosti; red `prijava` u tragu (akter je `subjekt`), pa sesija v2 do `min(istjece, 15 min)` i `303` na `/` |

Odgovori SRV-a pri razmjeni: svaki odgovor osim `200` je odbijanje. `410` znači da je kod nepoznat, iskorišten ili istekao, da je `state` drugi ili da je operater opozvan; APS vraća `401 {"greska":"prijava_istekla","poruka":"Prijava je istekla, pokušaj ponovno."}`. `401` znači da SRV odbija token APS-a (greška podešavanja, `503`). `400` znači da je APS poslao neispravno tijelo (`502`). `404` (razmjena nije podešena na SRV-u), `503` i sve ostalo daju `503`. Ako do isteka FIDO2 potvrde ima manje od minute, APS vraća `409 {"greska":"potvrda_istjece"}` i traži novu potvrdu ključem. Isto vrijedi kad je potvrda po satu APS-a već istekla, ali najviše za minutu (razlika satova). Kad `state` ne odgovara kolačiću, u dnevnik ide jedan redak s razlogom `state`, bez koda i statea. Odgovor je ograničen na 4 KB i ne smije imati druga polja. SRV provodi pravilo da FIDO2 potvrda nije starija od 15 minuta, a APS ga provjerava još jednom.

Token: `DUCTURA_OPERATOR_EXCHANGE_TOKEN` ima isto ime i istu vrijednost na APS-u i na SRV-u.

Preglednik ne zove APS izravno. Početna i povratna ruta stoje u Aplication_frontu (`/administracija/api/v1/prijava/srv` i `…/srv/povratak`), a `DUCTURA_APS_OPERATOR_LOGIN_URL` na SRV-u pokazuje na povratnu adresu fronta. Dok je zastavica uključena, `GET /api/admin/ja` bez sesije uz `401` vraća i `"prijava":"srv"`, pa front zna koju prijavu prikazati.

Ograničenje pokušaja (`admin/ogranicenje.js`, u memoriji procesa): u 15 minuta najviše 20 početaka i 10 povrataka po klijentu; neispravan upit se ne broji, a uspješna prijava vraća svoj pokušaj; iznad toga `429` uz `Retry-After`, bez poziva SRV-a. Adresu klijenta šalje front u `x-ductura-klijent`, a vrijedi samo uz `x-ductura-front-token` jednak varijabli `DUCTURA_ADMIN_FRONT_TOKEN` (ista vrijednost na APS-u i frontu, najmanje 32 znaka, različita od ostalih tokena). `X-Forwarded-For` se ovdje ne čita. Zahtjevi bez tog dokaza dijele jedan ključ, a zahtjevi fronta bez adrese drugi. Prije uključivanja zastavice na frontu zato mora biti podešen pouzdan izvor adrese (README Aplication_fronta). Dok nije, APS jednom po procesu zapisuje `front_bez_izvora_adrese`. IPv6 se broji po /64.

Poznata granica: kad APS vrati `409 potvrda_istjece`, SRV je razmjenu već zapisao kao uspješnu, a sesije APS-a nema. Mjerodavan zapis prijave u APS je `admin.trag_radnji`.

Poznata granica: sesija APS-a nije vezana uz živu sesiju SRV-a. Ako se operater opozove ili odjavi na SRV-u, već izdana sesija APS-a vrijedi do svog isteka, najviše 15 minuta. Sve sesije odmah prekida promjena `DUCTURA_ADMIN_TOKEN_SECRET`.

Spaja se nakon #23 (trag), PR-a za ovisnosti (#24) i SRV PR-a ARH-S7c. Rute i oblik su usklađeni s ugovorom SRV-a (ARH-S7c). Nakon prijelaza uklanjaju se `admin.platform_admin`, `pnpm admin:stvori`, `/api/admin/prijava` i sesije v1.
