---
source: review of Telegram voice replies and staff delivery @ b3cae796ab45f0351b16c9cba9d464c5ff213f3e
cycle_id: 2026-12-25-review-telegram-delivery
status: Done
complexity: M
criticality: Blocker
context: M
---

# Проверить и восстановить отправку голосовых от врача

## Description

Сбой у врача пока не воспроизведён. Тесты отдельно проверяют PDF в ответе сотрудника и выбор sendVoice для файла. Общий путь голосового без подписи не проверен.

## Requirements

- F1 · High · messaging/staff_telegram.py:220–285. Сначала воспроизвести ответ назначенного врача на доставленное сообщение клиента через Telegram с voice без file_name и caption. Зафиксировать этап отказа от приёма события до ответа транспорта. Отдельно проверить загрузку готового .ogg в Inbox.
- F2 · High · owners/telegram.py:186–213, messaging/content.py:193–238, messaging/staff_telegram.py:258–261. Различать недоступность скачивания, превышение 20 МиБ и неподдерживаемое содержимое. При отказе дать врачу точную подсказку и не отправлять отдельно подпись.
- Исправить воспроизведённый дефект и добавить сквозной регрессионный тест с валидным Ogg/Opus. Сохранить проверку назначения при приёме и доставке, изоляцию клиник и запрет повтора при неизвестном исходе.

## Acceptance Criteria

- Один update создаёт один ответ с автором, ссылкой на сообщение клиента и статусом. Клиент получает sendVoice с исходными байтами и reply_parameters в своём чате. Повтор update не дублирует отправку.
- При таймауте getFile врач видит предложение повторить загрузку. При неверном формате или превышении лимита видит соответствующую причину. Другой врач не может отправить ответ.

## Dependencies

- PostgreSQL с миграциями проекта и тестовый транспорт Telegram.

## Context to Load

- `apps/api/src/vetdietderm_api/messaging/staff_telegram.py` (edit)
- `apps/api/src/vetdietderm_api/messaging/content.py` (edit)
- `apps/api/src/vetdietderm_api/owners/telegram.py` (edit)
- `apps/api/src/vetdietderm_api/messaging/delivery.py`
- `apps/api/src/vetdietderm_api/messaging/intake.py`
- `apps/api/tests/integration/postgres/test_staff_navigation.py` (edit)
- `apps/api/tests/integration/postgres/test_outbound_delivery.py`
- `apps/clinic-web/src/features/inbox/components/composer.tsx`

## Verification

На тестовой БД провести через обработчик и очередь входящее голосовое клиента и ответ врача без подписи, затем с подписью. Перехватить multipart на границе HTTP. Повторить с таймаутом, файлом сверх лимита, повтором события и сменой ответственного. Сверить записи Inbox. Если отказ не воспроизводится, указать недостающие обезличенные данные инцидента и не объявлять его устранённым.

## Результат

mega-implementer, попытка 0, без повторного запуска и переформатирования. Проверка ограничена тестовым транспортом. 56 тестов PostgreSQL прошли, ffprobe подтвердил Opus. Воспроизведена неверная ошибка при таймауте. Голосовое дошло до sendVoice. Для живого инцидента нужны время с часовым поясом, способ отправки, статус Inbox и обезличенная категория ошибки. Следующий шаг — ревью цикла.
