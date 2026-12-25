---
source: review of VetApp project and deployment @ d05ecfe91379d07c785cdac404aab87b9eb1c783
cycle_id: 2026-12-24-review-vetapp
status: Done
complexity: M
criticality: Blocker
context: M
---

# Приём сохраняется в контексте выбранного пациента и записи

## Description

Запоздалое автосохранение может изменить приём другого пациента. Две сессии могут независимо создать приёмы для одной записи. Пустая дата ломает расписание, через которое врач открывает запись.

## Requirements

- **F1** · `apps/clinic-web/src/app/_components/encounter-workspace.tsx:283`. Фиксировать контекст сохранения и применять состояние ответа только к тому пациенту, записи и приёму, для которых начат запрос.
- **F6** · `apps/api/src/vetdietderm_api/appointments/repository.py:169`. Сделать создание приёма и первую связь с записью одной атомарной серверной операцией под блокировкой записи. Сохранить возможность приёма без записи и явного завершения начатого приёма.
- Для повторной операции с той же записью возвращать уже связанный приём или явный конфликт. Исключить молчаливую смену связи и создание второго приёма при повторе после ошибки.
- **F12** · `apps/clinic-web/src/features/appointments/components/schedule-board.tsx:46`. При пустой или невалидной дате использовать последнюю принятую дату либо держать запрос неактивным до валидного ввода. Сохранить границы локального календарного дня.

## Acceptance Criteria

- Поздний ответ пациента А после выбора Б не меняет форму Б; последующее сохранение Б работает только с его приёмом.
- Два одновременных запроса к одной записи оставляют один связанный приём. Сбой операции оставляет согласованные запись и приём.
- Смена даты, её очистка и повторный ввод не ломают страницу и не отправляют некорректный диапазон.

## Dependencies

- `docs/issues/review-vetapp/fix-clinical-list-nulls.md` первым обновляет сгенерированный API-контракт.
- PostgreSQL для проверки конкурентных записей.

## Context to Load

- `apps/clinic-web/src/app/_components/encounter-workspace.tsx` (edit)
- `apps/api/src/vetdietderm_api/appointments/repository.py` (edit)
- `apps/api/src/vetdietderm_api/appointments/router.py` (edit)
- `apps/api/src/vetdietderm_api/encounters/repository.py`
- `apps/clinic-web/src/features/appointments/api.ts` (edit)
- `apps/clinic-web/src/features/appointments/components/schedule-board.tsx` (edit)
- `apps/clinic-web/src/app/_components/audit-regressions.test.tsx` (edit)
- `apps/clinic-web/src/features/appointments/components/schedule-board.test.tsx` (edit)
- `apps/api/tests/integration/postgres/test_concurrent_writes.py` (edit)
- `packages/api-contract/openapi.json` (edit)
- `packages/api-contract/src/generated.ts` (edit)

## Verification

Проверить API тестами конкурентных записей на изолированной PostgreSQL. Запустить `pnpm --filter vetdietderm-web test` и `pnpm api:check` после обновления контракта.

## Evidence

- attempt 0, профиль mega-implementer, без повтора: DONE, проверка passed на cad6168 (dirty).
- API на PostgreSQL (конкурентные записи, связи, клинический поток): 11 passed; web: 176 passed; typecheck, lint, api:check: passed.
- Повтор для записи с приёмом возвращает 409. Проверка в браузере не выполнялась.
- Вне задачи: test_v1_api падает на контракте конструктора (F18).
- После интеграции полный набор API-тестов выявил регрессию: 409 блокировал явную смену пациента вместе с приёмом. attempt 1 (повтор использован): DONE, правило действует только при неизменном пациенте; tests/unit/appointments: 4 passed, конкурентные записи и связи: 6 passed.

## Review Findings

Общее ревью 8ecf256..a265742, исправление разрешил оператор 2026-12-25 сверх обычного повтора.

- **R5** · `apps/clinic-web/src/app/_components/encounter-workspace.tsx:379`. Ошибка сохранения после смены контекста видна врачу с указанием пациента, а несохранённый текст можно вернуть. Форма текущего пациента не меняется.
- **R6** · `apps/clinic-web/src/app/_components/encounter-workspace.tsx:363`. Возврат к тому же приёму во время сохранения и новая правка не приводят к стиранию уже сохранённых полей следующим автосохранением.

**Исправлено (R5, R6):** web 200 passed, typecheck и lint: passed на 83a26b5 (dirty). Проверка в браузере не выполнялась. Черновики хранятся только в памяти вкладки; правки того же приёма с другого устройства по-прежнему не отслеживаются.

**Повторное ревью a265742..d890dbc, 2026-12-25: Spec FAIL, Standards PASS.** Открыто:

- **R12, Important** · `encounter-workspace.tsx:123`. Черновик и блокировка сохранения привязаны к способу открытия, а не к приёму: старый черновик может стереть новые данные того же приёма.
- **R13, Important** · `encounter-workspace.tsx:444`. Повторное открытие экрана во время создания приёма без записи создаёт дубль.
- **R14, Important** · `encounter-workspace.tsx:244`. «Новый приём» восстанавливает правку прежнего приёма, и новый текст попадает в него; завершённый приём может вернуться в черновик.
- **R15, Minor** · `encounter-workspace.tsx:463`. Нет предупреждения о тексте, введённом во время успешного сохранения перед переключением.
- **R16, ранее существовавший** · `features/encounters/hooks.ts:28`. Создание, начатое без сети, может записать текст пациента A пациенту B.

Исправить R9, R11, R12, R13, R14 и R16 разрешил оператор 2026-12-25; R10 и R15 остаются.

**Исправлено (R12, R13, R14, R16; с ними и R15):** web 212 passed, typecheck и lint: passed на d890dbc (dirty), 11 новых тестов падают без исправления. В браузере не проверялось.
- Перед сохранением восстановленного текста приём запрашивается заново: непересекающиеся правки объединяются, при конфликте текст врача остаётся.
- Не закрыто без изменений сервера: приём без записи создаётся повторно, если ответ потерян после сохранения; правки с двух устройств сервер не различает.
