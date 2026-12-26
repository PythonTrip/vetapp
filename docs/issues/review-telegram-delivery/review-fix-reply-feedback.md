---
source: review of Telegram voice replies and staff delivery @ b3cae796ab45f0351b16c9cba9d464c5ff213f3e
cycle_id: 2026-12-25-review-telegram-delivery
status: Done
complexity: M
criticality: High
context: M
---

# Объяснить врачу отказ и неопределённый результат ответа

## Description

Служебное уведомление о назначении не имеет исходного сообщения клиента. После приёма корректного ответа результат сбоя транспорта виден в Inbox, а врач в Telegram может его пропустить.

## Requirements

- F7 · High · messaging/router.py:545, messaging/staff_telegram.py:233–235,428–429. Для ответа на назначение без источника указать, как открыть переписку через кнопку уведомления или ответить на доставленное сообщение клиента. Не выбирать произвольное сообщение.
- F8 · High · messaging/delivery.py:63–86,258–260. При окончательном отказе доставки ответа из Telegram сообщить автору о неудаче. При неопределённом результате предупредить о риске дубля и предложить сверить историю. Не отправлять предупреждение на промежуточном retry.
- Проверять актуальную привязку автора к тому же боту и личному чату перед обратной связью. Исключить данные клиента, сырой ответ провайдера и повтор уже отправленного отказа. Ошибка служебного уведомления не должна менять результат клиентской отправки.

## Acceptance Criteria

- Ответ на назначение без источника даёт инструкцию и не создаёт исходящее сообщение. Ответ на связанное уведомление направляется в исходный чат.
- При failed и unconfirmed врач получает разные подсказки. Статус в Inbox совпадает с исходом. При отключении или замене привязки подсказка не уходит в посторонний чат.

## Dependencies

- `docs/issues/review-telegram-delivery/review-fix-notice-claim.md` — общие изменения обработчика и тестов.
- PostgreSQL с миграциями проекта и тестовый транспорт Telegram.

## Context to Load

- `apps/api/src/vetdietderm_api/messaging/delivery.py` (edit)
- `apps/api/src/vetdietderm_api/messaging/staff_telegram.py` (edit)
- `apps/api/src/vetdietderm_api/messaging/router.py`
- `apps/api/src/vetdietderm_api/owners/telegram.py`
- `apps/api/tests/integration/postgres/test_staff_navigation.py` (edit)
- `apps/api/tests/integration/postgres/test_outbound_delivery.py`

## Verification

В тестовой клинике назначить врача через Inbox, ответить на уведомление о назначении и на сообщение клиента. Смоделировать отказ, retry с успехом, таймаут и сбой служебного сообщения. Сравнить адресатов, число вызовов и статусы в истории. Повторить после перепривязки.

## Результат

mega-implementer, попытка 0, без повторного запуска и переформатирования. На PostgreSQL прошли 64 теста с имитатором Telegram. Проверены отказ, таймаут, повтор, перепривязка и сохранность результата при сбое подсказки. Пропусков нет. Подсказка отправляется однократно. Следующий шаг — ревью цикла.
