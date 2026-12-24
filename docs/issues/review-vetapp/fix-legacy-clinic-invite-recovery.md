---
source: review of VetApp project and deployment @ d05ecfe91379d07c785cdac404aab87b9eb1c783
cycle_id: 2026-12-24-review-vetapp
status: Done
complexity: M
criticality: High
context: S
---

# Восстановление доступа при сбое принятия приглашения

## Description

В прежнем режиме module-auth потеря запроса после сохранения accepting может бессрочно блокировать профиль и рабочую область исходной клиники.

## Requirements

- **F5** · `apps/api/src/vetdietderm_api/clinic_transfer.py:132`. Разрешать чтение подтверждённой исходной клиники, пока перенос в фазе `accepting` ещё не подтверждён и провайдер продолжает подтверждать исходное членство. Возвращать состояние переноса отдельно в ответе на его повтор.
- Сбрасывать состояние подтверждённо неотправленного запроса и принимать повторную явную отправку. При неопределённом результате сверять членство с провайдером и не отправлять автоматически повторный запрос принятия.
- Сохранять ограничения на пустую клинику, право владельца, подтверждение членства и идемпотентное восстановление после потерянного ответа. Хранить отпечаток приглашения, не сохранять его исходное значение.

## Acceptance Criteria

- При сбое до отправки профиль остаётся доступным при подтверждённом исходном членстве, а явный повтор завершает перенос после восстановления.
- Если провайдер принял приглашение до потери ответа, повторная сверка завершает перенос без второго принятия.
- Доступ к новой клинике появляется только после подтверждения членства. Путь OIDC сохраняет текущее поведение.

## Dependencies

- Прежний module-auth. Для проверки использовать in-process заглушку boundary провайдера.

## Context to Load

- `apps/api/src/vetdietderm_api/clinic_transfer.py` (edit)
- `apps/api/src/vetdietderm_api/auth.py`
- `apps/api/src/vetdietderm_api/auth_client.py`
- `apps/api/tests/secure/test_multi_user_auth.py` (edit)
- `apps/api/tests/unit/test_clinic_invite_session.py`

## Verification

Из `apps/api` запустить `uv run pytest tests/secure/test_multi_user_auth.py tests/unit/test_clinic_invite_session.py -ra`.

## Evidence

- attempt 0, профиль mega-implementer, без повтора: DONE_WITH_CONCERNS, проверка passed на 8ecf256 (dirty): 49 passed.
- Ограничение: новые пути проверены на SQLite, advisory lock PostgreSQL для них не проверен.
- Замечание для ревью: если исход неизвестен и провайдер не применил запрос, исходная клиника остаётся доступной только для чтения без способа отмены.
