---
source: review of VetApp project and deployment @ d05ecfe91379d07c785cdac404aab87b9eb1c783
cycle_id: 2026-12-24-review-vetapp
status: Done
complexity: M
criticality: Medium
context: S
---

# Разрешить наблюдателю несохраняемый расчёт рациона

## Description

SPA обращается к POST /assessments. Проверка роли пропускает только подмаршруты с завершающим слешем в префиксе.

## Requirements

- **F13** · `apps/api/src/vetdietderm_api/auth.py:200`. Сопоставлять исключение для viewer с действующими методами и точными путями несохраняемых расчётов, включая `POST /assessments` и его версионированный эквивалент.
- Оставить сохранение планов, редактирование пациента и прочие операции записи закрытыми для viewer. Сохранить проверку активной клиники.

## Acceptance Criteria

- Запрос валидного расчёта от наблюдателя возвращает результат через маршруты SPA и v1. Некорректные входные данные проходят обычную валидацию.
- Сохранение плана от наблюдателя возвращает 403. Расчёт не создаёт план или клиническую запись.

## Dependencies

- None

## Context to Load

- `apps/api/src/vetdietderm_api/auth.py` (edit)
- `apps/api/src/vetdietderm_api/assessments/router.py`
- `apps/api/src/vetdietderm_api/assessments/service.py`
- `apps/api/tests/integration/test_nutrition_workflow.py` (edit)
- `apps/clinic-web/src/features/nutrition/api.ts`

## Verification

Из `apps/api` запустить `uv run pytest tests/integration/test_nutrition_workflow.py -ra`. Покрыть оба маршрута параметрами этого теста.

## Evidence

- attempt 0, профиль mega-implementer, без повтора: DONE, проверка passed на 8ecf256 (dirty).
- test_nutrition_workflow: 4 passed; test_multi_user_auth и test_oidc: 51 passed.
- Вне задачи: test_v1_api падает на контракте конструктора (F18).
