# Architecture: Vet Space

<!-- Owner: product-discovery (W) for agreed and target architecture;
implement (W*) for current-state facts only, never agreed decisions or ADRs.
Current and target architecture stay visibly separate: planned changes are on
lines starting `Target:`. A section with no content
is omitted. -->

## Architecture Overview

### Current Architecture

- **Clinic web:** Next.js + TypeScript + Tailwind in `apps/clinic-web/`. UI only. Same-origin `/api` Route Handler proxies to FastAPI. Routing and screen composition stay in `app/`; domain UI in `features/`; technical primitives in `shared/`. See [frontend architecture](../apps/clinic-web/ARCHITECTURE.md).
- **Shared web packages:** UI primitives live in `packages/ui`. The proxy helper lives in `packages/web-proxy` and serves the staff audience only. The Owner Cabinet was removed from the runtime on 2026-11-26 (`92b1971`); its source is in the git history before that commit and on branch `develop/owner-cabinet`.
- **API contract:** FastAPI OpenAPI is the source of truth. `packages/api-contract` holds generated types. `packages/api-client` is the shared HTTP client. Additive `/v1` routes call the same handlers as the existing URLs. See [API contract](api-contract.md).
- **API:** a FastAPI application (Pydantic contracts, synchronous SQLAlchemy) with internal bounded contexts (`patients`, `encounters`, `encounter_templates`, `clinical_catalog`, `attachments`, `appointments`, `catalog`, `guidelines`, `assessments`, `standards`, `messaging`, `telegram`, `owners`, `chat`, `visits`, `questionnaires`). The Telegram Bot Builder in `apps/bot_builder/` is a second process that shares the API package and database and runs the Telegram queue, intake and delivery workers. With an empty `BOT_BUILDER_URL` the API runs those workers itself.
- **Nutrition standards:** `StandardRegistry` holds immutable in-process providers. Active FEDIAF edition is `fediaf/v2025` (`provider_version` `fediaf/v2025/1.1.0`, engine id `nutrition-engine/2.0.0`). `GET /guidelines/active` and assessments read the provider, not SQL guideline rows.
- **Data:** existing PostgreSQL and the shared attachments volume. Compose starts API, clinic UI and bot-builder. The latest migration in this checkout is `0077_staff_reply_notice`. Verify the applied revision separately for each installation.
- **Access:** two staff sign-in modes behind a FastAPI BFF: external module-auth (`MODULE_AUTH_URL`), or Syndex ID through OIDC when `OIDC_CLIENT_ID` and `OIDC_CLIENT_SECRET` are set (see [setup](oidc.md)). The browser holds an opaque HttpOnly staff cookie; tokens stay in `browser_sessions` or `oidc_sessions`. In module-auth mode a doctor without any membership gets a new clinic on first sign-in; OIDC mode does not create clinics. There is no owner authentication: the API has no owner routes, and `vetapp_owner_session` is not accepted. `require_clinical_access` sets `tenant_id` from the doctor's active organization. Organization viewers are read-only except unsaved assessments. Food catalog writes require global `super_admin`.
- **Core entities:** Client, Patient, Encounter, EncounterTemplate, ClinicalCatalogItem, Appointment, Attachment, Food, Nutrient, Diet Plan, Owner account, Clinic link, Clinic bot, Visit request, Visit questionnaire, Clinic contact, Conversation, Conversation message, Reply template, Encounter-message link, Gallery message source, Visit summary artifact. FEDIAF edition identity is provider-owned. `guideline_standards` / `guideline_editions` remain in `public` as leftover metadata. Retained `chat_threads` are archive, not the live inbox.
- **Nutrition analysis model:** Animal Context lets the server independently resolve an Energy Formula and a Nutrient Profile. Compatibility is species + physiological context + required fields. Adult verdicts use imported MER95/110 and MER75/100 concentration profiles. Growth and reproduction keep their published life-stage profiles. Table VII-11 stays reference data and is not auto-selected for adults.
- **Telegram:** keep the [existing runtime](architecture/telegram-bot-builder.md), publication contract and delivery workers. Daily queries and new clinical operations belong in the current FastAPI domains. No separate CRM, scheduler service or workflow engine is planned.

## Data Architecture

Operational source of truth is PostgreSQL for clinical CRM, clinic messaging, retained owner-side tables (not dropped), the Food catalog, and Diet Plan snapshots. Schema is Alembic through head `0077_staff_reply_notice`. Primary keys are UUID (UUIDv6). Timestamps are `timestamptz`. Nutrient inventory and assessment honesty rules live in `docs/Nutrient.md`.

FEDIAF normative values, energy formulas, applicability, and derived expressions are not request-path SQL. They load from `apps/api/src/vetdietderm_api/standards/fediaf/v2025/`. Alembic `0019` moved the former runtime tables into schema `legacy_guidelines`. That schema remains and is not on the request path.

