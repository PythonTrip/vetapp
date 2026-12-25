---
source: review of Telegram voice replies and staff delivery @ b3cae796ab45f0351b16c9cba9d464c5ff213f3e
cycle_id: 2026-12-25-review-telegram-delivery
status: Done
complexity: M
criticality: Blocker
context: M
---

# Сохранить уведомление при сбое до попытки отправки

## Description

Возможное окно потери обнаружено в коде. Связь с конкретным инцидентом не подтверждена. Сейчас очередь фиксирует due_at = NULL до проверки адресата и подготовки сообщения.

## Requirements

- F6 · High · messaging/staff_telegram.py:361–420. Сначала воспроизвести остановку после фиксации захвата до проверки получателя. Проверить состояние очереди после перезапуска.
- Ограничить необратимое снятие с очереди моментом начала попытки транспорта. Восстанавливать работу после заведомо безопасного сбоя подготовки. При неизвестном исходе транспорта исключить автоматический повтор.
- Сохранить исключение параллельной отправки, повторную проверку прав, привязки, статуса обращения и назначения перед передачей. Не включать содержимое сообщений и токены в диагностику.

## Acceptance Criteria

- После сбоя подготовки и перезапуска два обработчика совместно доставляют актуальное уведомление один раз. При смене ответственного прежний врач его не получает.
- После таймаута с возможным принятием Telegram повторной отправки нет. Явный retry соблюдает задержку и суточное окно.

## Dependencies

- `docs/issues/review-telegram-delivery/review-fix-access-after-idle.md` — общие изменения обработчика и тестов.
- PostgreSQL с миграциями проекта и тестовый транспорт Telegram.

## Context to Load

- `apps/api/src/vetdietderm_api/messaging/staff_telegram.py` (edit)
- `apps/api/src/vetdietderm_api/messaging/models.py`
- `apps/api/src/vetdietderm_api/messaging/delivery.py`
- `apps/api/src/vetdietderm_api/owners/telegram.py`
- `apps/api/tests/integration/postgres/test_staff_navigation.py` (edit)
- `docs/architecture/telegram-bot-builder.md` (edit)

## Verification

В тесте PostgreSQL прервать обработчик до транспорта, затем отдельно после приёма запроса имитатором Telegram без возврата результата. Перезапустить два обработчика и сравнить число HTTP-вызовов, due_at и сохранённые идентификаторы. Проверить явный retry_after.

## Результат

mega-implementer, попытка 0, без повторного запуска и переформатирования. На PostgreSQL прошёл 61 тест с имитатором Telegram, включая конкуренцию, ошибку БД и неподтверждённую отправку. Пропусков нет. После фиксации попытки аварийная остановка до HTTP ещё может оставить уведомление без повтора. Следующий шаг — ревью цикла.
