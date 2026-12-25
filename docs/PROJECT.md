---
project_id: vetdietderm
title: Vet Space
updated: 2026-12-25
source: product-discovery
---

# Project: Vet Space

## Project Description

Vet Space is a veterinary clinical workbench for specialists who manage patients, consultations, and follow-up. The first focus segments are veterinary dermatologists and nutritionists. The product does not replace clinical judgment: calculators and guidance must show sources, versions, and leave the final decision to the clinician.

## Target Users

- Private-practice veterinary nutritionists and dermatologists
- Small specialty clinics and cabinets
- Assistants and admins who schedule visits and owner communications

## Business Model

B2B software for private specialists and small clinics (assumption from current product direction). Monetization details are not fixed.

## Product Vision

Vet Space — специализированное клиническое рабочее пространство ветеринарного врача. Рабочий день начинается с «Сегодня», а карточка пациента отвечает на три вопроса. Что актуально сейчас? Что изменилось после прошлого визита? Кто и когда проверит результат?

**Целевой путь** — обращение → выбор пациента → запись → приём → рекомендации → контроль → повторный приём или завершение наблюдения. Возможны консультация без записи, ответ без приёма и сопровождение без Telegram. Врач подтверждает клинические решения. При оценке результата важна доля наступивших контролей, для которых вовремя зафиксированы результат или следующее действие.

**Навигация** — Сегодня, Сообщения, Расписание, Пациенты, Питание, Настройки. «Начать приём» открывает существующее рабочее место в контексте пациента. Подготовка к повторному визиту начинается с обзора проблем, действующих назначений, документов и динамики.

## Current Functionality

Shipped runtime is a stack of clinic UI in `apps/clinic-web/`, the FastAPI backend in `apps/api/`, the Telegram service in `apps/bot_builder/`, and an already provisioned PostgreSQL. Prisma is not in the repository. Clinical calculations are not duplicated in React.

Browser calls go to same-origin `/api/*`. A Next.js Route Handler proxies to FastAPI (`API_INTERNAL_URL`). That handler is transport, not the product backend. The API has no `/owner/*` routes and accepts no owner cookie.

`pnpm compose up` starts the API, bot-builder and clinic UI (Alembic on API start; attachments on a named volume). Compose does not start PostgreSQL. Local `uv` + `pnpm dev` is the other run path. The `owner` Compose profile and `owner-web` service were removed.

### Clinic workspace

- Navigation opens on «Сегодня» with schedule, replies, unfinished encounters and due follow-up. Patient cards and appointment rows link to the existing encounter workspace.
- Client and Patient are separate. Patients is a split-pane workspace: searchable list, read-only card with explicit edit, tabs **Карточка** / **Приёмы** / **Галерея** / **Питание** (`/patients/{id}?tab=`). `?tab=comms` opens **Карточка**
- Patient card includes sex, allergies, chronic conditions, and feeding notes
- Encounters on the patient card and `/encounter`: specialty (dermatology / nutrition / general), type, statuses draft / in progress / completed
- Structured clinical form builder for anamnesis and exam. Generated clinical text plus optional manual edit. Plan remains free text. Diagnoses, VAS 1–10, autosave
- Visit templates: system structured templates ship in the UI (general primary/recheck, dermatology, nutrition, gastro). Clinic and doctor templates may add a JSON `definition`. `standard` rows stay read-only
- Dermatology gallery: lesion photos and PDFs on disk (`ATTACHMENT_DIR`, 8 MiB, JPEG/PNG/WebP/GIF/PDF), metadata and VAS in PostgreSQL, optional link to an encounter. The «Показывать владельцу» flag is stored, but no owner surface reads it after the Owner Cabinet removal
- Schedule (`/schedule`): day list with visit type and status, create / reschedule / cancel, deep-link to `/encounter?appointmentId=`. A completed appointment can carry one manual ruble amount; marking it paid freezes that amount
- Encounter workspace can start from an appointment or without a slot. The first empty complaint linked from an appointment receives the owner request problem text. A complaint the doctor has written stays as written
- The manual phone-and-email journal, its follow-up time, and table `communications` are removed. This cycle does not replace that follow-up
- Nutrition workspace (`/nutrition`): **Рацион и анализ**, **Недавние планы**, **Каталог Foods**
- Patient picker on the ration tab, or «Без пациента · ручной профиль». `?patientId=` from the patient card prefills. Patient remains optional on save
- Food catalog: category tree with product counts, paged as-fed nutrient matrix, server sorting, 50-row load-more, name search. Empty until a category or search is set. **Добавить продукт** opens that same table in a modal. An incomplete ration total shows `≥` and the known amount. Several source rows for one food, nutrient, and basis resolve to the newest `updated_at`, then the greatest `uuid`. Saved diet-plan snapshots stay frozen
- Ration builder and honest FEDIAF 2025 assessment from the in-process provider. Replace-on-save Diet Plan snapshot includes `provider_version` and `provider_checksum`
- Dog/cat assessments resolve energy formula and nutrient profile on the server from the animal card. `therapeutic_goal` is ignored. Species other than dog and cat skip normative comparison
- Adult standards use imported MER profiles: dog low activity → MER95, other adult dog → MER110; cat indoor/low-activity or neutered → MER75, active adult cat → MER100
- Energy is stored as formula reference kcal and adjusted working kcal. Point formulas use the calculated point; range formulas use the midpoint; a percentage adjustment is applied afterward. RER × factor is a secondary cross-check
- Current, target, and expected mature weights are distinct. Dog size class is derived server-side from expected mature weight
- Relevant input edits mark the visible assessment stale. The response carries `input_hash`; a late response cannot restore an older calculation
- Legacy Diet Plans render as stored. Current-version recalc is an explicit clinician action
- Food rows have no species compatibility filter
- Russian UI, theme toggle, sign-in on the start screen (register, email code, password reset). Clinical routers require the HttpOnly session cookie. `/health` is a public process check. Public `/ready` requires the clinical session and then pings PostgreSQL
- List windows: patients/clients 50, foods 50, diet plans 50, appointments 200

