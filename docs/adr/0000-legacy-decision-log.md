# Legacy Decision Log

Historical archive of decisions migrated from `docs/PROJECT.md`. It is not a set of ADRs.

- Prototype Prisma runtime is gone. Catalog was imported into PostgreSQL. FEDIAF runtime moved from SQL tables to an in-process provider in `0019`. Schema `legacy_guidelines` stays.
- Happy path works with and without a saved Patient. Nutrition-session overrides, including target body weight, are not written back to the Patient card.
- Client and Patient are separate. The patient card is read-only until the clinician starts an explicit edit.
- A clinic contact stores an immutable Telegram user id and chat id, a staff-editable local name, and at most one Client, with one conversation per contact.
- Each change to a contact's Client link appends an immutable event to that contact's audit history. This cycle has no clinic-wide audit screen.
- One Food catalog. Browse is a category tree, and ration add is a catalog-style modal. Browse stays category-based. Stored `type` remains on the Food row.
- An incomplete ration total shows `≥` and the sum of known contributions in the Итого row. The normative status does not change.
- Catalog table is the primary catalog view: sticky food name, nutrient columns by group, values on `per_100g_as_fed`. Empty until a category or name search. Page size 50 with load-more. Missing values sort last.
- Energy-formula and nutrient-profile inference is server-owned. The client neither selects nor submits the codes. An energy formula does not own exactly one nutrient profile. Compatibility 422 remains for species mismatch, invalid physiological context, and missing required fields.
- Adult profile resolution is deterministic: dog `activity=low` → `dog_adult_mer95`, other adult activity → `dog_adult_mer110`; cat neutered or low-activity/indoor → `cat_adult_mer75`, otherwise → `cat_adult_mer100`.
- `current_body_weight_kg`, `target_body_weight_kg`, and `expected_mature_weight_kg` are distinct. Expected mature weight drives dog growth and server-derived size class.
- `working_energy_kcal = reference_energy_kcal × energy_adjustment_percent / 100`. RER × factor is a secondary cross-check.
- No therapeutic-goal control in the UI. Disease-specific therapeutic profiles stay later.
- Canonical nutrient is atomic. Composites are calculated. Null is never zero and never counts as a met minimum.
- Current behaviour: one assessment snapshot per Diet Plan save, replaced on the next save.
- Food `species_compatibility` is not in the product.
- Encounter anamnesis and exam are structured documents. The current free-text plan includes recommendations and control instructions.
- The clinic is the only clinical tenant. A doctor joins a second clinic only when that clinic is empty of patients and owners.
- Owner Cabinet sign-in and owner routes are removed. The clinic Telegram bot and staff Inbox remain active.
- In archived owner requests the owner describes the visit problem and does not choose a type or specialty. One clinic questionnaire, optional answers. After a conducted visit the doctor enters one ruble amount and marks it paid.
- Lesion originals, owner uploads, and request files live on disk. Compose does not auto-import an existing `data/attachments` tree.
- Next Route Handlers stay the public `/api` path for staff calls. nginx publishes one Telegram webhook path to FastAPI on loopback. The bot token and webhook secret stay off the staff screen, out of logs, and out of stored error text.
- One worker in the FastAPI process atomically claims PostgreSQL updates for all clinics. On restart it requeues unfinished claims below the three-attempt limit. Business processing selects transport-complete `telegram_updates` whose `business_consumed_at` is null. Disconnect keeps those rows.
- The webhook resolves the clinic from the stored integration ID and authenticates the Telegram secret header. It commits private `message` and `edited_message` updates to `telegram_updates` before acknowledging them. Retries for the same bot ID and update ID and all other update kinds are acknowledged without inserting a row. Disconnect stops local intake and retains stored updates even when Telegram does not remove the webhook.
- Online acquiring, a price list, prepayment, no-show fees, owner email, clinic-link rotation, in-Telegram booking, and moving a populated clinic stay later.
- Clinic messaging is a clinic-scoped Telegram contact and one conversation per contact. It replaces the owner-account thread and the thread per animal. Cycle #13 is the domain, API, migration, and delivery. Cycle #14 is the staff workspace. A Telegram user id does not by itself allow a send: the person must have written to the current clinic bot.

### Historical cycle scope (#14–#17)

These constraints describe earlier releases only. For current Inbox and bot behaviour see [Current Functionality](../PROJECT.md#current-functionality). See the current [roadmap](../ROADMAP.md#product-cycle-roadmap).

- Clinic Inbox (#14) is one staff workspace inside the existing clinic shell. «Сообщения» is a three-panel inbox: conversation list, chronological chat, and client context. Read state is per staff member. The composer sends only text and one allowed file; staff metadata stays off that payload. There is no internal note, no message edit or delete, no Patient created from the inbox, and no separate client application. Pet-name search and a replacement app shell stay out.
- Bot Commands, Templates, and Files (#15) is shipped. `/start` and `/help` always exist for the clinic bot and reply with clinic-edited text. The clinic may add up to 10 more commands. Shared reply templates are text inserted into the composer. Conversation files include voice, audio, office documents, video, circles, and stickers, with a 20 MiB conversation limit. Gallery files stay at 8 MiB. Staff do not send circles or stickers. Placeholders, personal templates, and in-Telegram booking stay out. Command inline buttons stay out of #15 and arrive in Interactive Bot Commands (#17).
- Clinical Messaging Integration (#16) keeps the contact-based conversation model and one Patient tag per message, and bridges Patient Gallery and Encounters. “Связать с приёмом” only creates or removes a source link. Copying owner message text into complaint, anamnesis, or plan stays out: the clinician writes those fields. Encounter-message links are many-to-many, but a message may link only to encounters of its tagged patient.
- Interactive Bot Commands (#17) extends the shipped command editor. A command is a screen: formatted text, up to five files, and inline buttons of type `command`, `url`, or `contact_clinic`. Back and main menu are ordinary `command` transitions. Cycles are allowed. Activity and Telegram menu visibility are independent. `/start` and `/help` stay always active and cannot be deleted. The clinic may store up to 100 commands, including hidden and disabled ones. The menu publishes only active visible commands. An unknown exact command can have one clinic reply, off by default. Ordinary text still waits for staff. The settings simulator walks the unsaved draft and does not send or write Inbox. Callback presses are idempotent. Navigation is a compact system line and does not need attention. Contact clinic creates a staff request and one fixed client acknowledgement, not a visit request. History keeps the content Telegram actually accepted. The Bot Builder flow API stays; a running flow still claims the updates it already recognizes, and the command screen only explains that. Owner and admin edit. A node-based scenario builder, variables, branching, questionnaires, broadcasts, in-Telegram booking, AI, and payments stay out.
