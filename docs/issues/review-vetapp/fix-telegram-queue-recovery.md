---
source: review of VetApp project and deployment @ d05ecfe91379d07c785cdac404aab87b9eb1c783
cycle_id: 2026-12-24-review-vetapp
status: Done
complexity: S
criticality: High
context: M
---

# Восстановление входящей очереди Telegram после отказа БД

## Description

Транспортная задача завершается при ошибке стартового восстановления или при повторной ошибке записи результата. Живой контейнер не возобновляет обработку.

## Requirements

- **F4** · `apps/api/src/vetdietderm_api/telegram/worker.py:92`. Повторять операции восстановления и записи результата после временной ошибки PostgreSQL с ограниченной задержкой между попытками.
- Возобновлять незавершённую работу после восстановления БД. Соблюдать текущий лимит попыток и правила повторного захвата очереди.
- Сохранить остановку по отмене и сигнал неготовности при потере обработки. Логировать этап и тип ошибки без содержимого сообщений и секретов.

## Acceptance Criteria

- Ошибка начального восстановления очереди не завершает задачу.
- После отказа обеих операций записи результата тот же процесс обрабатывает ожидающие и новые события при восстановлении БД. Бизнес-обработка одного события остаётся идемпотентной.
- Остановка процесса не ждёт окончания цикла повторов.

## Dependencies

- Изолированная PostgreSQL и управляемые локальные ошибки транзакций.

## Context to Load

- `apps/api/src/vetdietderm_api/telegram/worker.py` (edit)
- `apps/api/src/vetdietderm_api/main.py`
- `apps/bot_builder/src/vetdietderm_bot_builder/main.py`
- `infra/docker-compose.yml`
- `apps/api/tests/unit/test_telegram_claim_retry.py` (edit)
- `apps/api/tests/integration/postgres/test_telegram_worker.py` (edit)

## Verification

Из `apps/api` запустить `uv run pytest tests/unit/test_telegram_claim_retry.py tests/integration/postgres/test_telegram_worker.py -ra` с локальной PostgreSQL.

## Evidence

- Профиль mega-implementer. attempt 0: не принят, Bot Builder после потери соединения с БД не возобновлял обработку. attempt 1 (повтор использован): DONE, проверка passed на 8ecf256 (dirty).
- test_telegram_claim_retry и test_telegram_worker: 9 passed; test_bot_builder с обрывом соединения через pg_terminate_backend: 4 passed.
- Не проверялись: полная остановка сервера PostgreSQL и контейнер Docker.
- Замечание для ревью: /ready остаётся 200, пока запись в очередь повторяется при живой блокировке.
