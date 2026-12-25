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

## Review Findings

Общее ревью 8ecf256..a265742, исправление разрешил оператор 2026-12-25 сверх обычного повтора.

- **R3** · `apps/api/src/vetdietderm_api/telegram/worker.py:110`. Пока операции очереди непрерывно не удаются, `/ready` отвечает 503; после первой успешной операции снова 200. Обработка при этом продолжает повторы.
- **R4** · `docs/architecture/telegram-bot-builder.md:74`. Описать автоматическое восстановление блокировки и поведение `/ready`.

**Исправлено (R3, R4):** test_telegram_claim_retry и test_telegram_worker: 9 passed, test_bot_builder: 6 passed на 83a26b5 (dirty). Отказ записи воспроизведён триггером PostgreSQL. Заполненный диск, перезапуск сервера PostgreSQL и контейнер не проверялись. Встроенный режим API по-прежнему проверяет в /ready только БД.

**Повторное ревью a265742..d890dbc, 2026-12-25: Spec FAIL, Standards PASS.** Открыто:

- **R11, Important** · `docs/architecture/telegram-bot-builder.md:76`. Сбой `mark_transport_complete` не повторяется с задержкой и не меняет `/ready`; документ обещает обратное.

Исправить R9, R11, R12, R13, R14 и R16 разрешил оператор 2026-12-25; R10 и R15 остаются.

**Исправлено (R11):** три набора тестов очереди и Bot Builder: 19 passed на d890dbc (dirty), новые тесты падают без исправления. Временная ошибка БД при mark_transport_complete повторяется с задержкой 1–30 секунд, не тратит попытку и даёт 503 на /ready. Инструкция приведена в соответствие с кодом.
- Постоянная ошибка класса OperationalError удерживает очередь с 503 до вмешательства.
- Заполненный диск воспроизведён триггером; настоящий диск и перезапуск сервера PostgreSQL не проверялись.
