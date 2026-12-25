# Roadmap: Vet Space

<!-- Owner: product-discovery (W*); Cycle Start moves a row
📋 Defined → 🚧 In Progress; only the Cycle Completion Gate writes ✅ Done.
A section with no content
is omitted. -->

## Product Cycle Roadmap

Stages, in order: **Core** (MVP foundation and critical end-to-end workflows),
**Pro** (desired functionality after Core), **Platform** (post-production
evolution: scale, operations, ecosystem).

Statuses: `⬜ Planned` (accepted direction, no approved PRD), `📋 Defined`
(PRD approved and linked), `🚧 In Progress` (implementation started),
`✅ Done` (implementation and the Cycle Completion Gate passed), `⏸ Deferred`
(postponed without losing place and reason), `❌ Cancelled` (abandoned,
historical reason kept).

Три направления работы. Изменения выпускаем по мере готовности, без обязательных отдельных PRD. [Ранее выполненные и отложенные работы](#cycle-history) сохранены для справки.

### Telegram & Communications · в работе

**Проблема.** Для типовой анкеты администратору приходилось работать с графом. При записи из переписки сотрудник повторно вводил причину визита.

**Поведение.** В настройках доступны подключение, личные уведомления и готовые сценарии записи, дерматологии, питания и контроля. Проверка в симуляторе предшествует явной публикации. Из обращения сотрудник выбирает пациента, проверяет ближайшую запись и редактирует текст для расписания. Связь сообщений с приёмом и сохранение в галерею остаются в Inbox.

**Готовность.** Владелец клиники или администратор может включить и выключить сценарий без графа. Конфликты и неопубликованный черновик защищены. Старые диалоги, история и ручная работа сохраняются. При нескольких питомцах без метки нужен явный выбор. Запись создаётся после подтверждения сотрудником. Из записи доступны исходные сообщения, а по сообщению можно открыть соответствующую запись.

| # | Статус | Этап | Цикл | Результат | PRD |
| --- | --- | --- | --- | --- | --- |
| 22 | ✅ Done | Pro | Обращения врачам в Telegram | Подписанные врачи получают сообщения и вложения по неназначенным обращениям. Первый взявший обращение получает дальнейшие сообщения и может отвечать с вложениями из Telegram. | Trail: `4986e81` |

### Clinical Workspace · в работе

**Реализовано.** «Сегодня» читает расписание, очередь ответов и клинические данные из API. Карточка пациента показывает последний завершённый приём, сохранённые назначения и рекомендации, а также открытые задачи контроля.

**Контроль.** У приёма можно сохранить одну задачу с датой и отметить её выполненной. Задачи на сегодня и просроченные видны в «Сегодня». Рекомендации владельцу можно отдельно выбрать для PDF. Закрытие диалога в Telegram не завершает клинический контроль.

**Осталось.** Назначение ответственного за контроль и несколько независимых задач на один приём.

### Clinical Specialization · запланировано

**Проблема.** Снимки и оценки сложно сравнить с историей терапии. Пересчёт заменяет результат диетологического плана.

**Поведение.** Сопоставлять фотографии одной области и датированные симптомы с назначениями. Связать приём с точной версией рациона, методикой FEDIAF, весом, соблюдением и переносимостью. Сохранить ручной расчёт.

**Готовность.** На повторном приёме врач видит изменения между двумя датами и источник оценки. Пересчёт или обновление каталога не меняет ранее выданную версию. Результат наблюдения доступен в истории.

### Сквозные инженерные требования

- Перед рискованной миграцией проверить восстановление согласованной копии PostgreSQL и файлов в изоляции без отправок. Проверить доступность ключей, связи, документы и фактическое время восстановления. Хранить защищённые копии отдельно, контролировать регулярность и ошибки.
- Проверять роль, клинику и принадлежность пациента на сервере. Обеспечивать целостность при сбоях и повторных запросах. Для критических изменений и выдачи фиксировать исполнителя, время, объект, версию и результат без секретов и полного текста переписки в логах.
- Вместе с изменением проверять основной путь, ограничения доступа, ошибки и совместимость. Обновлять затронутую документацию. Требования сами по себе не подтверждают готовность инфраструктуры.

### Backlog

Автоматические напоминания владельцам, самостоятельное бронирование, длительные программы наблюдения, электронная подпись, новые клинические калькуляторы, лечебные нормативы и дополнительные интеграции. Универсальный Bot Builder заморожен, допустима поддержка совместимости. Новый конструктор требует обоснованной клинической потребности.

## Cycle History

- **2026-12-25 — #22 Обращения врачам в Telegram closed.**
  Outcome: подписанные врачи получают текст и вложения клиента в личном чате с ботом клиники. Первый нажавший «Взять обращение» становится ответственным, получает дальнейшие сообщения и отвечает клиенту из Telegram текстом или вложением. Ответ виден в Inbox с автором и статусом доставки.
  Decision: расширить бота клиники; пока ответственного нет, содержимое получают все подписанные врачи, после взятия обращения только ответственный.
  Reframe Triggers: клиника ограничивает рассылку неназначенных обращений всем врачам; бот не может надёжно передать обязательные виды вложений; обращения распределяются по постоянному врачу клиента.
  ADR: none.
  Evidence: на `104d721` прошли 381 тест API, 218 тестов web, 11 тестов api-client, `pnpm check` и `pnpm api:check`. Telegram в тестах заменён подменой транспорта. Compose E2E не запускался: Docker был выключен.
  Deferred: после выкладки проверить через настоящего бота клиники форматы, подписи и предельные размеры вложений в обе стороны; при следующем запуске CI проверить Compose E2E.
  Открытое замечание: окно «Уведомления Telegram» всё ещё сообщает, что в личный чат приходят только тип события и ссылка.
  Trail: `01701b4`..`9ec8840`, merge `104d721`; PRD at `4986e81`.
- **2026-12-25 — review-vetapp closed.**
  Source: review of VetApp project and deployment @ `d05ecfe`.
  Outcome: исправлены 10 групп дефектов: доступ наблюдателя к расчётам, приглашения и выбор клиники, списки пациента и приёма, миграция старой переписки, черновики сообщений, целостность приёма, совместное сохранение пациента и владельца, очередь Telegram, совместимость `/v1`, сборка образов и CI.
  Evidence: на `2064f9f` прошли 379 тестов API, 229 тестов web, `pnpm check`, `pnpm api:check` и Compose E2E. Итоговые ревью приёма, клиник и Telegram: PASS. Живой браузер, GitHub Actions и настоящий module-auth не проверялись.
  Deferred: до выкладки проверить, что module-auth включает `eeba6e9`, что в `clinic_invite_transfers` нет строк в фазах `accepted` и `closing`, и применить миграции 0074 и 0075; после push проверить запуск CI.
  Открытые дефекты, заметные в работе: «Начать приём» из карточки создаёт пустой черновик; завершение приёма из карточки не завершает запись; приём из кеша открывается без сверки с сервером. Сервер не проверяет версию приёма при PATCH, а повторное создание приёма без записи после потерянного ответа даёт дубль. Редкие замечания R10, R20, R21, R26–R34 описаны в файлах задач.
  Trail: `d05ecfe`..`4b32c6d`; issues at `4b32c6d`.
- 2026-12-13 — Дальнейшие работы сгруппированы по трём продуктовым направлениям. Архивные PRD не определяют очередь разработки.

### Архив roadmap до 13.12.2026

Статусы завершённых циклов относятся к моменту их выпуска. Архивные описания не задают текущий объём работ.

| # | Status | Stage | Cycle | Product Outcome | PRD / Issues |
| --- | --- | --- | --- | --- | --- |
| 1 | ✅ Done | Core | FEDIAF Stronger | Nutritionist can run a confirmed FEDIAF 2025 happy path on the prototype (JSON SoT, stage confirm, therapeutic gate, Diet Plan `fediafMeta`); NRC/CSV runtime removed. Quality bar was not shipped. | Historical PRD/issues cleaned 2026-08-31 |
| 2 | ❌ Cancelled | Core | FEDIAF Relational Assessment | Trustworthy Postgres-backed ration analysis on the Next/Prisma prototype. Cancelled: the same clinical outcome shipped on the split stack in cycle 3. | Historical PRD cleaned 2026-08-31 |
| 3 | ✅ Done | Core | Split-Stack Nutrition | Nutritionist uses the rebuilt workbench (Next.js UI + one FastAPI process + existing PostgreSQL): Client/Patient, Food catalog, ration, honest FEDIAF 2025 assessment, reproducible saved plan. The therapeutic-goal gate from this cycle was removed in #4. | Historical PRD cleaned 2026-12-07 |
| 4 | ✅ Done | Core | Nutrition Workbench Polish | Nutritionist picks a Patient on `/nutrition`, browses Foods as a category-filtered nutrient table, and always gets a FEDIAF comparison after confirm. Confirmed profile and MER formula were strictly paired until #6. | Historical PRD cleaned 2026-12-07 |
| 5 | ✅ Done | Core | Clinical CRM Pivot | Client/Patient/Encounter workspace with schedule, attachments, communications, structured form builder, encounter templates, and accounts with an organization. Signed encounters and encounter-stored calculations remain in Specialty Depth (#19). | — |
| 6 | ✅ Done | Core | Nutrition Context Split | Energy formulas and nutrient profiles stay independent. The server resolves both from the animal card. Adult verdicts use imported MER95/110 and MER75/100 profiles. Stale results cannot look valid. | Historical PRD cleaned 2026-12-07 |
| 7 | ✅ Done | Pro | Owner Cabinet | A pet owner registers animals, chats, requests a visit, and downloads files the clinician shares. The later clinic door (#9) replaced doctor-code join and the platform bot. Runtime removed 2026-11-26; source archived on `archive/owner-cabinet`. | Historical PRD cleaned 2026-12-07 |
| 8 | ✅ Done | Platform | Pilot Hardening | The running API calculates nutrition only with the in-process FEDIAF provider. Public `/ready` requires the clinical session. The container waits for PostgreSQL before the UI starts. Backup and restore stay later. | Historical PRD cleaned 2026-12-07 |
| 9 | ✅ Done | Pro | Clinic Bot | Each clinic, including a solo doctor, has its own Telegram bot. The administrator pastes the bot token. Owners entered that clinic's cabinet from the bot or from one clinic link (owner entry removed 2026-11-26; clinic bot credentials remain). The personal workspace and the platform bot are gone. Closed 2026-11-07. | Historical PRD cleaned 2026-12-07 |
| 10 | ✅ Done | Pro | Booking by Problem | The owner requests a visit by describing the problem, without choosing a type or specialty. The clinic questionnaire stays optional. After the visit is conducted, the doctor enters one ruble amount and marks it paid. Closed 2026-11-17. | Historical PRD cleaned 2026-12-07 |
| 11 | ✅ Done | Pro | Catalog Browse | On Расчёт рациона, the nutritionist filters the Food catalog from a category tree, adds a ration food from that same nutrient table in a modal, and reads an incomplete ration total as ≥ the known amount. Closed 2026-11-26. | Historical PRD cleaned 2026-12-07 |
| 12 | ✅ Done | Platform | Telegram Bot Gateway | Each clinic connects, checks, and disconnects its own Telegram bot. The platform verifies the webhook URL, durably receives private updates, and processes them on a PostgreSQL queue inside the existing API process. Staff see bot health. | Historical PRD cleaned 2026-12-07 |
| 13 | ✅ Done | Pro | Client Contacts and Messaging Domain | A person who messages the clinic bot becomes a clinic contact with one conversation. The staff API can link a Client, tag a Patient, and deliver a reply. The phone journal and the per-animal chat leave the product. This cycle has no new messaging screens. | Historical PRD cleaned 2026-12-07 |
| 14 | ✅ Done | Pro | Clinic Inbox | Staff read and reply to clinic Telegram conversations in «Сообщения»: a three-panel inbox, per-staff read state, client context, and delivery through the clinic bot. Closed 2026-12-07. | Historical PRD cleaned 2026-12-07 |
| 15 | ✅ Done | Pro | Bot Commands, Templates, and Files | Each clinic configures `/start`, `/help`, and its own bot commands, staff insert shared reply templates in «Сообщения», and the conversation keeps voice, office documents, video, circles, and stickers. Closed 2026-12-07. | Historical PRD cleaned 2026-12-07 |
| 16 | ✅ Done | Pro | Clinical Messaging Integration | Staff move clinically relevant owner messages and files between Inbox, Patient Gallery, and Encounters, reply from the encounter context, and send an explicit patient-facing visit summary through the existing composer. Closed 2026-12-07. | Historical PRD cleaned 2026-12-07 |
| 17 | ⏸ Deferred | Pro | Interactive Bot Commands | Owner and admin turn each clinic bot command into a screen: formatted text, files, and inline buttons that open other commands, with a local simulator and an Inbox record of what the bot actually sent. | [PRD](prd/2026-12-07_interactive-bot-commands_prd.md) (draft) |
| 18 | ✅ Done | Pro | Guided Clinic Bot Scenarios | Clinic administrators publish branching intake dialogues. Staff receive a confirmed request in Inbox and can take over an active dialogue. Closed 2026-12-10. | Historical PRD cleaned 2026-12-10 |
| 19 | ⏸ Deferred | Pro | Specialty Depth | Stronger derm/nutrition encounter templates, follow-up CRM, signed encounters, encounter-stored calculations, additional clinical calculators (dose, fluids), and disease-specific therapeutic nutrient profiles if still wanted. No PRD yet. | — |
| 20 | ✅ Done | Pro | Bot Scenario Editor | Clinic administrators can trace a branch, edit a step, test the client dialogue and publish from one workspace. Closed 2026-12-11. | Historical PRD cleaned 2026-12-25 |
| 21 | ⏸ Deferred | Pro | Clinic Inbox Operations | Staff reply in context, edit or withdraw outgoing Telegram messages, record internal notes, assign conversations, and find conversations awaiting a reply. | [PRD](prd/2026-12-11_clinic-inbox-operations_prd.md) (draft) |

### Предыдущие решения

- 2026-08-28 — Cycle 2 **FEDIAF Relational Assessment** was cancelled. The clinical outcome moved to Split-Stack Nutrition (#3) instead of an in-place Prisma cutover.
- 2026-08-30 — Cycle #6 **Nutrition Context Split** closed. Energy and nutrient standards are independent. Food species gating stayed out.
- 2026-10-27 — Cycle #5 closed on the shipped CRM workspace. Signed encounters and encounter-stored calculations moved to Specialty Depth. Cycle #8 **Pilot Hardening** closed the same day: SQL FEDIAF import/publish left the API, and public `/ready` requires the clinical session.
- 2026-11-03 — Cycle #7 **Owner Cabinet** closed on the shipped cabinet.
- 2026-11-07 — Cycle #9 **Clinic Bot** closed. The personal workspace and the platform bot were removed. Specialty Depth moved to #11.
- 2026-11-17 — Cycle #10 **Booking by Problem** closed on the problem request, one optional clinic questionnaire, staff visit classification, and one manual ruble charge. Specialty Depth was recorded as the next cycle. No PRD was written for it.
- 2026-11-25 — **Catalog Browse** was inserted as #11 ahead of Specialty Depth. Specialty Depth moved to #12 and still has no PRD. The Catalog Browse PRD is a draft.
- 2026-11-26 — Owner Cabinet runtime removed from `main` (owner-web, owner-features, owner auth/API, Mini App/widget). Source frozen on `archive/owner-cabinet`. Clinic bot credentials and staff queues retained; owner sessions revoked by Alembic `0041`.
- 2026-11-26 — Catalog Browse (#11) closed. The clinic nutrition UI has the category tree, the ration-add catalog modal, and the `≥` lower bound. Telegram Bot Gateway is #12. Clinic Telegram Conversation is #13. Specialty Depth moved to #14.
- 2026-11-27 — Clinic Telegram Conversation (#13) was defined as **Client Contacts and Messaging Domain**: domain, API, migration, and delivery, with a draft PRD. The staff workspace was inserted as **Clinic Messaging Interface** (#14). Specialty Depth moved to #15.
- 2026-11-28 — Cycle #14 was renamed **Clinic Inbox** and received a draft PRD. The staff workspace stays Planned until that PRD is approved. Specialty Depth remains #15.
- 2026-11-28 — **Bot Commands, Templates, and Files** was inserted as #15 ahead of Specialty Depth. Specialty Depth moved to #16 and still has no PRD. The new cycle PRD is a draft.
- 2026-11-29 — **Clinical Messaging Integration** was inserted as #16 ahead of Specialty Depth. Specialty Depth moved to #17. The new cycle bridges Inbox, Patient Gallery, and Encounters while preserving the existing contact-based conversation model and explicit send confirmation.
- 2026-12-07 — Cycles #14 **Clinic Inbox**, #15 **Bot Commands, Templates, and Files**, and #16 **Clinical Messaging Integration** closed on the shipped clinic workspace. Specialty Depth remains #17 and still has no PRD.
- 2026-12-07 — Completed cycle PRD files were removed. Cycles #3–#4 and #6–#16 no longer link a PRD. Specialty Depth (#17) still has no PRD.
- 2026-12-07 — **Interactive Bot Commands** was inserted as #17 ahead of Specialty Depth. Specialty Depth moved to #18 and still has no PRD. The new cycle PRD is a draft. It extends shipped bot commands and leaves the Bot Builder flow API in place.

- 2026-12-09 — Guided Clinic Bot Scenarios was agreed as Pro cycle #18 after Interactive Bot Commands. Specialty Depth moved to #19. Publication, guided transitions and Inbox handoff belong to the new cycle.
- 2026-12-10 — Cycle #18 **Guided Clinic Bot Scenarios** closed. The completed PRD and issue files were removed.
