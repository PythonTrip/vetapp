---
source: review of VetApp project and deployment @ d05ecfe91379d07c785cdac404aab87b9eb1c783
cycle_id: 2026-12-24-review-vetapp
status: Done
complexity: L
criticality: Blocker
context: M
---

# Восстановить обновление БД со старой перепиской

## Description

На заполненной схеме миграция 0051 читает через текущую ORM колонку assignee_user_id, которая появляется в 0068. Сбой воспроизведён на локальной PostgreSQL.

## Requirements

- **F3** · `apps/api/alembic/versions/0051_owner_chat_history.py:32`. Выполнять перенос запросами и локальными моделями, совместимыми со схемой 0050 и 0051.
- Проверить, что до 0051 готовятся исторические данные запросами к исторической схеме. Убрать из этой части теста вызовы текущего репозитория.
- Сохранить привязку к существующему контакту, клинике и пациенту, предотвращение дублей, файлы и исходные архивные записи. Исключить отправку в Telegram при переносе.

## Acceptance Criteria

- Пустая БД и синтетические исторические данные из 0050 доходят до единственного head.
- Все четыре сценария исторической переписки проходят. Повторный upgrade до head не создаёт повторных сообщений. Downgrade соблюдает существующий контракт миграции.

## Dependencies

- Одноразовая PostgreSQL и синтетический архив, покрывающий конфликты контактов и вложения.

## Context to Load

- `apps/api/alembic/versions/0051_owner_chat_history.py` (edit)
- `apps/api/alembic/versions/0068_inbox_operations.py`
- `apps/api/src/vetdietderm_api/messaging/migrate_owner_chats.py` (edit)
- `apps/api/src/vetdietderm_api/messaging/repository.py`
- `apps/api/src/vetdietderm_api/messaging/models.py`
- `apps/api/tests/integration/postgres/test_owner_chat_migration.py` (edit)

## Verification

Из `apps/api` запустить `uv run pytest tests/integration/postgres/test_owner_chat_migration.py tests/integration/postgres/test_alembic.py -ra` с настроенной локальной `VAT_QA_POSTGRES_DSN`.

## Evidence

- attempt 0, профиль mega-implementer, без повтора: DONE, проверка passed на 8ecf256 (dirty).
- test_owner_chat_migration и test_alembic: 7 passed; сбой UndefinedColumn assignee_user_id воспроизведён до исправления.
- Файл 0051_owner_chat_history.py не менялся: исправление целиком в вызываемом модуле.