### Clinic door and staff-side owner data

- The clinic is the only clinical tenant. There is no personal-workspace switch and no `X-Vetapp-Workspace` header. A doctor's null-tenant clinical rows move into the clinic on the first clinical session
- Each verified doctor works in one clinic and can join another only when that clinic has no patients and no connected owners. Templates, catalog items, and patient-less diet plans move with the doctor. The empty clinic is deactivated and its bot credential is removed. A clinic that already has patients or owners does not move
- The signed-in profile supplies the doctor label (`display_name`, otherwise email). That label is stored on doctor-scoped catalog and template rows as `doctor_name`. Row isolation for `scope = doctor` uses `created_by`
- Each clinic stores its Telegram bot token and webhook secret in PostgreSQL as Fernet ciphertext. `GET /clinic-bot` exposes the credential status, webhook status, username, public `t.me` link and last error. Owners and admins connect or replace a bot through `PUT /clinic-bot`, which registers this deployment's webhook URL and rotates the secret while preserving the integration ID. Saving requires both the encryption key and public HTTPS base URL. `POST /clinic-bot/verify` checks the URL reported by Telegram and repairs a mismatch with the existing secret when available. `POST /clinic-bot/disconnect` clears the local credentials before asking Telegram to remove the webhook.
- The webhook stores private Telegram updates once in PostgreSQL. The API worker records transport completion, and cycle #13 can select those updates even after the clinic disconnects the bot.
- A transport-complete private Telegram update becomes one inbound conversation message. Repeat deliveries do not insert a second row, and only a newer edit changes the stored message.
- Owners and admins manage command replies, files and inline buttons. The unified builder accepts up to 100 commands including /start and /help. The delivery worker sends staff and bot replies. `sent` means Telegram accepted the message. The worker skips `unconfirmed` messages on subsequent passes.
- A conversation message can store one file up to 20 MiB on the existing attachment disk. Staff can send JPEG, PNG, WebP, GIF, PDF, Ogg/Opus voice, MP3 and M4A audio, Word and Excel documents, TXT, CSV, and MP4 or WebM video. The conversation also keeps incoming video notes and static, video, and animated stickers. Gallery and visit-request uploads have an 8 MiB limit.
- Owners and admins manage clinic-wide reply templates with a title and body in «Настройки». Staff who can write insert a template into the editable conversation draft in «Сообщения» and send from the usual composer.
- A conversation message has at most one Patient tag. A new tag must belong to the contact's current Client in the same clinic. A retained tag survives relinking and remains visible as a historical tag.
- «Сообщения» is a three-panel inbox inside the clinic shell: conversation list, chronological chat, and client context. The list orders conversations by the latest message, searches name, Telegram identity, and linked Client, and supports «Требует ответа», assignee, unread and unlinked filters. Read state is per staff member. The unread badge counts conversations and hides at zero. Opening a conversation marks the visible messages read for that staff member. The author's own send marks it read for the author. An automatic bot reply does not.
- Inbox supports assignment, internal notes, request status and optional staff Telegram notices. While a conversation has no assignee, every subscribed staff member with a valid Telegram link receives the client’s text and supported attachment in a private chat with the clinic bot. The first to press «Взять обращение» becomes the assignee and receives the following messages. The current assignee can answer the client by replying to the bot’s message with text or an attachment. The answer appears in Inbox with its author and delivery status. Read state, need for a reply and clinical follow-up have different meanings. See [current behaviour](architecture/telegram-bot-builder.md#обращения-и-личные-уведомления).
- Clinic administrators bind a versioned intake questionnaire to a Telegram command or menu button and preview both branches. Confirmation adds one «Требует ответа» request with the reason and labeled answers to the contact’s conversation. A staff reply stops intake for that conversation and clears its pending reply indicator.
- «Настройки → Telegram-бот клиники» opens connection, staff notifications and four preset intake scenarios. The previous editor remains available for existing configurations. Commands and intake share one revision. Active dialogues keep their pinned version.
- A confirmed intake opens an Inbox request. From a message or selected texts, staff can review the text, choose a linked patient and check upcoming visits before creating an appointment. The reviewed text prefills the clinical complaint. Each selected message links to the booking, and the booking retains the source contact, request timestamp when available, and links to the originals. Opening an encounter from the booking carries those messages into the encounter. A complaint draft can still create a separate encounter.
- The open inbox refreshes the list, the thread, and delivery status in place and keeps the selected conversation and the unsent draft. The composer sends text and at most one allowed file. Viewers can read and cannot send, tag, link, or retry. A disconnected bot leaves history readable and blocks a new send.
- The patient card's client block opens «Сообщения». One linked contact opens that conversation. Several contacts open «Переписки владельца». No linked contact explains that a thread appears after a contact is linked. The inbox does not create a contact or a Patient.
- A compatible message file can be saved to the Patient Gallery with «Добавить в галерею». The gallery row keeps the source message, sender, and received time, links back with «Из сообщения», and does not duplicate the same source attachment for the same patient. The gallery action «Отправить владельцу» prepares those files in the existing composer. Clinical-only metadata stays off that payload.
- «Связать с приёмом» only adds or removes a source link. One message may link to many encounters of its tagged Patient, and one encounter may link to many messages. The encounter workspace shows those links and a collapsible panel that starts on messages tagged with the current patient and can widen to the client conversation.
- A completed encounter can prepare «Отправить владельцу». The clinician chooses the sections and files, previews the patient-facing document, and confirms the send in the existing composer. The sent PDF and the included section and file metadata stay the previewed artifact.
- `GET /join-codes/current` returns the clinic's stored code and organization metadata. It returns no owner join link because no owner host exists
- Owner registrations already stored stay in a queue on `/patients` until acceptance. Editors create or select a client and match animals. Clinicians can create clients and patients without owner accounts. No new owner registration can arrive: owner sign-up, sign-in, Telegram Mini App and Login Widget authentication are removed
- The per-animal chat API and the chat in the registration queue are gone. Owner Cabinet chat history with a valid clinic Telegram identity is copied into one clinic conversation per contact without forwarding messages to Telegram. Source tables `chat_threads`, `chat_messages`, `owner_uploads`, and `owner_telegram_identities` remain
- The clinic publishes one optional questionnaire. Among existing clinic rows, primary wins; otherwise the latest save wins, with the greater questionnaire id breaking a tie. Owner and admin replace the list; member and viewer can read it. Replacing the list does not change submitted answer snapshots
- Stored visit requests remain. Staff confirm a real start, duration, and one of the four bookable visit types (`primary`, `secondary`, `consultation`, `supervision`); confirming also accepts a pending registration in one transaction. Existing legacy types (`recheck`, `procedure`, `telemedicine`) remain readable
- The pending area on `/patients` has «Регистрации» and «Запросы визитов», outside patient search, refreshing every 30 seconds. Observers can read both groups and download files. Editors confirm or reject

Not shipped: Food `species_compatibility`, knowledge/AI handouts, drug checker, English UI, S3, dose/fluids calculators, signed encounters, backup/restore, online acquiring, owner email notices, in-Telegram booking, and clinic-link rotation.

## Open Product Questions

- Concrete B2B pricing and packaging
- Whether leftover `guideline_standards` / `guideline_editions` rows and the `legacy_guidelines` schema should later be dropped
- Whether archival CSV/XLSX and the `docs/data/` FEDIAF JSON twin should later be deleted or kept as source archives
- Whether complementary-food scenarios eventually need a dedicated analysis path
- What `source_uuid` on food nutrient values represents, and whether Source has a clinician UI later
- When to extract FastAPI modules into separate processes
- Whether English UI returns as a later cycle or stays Russian-only
- Whether a later cycle writes nutrition-session overrides, including target body weight, back onto the Patient card
- Whether a later cycle adds Food `species_compatibility` and species-filtered ration search
- Whether archival adult density standards (`dog_adult_density_95/110`, `cat_adult_density_75/100`) later get a clinician cross-check, or stay data-only
- Whether `/settings` later hosts clinic/doctor catalog editing, or that stays inside the encounter workspace
- When owner email returns (verification, password reset, chat and appointment notices)
- When a clinician can rotate a leaked clinic link
- When online visit payment returns beyond the manual ruble amount
- When a doctor can move a clinic that already has patients or connected owners
- Каковы допустимые потеря данных и время восстановления, срок хранения копий и аудита, периодичность проверок и ответственный за восстановление для каждой установки?
- Какие напоминания разрешать для каждой клиники и как владелец может отказаться от них?

## Documentation Map

| Document | Path | Purpose |
| --- | --- | --- |
| Agent instructions | `AGENTS.md` | Rules, commands, and the full document list |
| Roadmap | `docs/ROADMAP.md` | Ordered product cycles and history |
| Architecture | `docs/ARCHITECTURE.md` | Current architecture and data model |
| Legacy decisions | `docs/adr/0000-legacy-decision-log.md` | Archive of decisions made before the split |
| Changelog | `CHANGELOG.md` | Released and unreleased changes |
