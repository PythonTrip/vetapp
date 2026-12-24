---
source: review of VetApp project and deployment @ d05ecfe91379d07c785cdac404aab87b9eb1c783
cycle_id: 2026-12-24-review-vetapp
status: Done
complexity: M
criticality: Blocker
context: M
---

# Восстановить проверку совместимости API и интеграционных тестов

## Description

Проверка v1 падает на маршруте конструктора. Интеграционные тесты сравнивают эквивалентные временные метки как строки и требуют жёсткую ссылку даже в среде, где разрешено только копирование.

## Requirements

- **F18** · `apps/api/tests/integration/test_v1_api.py:34`. Восстановить контракт `/v1/staff/clinic-bot/builder` в OpenAPI основного API. Сверить маршрутизацию и определения с действующим Bot Builder. Сохранить проверку staff session и коды ошибок.
- **F19** · `apps/api/tests/integration/postgres/test_outbound_delivery.py:229` и `:418`. Сравнивать даты по значению и сохранить проверки идентичности остального тела. Выполнить тесты с UTC и часовым поясом со смещением.
- **F20** · `apps/api/tests/integration/postgres/test_conversation_intake.py:649`. Проверять равенство байтов и независимый жизненный цикл копии на всех файловых системах. Проверять общий inode при поддерживаемой жёсткой ссылке и отдельно покрыть переход на копирование при отказе.

## Acceptance Criteria

- OpenAPI содержит v1-операцию с защищённой сессией, а тест совместимости проходит. Генерируемые файлы совпадают с API.
- Редактирование отправленного сообщения и чтение шаблонов проходят при UTC и часовом поясе со смещением.
- Галерея сохраняет происхождение, идемпотентность и возможность открыть файл после удаления исходного вложения при обоих режимах копирования.

## Dependencies

- `docs/issues/review-vetapp/fix-patient-client-save.md` обновляет API-контракт перед этой задачей.
- Изолированная PostgreSQL. Режимы Bot Builder с отдельным процессом и встроенным обработчиком.

## Context to Load

- `apps/api/src/vetdietderm_api/routing.py` (edit)
- `apps/api/src/vetdietderm_api/v1.py` (edit)
- `apps/bot_builder/src/vetdietderm_bot_builder/router.py`
- `apps/api/src/vetdietderm_api/bot_builder_gateway.py`
- `apps/api/src/vetdietderm_api/attachments/storage.py`
- `apps/api/tests/integration/test_v1_api.py` (edit)
- `apps/api/tests/integration/postgres/test_outbound_delivery.py` (edit)
- `apps/api/tests/integration/postgres/test_conversation_intake.py` (edit)
- `packages/api-contract/openapi.json` (edit)
- `packages/api-contract/src/generated.ts` (edit)

## Verification

Запустить указанные интеграционные файлы и `pnpm api:check`. Повторить проверки timestamp с UTC и часовым поясом со смещением.

## Evidence

- attempt 0, профиль mega-implementer, без повтора: DONE_WITH_CONCERNS, проверка passed на fbf8cbd (dirty).
- test_v1_api: 9 passed; test_outbound_delivery и test_conversation_intake: по 41 passed с PGTZ=UTC и Asia/Kathmandu; Bot Builder: 27 passed; api:check и web: passed.
- Пропуск: файловая система без жёстких ссылок недоступна, копирование проверено принудительным отказом.
- Для ревью: точный список путей с telegram в test_v1_api дополнен тремя действующими маршрутами /inbox/telegram.