Staff accounts and organization membership live in module-auth. Retained owner accounts, clinic links, clinic bot credentials, and pending registrations live in PostgreSQL (owner sessions are revoked and nothing creates new ones). Assessments are not stored as rows: the engine writes one JSON snapshot onto `diet_plans` at save. Lesion binaries, owner uploads, and visit-request files live on disk; PostgreSQL keeps metadata only.

### Relationship map

```mermaid
erDiagram
    clients ||--o{ patients : owns
    patients ||--o{ encounters : has
    patients ||--o{ appointments : has
    patients ||--o{ attachments : has
    patients ||--o{ diet_plans : "optional"
    patients ||--o| chat_threads : "optional"
    encounters ||--o{ attachments : "optional link"
    encounters ||--o{ appointments : "optional link"
    appointments ||--o| visit_requests : "optional link"

    owner_accounts ||--|| owner_registrations : has
    owner_registrations ||--o{ owner_animals : has
    owner_animals ||--o| chat_threads : "before acceptance"
    owner_accounts ||--o{ visit_requests : requests
    visit_requests ||--o{ visit_request_files : has

    nutrients ||--o{ food_nutrient_values : measured
    foods ||--o{ food_nutrient_values : has
    nutrients ||--o{ nutrient_group_members : member
    nutrient_groups ||--o{ nutrient_group_members : contains
```

`encounter_templates` and `clinical_catalog_items` have no foreign keys. `clinic_links` and `clinic_bots` are one row per clinic. `nutrient_aliases` is an unused leftover with no ORM model.

Archived in `legacy_guidelines` (not on the request path): `guideline_profiles`, `guideline_targets`, `energy_formulas`, `applicability_rules`, `derived_expressions`, `source_references`, `growth_size_classes`, `lactation_factors`.

### Clinical CRM

| Table | Role | Notable columns / formats |
| --- | --- | --- |
| `clients` | Owner | `name`, optional `email`, `phone` |
| `patients` | Animal | `species` `dog` \| `cat` \| `other`; `sex` `male` \| `female` \| `unspecified`; weights and `birth_date`; `life_stage`, `activity`; `neutered` / `pregnant` / `lactating`; `bcs` 1–9; `allergies` and `chronic_conditions` JSONB `string[]`; `feeding_notes`; nullable `creation_key` and `creation_hash`, set only when the patient is created together with its owner: a repeated request with the same key returns the stored pair, and another payload under that key is rejected by hash; unique `(tenant_id, creation_key)` |
| `encounters` | Visit | `specialty` `dermatology` \| `nutrition` \| `general`; `type` `appointment` \| `note` \| `diagnostic` \| `treatment`; `status` `draft` \| `in_progress` \| `completed`; SOAP-ish text; `anamnesis_data` JSONB; `diagnoses` JSONB `string[]`; `prescriptions` JSONB; `vas_score`; `occurred_at` |
| `encounter_templates` | Visit templates | `scope` `standard` \| `clinic` \| `doctor`; `section` `anamnesis` \| `exam` \| `plan`; optional JSONB `definition`; optional `doctor_name`. `standard` is read-only |
| `clinical_catalog_items` | Reusable fields/sections | `kind` `field` \| `section`; `scope` `clinic` \| `doctor`; `key`, `label`; JSONB `definition` |
| `appointments` | Schedule | `starts_at`, `duration_min`; new `visit_type` `primary` \| `secondary` \| `consultation` \| `supervision` (legacy `recheck`, `procedure`, `telemedicine` remain readable); `status` `scheduled` \| `completed` \| `cancelled` \| `no_show`; optional `encounter_uuid`; nullable `amount_rub`; `paid` |
| `attachments` | Gallery metadata | `kind` `lesion_photo` \| `document`; caption, region, VAS; `storage_key` under `ATTACHMENT_DIR`; `owner_visible` and `uploaded_by_owner`, default false |

`anamnesis_data` shape used by the form builder: `{ specialty, version, answers, free_text, documents: { anamnesis, exam } }`. Field types: `binary`, `single_select`, `multi_select`, `number`, `text`, `date`. Legacy encounters without `documents` still open via stored text.

Clinical foreign keys that still govern deletes: patients require a client (`RESTRICT`); encounters, appointments, and attachments cascade from the patient; appointment and attachment encounter links `SET NULL`; diet plans `SET NULL` the patient so a plan can exist without one. The manual journal table `communications` is dropped by `0044_drop_communications`. Follow-up on that journal has no replacement in this cycle. `food_nutrient_values` cascades from the food and restricts the nutrient. Identity of a nutrient value is `(food_uuid, nutrient_uuid, basis, source_uuid)`. `source_uuid` has no `Source` table.

### Owner-side tables (retained, no runtime writer)

