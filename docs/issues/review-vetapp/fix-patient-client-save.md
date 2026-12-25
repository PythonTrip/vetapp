---
source: review of VetApp project and deployment @ d05ecfe91379d07c785cdac404aab87b9eb1c783
cycle_id: 2026-12-24-review-vetapp
status: Done
complexity: M
criticality: Blocker
context: M
---

# Согласованное сохранение пациента и владельца

## Description

Комбинированная форма отправляет владельца раньше пациента. Ошибка второй операции оставляет владельца без пациента или сохраняет только часть изменений.

## Requirements

- **F9** · `apps/clinic-web/src/features/patients/components/patients-workspace.tsx:399` и `apps/clinic-web/src/features/patients/components/patient-detail.tsx:90`. Провести валидацию обеих частей формы до записи, включая целочисленные поля беременности и лактации по контракту API.
- Сохранять комбинированное создание и комбинированное обновление одной транзакцией и одним подтверждением для интерфейса.
- Сохранить самостоятельное создание владельца и привязку пациента к ранее созданному владельцу. Проверять клинику и доступ до изменения связанных записей.
- Защитить комбинированное создание от повторной отправки после потери ответа без дедупликации по имени или телефону.

## Acceptance Criteria

- Невалидный пациент и отказ записи не оставляют нового владельца и не изменяют контакты существующего.
- Повтор той же операции после потери ответа возвращает ту же пару записей. Создание с существующим владельцем продолжает работать.

## Dependencies

- `docs/issues/review-vetapp/fix-clinic-encounter-integrity.md` обновляет API-контракт перед этой задачей.
- Изолированная PostgreSQL.

## Context to Load

- `apps/clinic-web/src/features/patients/components/patients-workspace.tsx` (edit)
- `apps/clinic-web/src/features/patients/components/patient-detail.tsx` (edit)
- `apps/clinic-web/src/features/patients/form.ts` (edit)
- `apps/clinic-web/src/features/patients/api.ts` (edit)
- `apps/api/src/vetdietderm_api/patients/router.py` (edit)
- `apps/api/src/vetdietderm_api/patients/repository.py` (edit)
- `apps/api/src/vetdietderm_api/patients/schemas.py` (edit)
- `apps/api/tests/integration/test_patient_client_filter.py` (edit)
- `apps/clinic-web/src/features/patients/components/patient-detail.test.tsx` (edit)
- `packages/api-contract/openapi.json` (edit)
- `packages/api-contract/src/generated.ts` (edit)

## Verification

Проверить отказ, корректную форму и повтор в API-тесте на PostgreSQL. Запустить `pnpm --filter vetdietderm-web test` и `pnpm api:check`.

## Evidence

- attempt 0, профиль mega-implementer, без повтора: DONE_WITH_CONCERNS, проверка passed на dd8306d (dirty).
- API на PostgreSQL: 4 passed; web: 192 passed; typecheck, lint, api:check, upgrade/downgrade 0075: passed.
- Проверка в браузере не выполнялась. alembic check сообщает о расхождениях в других таблицах.
- Замечания для ревью: форма создания клиента из переписки (inbox-create-client-form) по-прежнему отправляет отдельные запросы; имя пациента длиннее 255 символов даёт 500.
- Общее ревью нашло двойное JSON-кодирование тела: создание из интерфейса всегда получало 422, тесты подменяли вызов API. attempt 1 (повтор использован): DONE, исправлено, добавлены тесты на уровне fetch; web: 193 passed, typecheck и lint: passed на a265742 (dirty).

## Review Findings

Общее ревью 8ecf256..a265742, исправление разрешил оператор 2026-12-25 сверх обычного повтора.

- **R7** · `docs/PROJECT.md:142`, `:191`. Описать поля и ограничение миграции 0075, актуальную последнюю миграцию.
- **R8** · `apps/clinic-web/src/features/inbox/api.ts:84`. Заметка в чате отправляется с двойным JSON-кодированием; отправлять объект и проверить тестом на уровне fetch.

**Исправлено (R7, R8):** web 194 passed, typecheck и lint: passed на 83a26b5 (dirty). Тест на уровне fetch падает без исправления. Прежний тест chat.test.tsx закреплял двойное кодирование, его ожидание исправлено. Контролёр также обновил устаревший head миграций в разделе данных PROJECT.md.
