---
source: review of VetApp project and deployment @ d05ecfe91379d07c785cdac404aab87b9eb1c783
cycle_id: 2026-12-24-review-vetapp
status: Done
complexity: L
criticality: Blocker
context: M
---

# Восстановить целостность списков пациента и приёма

## Description

Входная схема принимает явный null, а репозиторий сохраняет JSON null перед сериализацией. Чтение клинической записи затем не проходит валидацию.

## Requirements

- **F2** · `apps/api/src/vetdietderm_api/patients/schemas.py:131` и `apps/api/src/vetdietderm_api/encounters/schemas.py:111`. Для `allergies`, `chronic_conditions`, `diagnoses` и `prescriptions` различать отсутствие поля и явное значение. Отклонять явный `null` до записи. Принимать `[]` как очистку.
- Миграцией заменить только существующие JSON null в четырёх полях на пустые массивы. Сохранить все валидные значения.
- Обновить генерируемый OpenAPI и типы, сохранив возможность частичного обновления.

## Acceptance Criteria

- Пропуск поля сохраняет старый список. Пустой массив очищает его. Явный null возвращает 422, а последующий GET читает прежнюю запись.
- Синтетические строки с JSON null читаются в карточках и списках после миграции. Повторный запуск до head безопасен.

## Dependencies

- Изолированная PostgreSQL и Alembic.

## Context to Load

- `apps/api/src/vetdietderm_api/patients/schemas.py` (edit)
- `apps/api/src/vetdietderm_api/encounters/schemas.py` (edit)
- `apps/api/src/vetdietderm_api/patients/repository.py`
- `apps/api/src/vetdietderm_api/encounters/repository.py`
- `apps/api/alembic/versions/` (edit)
- `apps/api/tests/integration/test_clinical_workflow.py` (edit)
- `apps/api/tests/integration/postgres/test_alembic.py` (edit)
- `packages/api-contract/openapi.json` (edit)
- `packages/api-contract/src/generated.ts` (edit)

## Verification

Запустить проверки миграции и клинического API на PostgreSQL. Проверить `pnpm api:check`.

## Evidence

- attempt 0, профиль mega-implementer, без повтора: DONE_WITH_CONCERNS, проверка passed на 8ecf256 (dirty).
- test_clinical_workflow и test_alembic: 9 passed; смежные API-тесты: 26 passed; api:check и typecheck web: passed.
- Замечания для ревью: при создании null по-прежнему превращается в []; значение другого типа (например, число) при обновлении молча очищает список — поведение было и раньше.