Owner Cabinet tables are kept as-is after the runtime removal; none is dropped. Only `owner_sessions` and `owner_telegram_exchanges` rows were deleted (migration `0041_revoke_owner_sessions`).

| Table | Role |
| --- | --- |
| `join_codes` / `clinic_links` | One permanent code per clinic. `clinic_links.clinic_id` is the clinic; `code` points at `join_codes` |
| `owner_accounts` / `owner_sessions` | Retained cabinet identity. `owner_sessions` is emptied by migration and never written |
| `owner_telegram_identities` | Retained Telegram bindings, unused |
| `owner_registrations` / `owner_animals` | Pending cabinet animals. Acceptance sets `client_uuid` and `patient_uuid` |
| `clinic_bots` | One encrypted bot credential per clinic (`connected`, `error` or `disconnected`). `bot_id` and `integration_id` are unique. Webhook status is `not_configured`, `active` or `error` |
| `chat_threads` / `chat_messages` | One thread per owner animal and per patient. Messages are immutable text plus author label |
| `owner_uploads` | Owner photo, document, or chat file on disk. Chat rows attach to a message |
| `visit_questionnaires` / `visit_questions` | Clinic questionnaire. One published clinic row is exposed; other clinic rows stay stored |
| `visit_requests` / `visit_request_files` | Problem, proposed time, answer snapshot, status, optional appointment. Files keep their own disk keys |
| `clinic_invite_transfers` | Recovery rows for a doctor moving into an empty clinic |

### Clinic messaging

Live staff messaging is these tables, not `chat_threads`. A contact has one conversation. A message has at most one Patient tag. File bytes stay on `ATTACHMENT_DIR`. Gallery and visit-request files stay at 8 MiB. A conversation file may be 20 MiB.

| Table | Role | Notable columns / formats |
| --- | --- | --- |
| `clinic_contacts` | One Telegram person per clinic | Immutable `telegram_user_id` and `telegram_chat_id`; staff-editable `local_name`; at most one `client_uuid` |
| `clinic_conversations` | One thread per contact | Unique `(clinic_id, contact_uuid)` |
| `conversation_messages` | Inbound and outbound Telegram text and one file | `direction`, `origin` `telegram` \| `owner_cabinet`, `delivery_status` `queued` \| `sent` \| `failed` \| `unconfirmed`, optional `patient_uuid`, `attachment_kind` |
| `conversation_read_states` | Per-staff read cursor | Unique `(clinic_id, conversation_uuid, user_id)` |
| `clinic_bot_commands` | `/start`, `/help`, and custom commands | Unique `(clinic_id, name)`; menu label and reply text |
| `clinic_reply_templates` | Shared composer text | Required `title` and `body` |
| `staff_telegram` | One staff member's private chat with the clinic bot | Key `(clinic_id, user_id)`; unique `(bot_id, chat_id)`; `preferences` |
| `staff_telegram_notices` | Notices sent to staff | `source_message_uuid` and the Telegram message identity, so a Telegram reply resolves to its conversation; `conversation_messages.staff_reply_notice_uuid` points back to the notice that authorized the reply |
| `gallery_message_sources` | Gallery provenance | One gallery attachment; unique `(message_uuid, patient_uuid)` |
| `encounter_message_links` | Message ↔ encounter | Unique `(encounter_uuid, message_uuid)`; encounters must belong to the tagged patient |
| `visit_summary_artifacts` | Exact previewed owner PDF | `storage_key`, included `sections` and `attachment_uuids`; not rebuilt from later encounter edits |

`clinic_bots.flow` dates to `0060_clinic_bot_flows`. Versioned intake uses `clinic_intake_drafts`, `clinic_intake_versions` and `clinic_intake_runs` (0067). Inbox operations (0068) and staff Telegram notices (0069) extend messaging. Include these records and referenced files in recovery checks.

### Food catalog

| Table | Role | Notable columns / formats |
| --- | --- | --- |
| `nutrients` | Canonical atomic codes (seed `0003_food_catalog`; `0020` canonicalizes units) | `code` unique; `category` `main` \| `mineral` \| `vitamin` \| `amino_acid` \| `fatty_acid`; `base_unit`. Iodine code is `I`. `Se` unit is `mcg` |
| `foods` | Catalog row | `type` `commercial` \| `ingredient` \| `supplement`; `feed_form` `dry` \| `wet` \| `unknown`; browse keys `category` / `subcategory` |
| `food_nutrient_values` | Measured values | `value` numeric nullable (`NULL` ≠ 0); `basis` prefers `per_100g_as_fed`; `value_status` includes `measured`, `calculated`, `estimated`, `trace`, `not_detected`, `unknown` |
| `nutrient_groups` | Derived-ratio groups | Seeded `OMEGA_3` (`ALA`, `EPA`, `DHA`), `OMEGA_6` (`LA`, `AA`) |

