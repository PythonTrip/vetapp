---
source: review of Telegram voice replies and staff delivery @ b3cae796ab45f0351b16c9cba9d464c5ff213f3e
cycle_id: 2026-12-25-review-telegram-delivery
status: Done
complexity: M
criticality: Medium
context: S
---

# Не терять сообщения с вложениями во время анкеты

## Description

При активной анкете входящее вложение сохраняется, но не проходит ни текстовый шаг анкеты, ни обычную отправку уведомления врачу.

## Requirements

- F3 · Medium · messaging/intake.py:151–163. Для входящего файла, который сценарий не обработал, применить обычную маршрутизацию обращения с идентификатором исходного сообщения.
- Допущение для текущих текстовых шагов и кнопок — сохранить шаг и версию анкеты, не подставлять подпись как ответ. Соблюдать настройки подписки и назначение.

## Acceptance Criteria

- Голосовое и фото видны в Inbox и открывают запрос ответа. Уведомление получает только ответственный, пока он не назначен — подписанные сотрудники. Повтор события не создаёт второе уведомление.
- Следующий допустимый текст продолжает анкету с прежнего шага. Ответ врача по-прежнему прерывает анкету.

## Dependencies

- PostgreSQL с миграциями проекта и тестовый транспорт Telegram.

## Context to Load

- `apps/api/src/vetdietderm_api/messaging/intake.py` (edit)
- `apps/api/src/vetdietderm_api/messaging/staff_telegram.py`
- `apps/bot_builder/src/vetdietderm_bot_builder/intake_runtime.py`
- `apps/api/tests/integration/postgres/test_guided_intake.py` (edit)
- `apps/api/tests/integration/postgres/test_conversation_intake.py`

## Verification

Начать анкету на тестовой БД. На вопросе отправить voice дважды с одним update_id, затем фото с подписью. Сверить шаг, число сообщений, получателей и источник уведомлений. Отдельно продолжить текстом и проверить прерывание ответом врача.

## Результат

mega-implementer, попытка 0, без повторного запуска и переформатирования. Дефект воспроизведён до исправления. Прошли 23 теста PostgreSQL с имитатором Telegram, включая повтор события, выбор получателей, продолжение и прерывание анкеты. Пропусков нет. Следующий шаг — ревью цикла.