Eight import browse categories live on `foods.category`: `сухие корма`, `влажные корма`, `лакомства`, `добавки`, `белки`, `углеводы`, `жиры`, `клетчатка`. Ratios (`Ca/P`, `ω6/ω3`, `/DM`, `/ME`) are calculated, never `nutrients` rows. Mapping detail is in `docs/Nutrient.md`.

### FEDIAF guidelines (provider, not SQL runtime)

Runtime engine reads the active in-process provider. Bundled snapshot: `apps/api/src/vetdietderm_api/standards/fediaf/v2025/normative_data.json` (edition `2025.09`). `provider_checksum` hashes the provider package files.

| Piece | Role |
| --- | --- |
| `StandardRegistry` | Maps `(standard_code, edition)` → provider; `active()` is FEDIAF 2025 |
| `Fediaf2025Provider` | `assess`, `suggest`, `estimate_energy`, `context_options` |
| `guideline_standards` / `guideline_editions` | Leftover public metadata; not consulted by `/guidelines` or `/assessments` |
| `legacy_guidelines.*` | Archived SQL runtime from before `0019` |
| SQL FEDIAF import / publish | Not in the API process |

Adult auto-select uses `dog_adult_mer95` / `dog_adult_mer110` and `cat_adult_mer75` / `cat_adult_mer100`. External publication: [FEDIAF Nutritional Guidelines 2025](https://europeanpetfood.org/wp-content/uploads/2025/09/FEDIAF-Nutritional-Guidelines_2025-ONLINE.pdf).

### Diet plans

| Table | Role | Notable columns / formats |
| --- | --- | --- |
| `diet_plans` | Saved ration + snapshot | `name`; optional `patient_uuid`; `notes`; `ration_json` JSONB; `assessment_snapshot_json` JSONB. One snapshot per save. Read path does not recompute |

`ration_json` is `[{ food_uuid, grams, food_name, food_type, feed_form }, ...]`.

`assessment_snapshot_json` carries `request`, `assessment` / `result`, resolved profile and formula codes, `standard_code`, `edition`, `provider_version`, `provider_checksum`, and `resolved_context`. Missing provenance on old rows maps to `provider_version=legacy/sql`. Legacy snapshots may still use `body_weight_kg` / `expected_adult_weight_kg`; the read mapper accepts those aliases.

### Import artifacts

Never opened by FastAPI request handlers or Next.js. Catalog import is the operator path into PostgreSQL. FEDIAF JSON under `docs/data/` is an archive of the provider snapshot, not the live engine load.

| File | Format | Maps to |
| --- | --- | --- |
| `apps/api/data/products_normalized.json` | JSON array of food objects | `foods` + `food_nutrient_values` via `vetdietderm_api.catalog.import_products` |
| `apps/api/src/vetdietderm_api/standards/fediaf/v2025/normative_data.json` | JSON object, edition `2025.09` | in-process provider |
| `docs/data/fediaf_2025_veterinary_nutrition_database_ru.json` | JSON object | archival twin; not loaded by the API |
| `docs/data/fediaf_2025_veterinary_nutrition_schema.json` | JSON Schema 2020-12 | validates the FEDIAF snapshot |
| `docs/data/fediaf_2025_*.csv`, `docs/data/fediaf_2025_veterinary_nutrition_ru.xlsx` | CSV / XLSX | archival only |

### Off-database storage

| Store | What |
| --- | --- |
| PostgreSQL | Clinical CRM, owner cabinet, Food catalog, Diet Plan snapshots, leftover guideline metadata |
| Provider package | FEDIAF normative data and executable rules |
| `ATTACHMENT_DIR` on disk | Lesion originals, owner uploads, visit-request files, chat and bot attachments, and visit summary PDFs. Compose uses named volume `attachments`. No base64 in primary tables. S3 is later |

### Data, Integrations, and Constraints

- Operational source of truth: PostgreSQL for CRM, cabinet, catalog, and saved plans; in-process FEDIAF provider for assessment. Nutrient semantics: `docs/Nutrient.md`.
- Import artifacts under `docs/data/` are operator CLI or archives. Request handlers do not read those JSON/CSV/XLSX files.
- Clinical outputs remain informational (`GET /guidelines/active` `clinical_warning_ru`).
- UI language: Russian. FEDIAF provider content is Russian.
- Compose binds the clinic UI to `127.0.0.1:3003` and the API to `127.0.0.1:8001`. The only nginx location that forwards directly to FastAPI is `/telegram/webhooks/`. The UI and `/api` requests go to Next.js. Remove the former owner host's nginx route for `127.0.0.1:3004`.

## Architecture Decision Index

No ADRs yet. Decisions made before the documentation split are archived in the
[legacy decision log](adr/0000-legacy-decision-log.md).
