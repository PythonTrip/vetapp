---
source_prd: docs/prd/2026-12-10_bot-scenario-editor_prd.md
prd_id: 2026-12-10-bot-scenario-editor
cycle_id: 2026-12-10-bot-scenario-editor
cycle_slug: bot-scenario-editor
project_doc: docs/PROJECT.md
status: Not Started
complexity: S
criticality: High
---

# Проведённая проверка

## Implementation Status
Status: Not Started

## Description

Воспроизвести описанную в PRD проверку после доработок, сохранить её ограничения в результате приёмки и закрыть проверку с экранным диктором. Результаты прежнего прогона служат исходной точкой для повторной проверки.

## Requirements

- Повторить проверку маршрута в Edge с синтетическими ответами API при ширинах 320, 390, 768, 1024 и 1440 px. Пройти переход по карте и из реплики, перезапуск симулятора с сохранением истории, Undo/Redo, сохранение и тестовую публикацию. Проверить тёмную тему.
- Проверить голосовое объявление ошибки поля и управление с клавиатуры после переключения панелей. В протоколе разделить фактический результат проверки с экранным диктором, результаты синтетических диалогов и проверки живой доставки Telegram и публикации в реальной клинике, которые PRD указывает как неподтверждённые.
- Повторить TypeScript, линтер для затронутых файлов и существующие тесты настроек бота. Если проверяется полный набор frontend-тестов, указать, воспроизводится ли описанное в PRD нарушение границ импортов Inbox и Patients, и зафиксировать отдельно любые новые отказы редактора.

## Acceptance Criteria

- Для каждой из пяти ширин зафиксирован результат проверки в Edge. Синтетический прогон покрывает историю, переходы, отмену и повтор, сохранение и публикацию. Результат для тёмной темы указан явно.
- Проверка с экранным диктором фиксирует, читает ли он полевую ошибку после переноса фокуса и может ли пользователь исправить её с клавиатуры. Для каждого сбоя указаны шаги воспроизведения.
- В результате отмечены команды и фактические исходы проверок. Синтетическая публикация имеет отдельный результат. Для живой доставки и публикации в реальной клинике указан статус подтверждения.

## Dependencies

- `docs/issues/bot-scenario-editor/stage-one-acceptance-gaps.md` — итоговые сценарии ошибок, возврата, удаления и конфликтов.
- Edge, экранный диктор и синтетический шаблон Guided Clinic Bot Scenarios. Проверки живых интеграций допустимы только при наличии тестовой клиники и тестового Telegram-бота.

## Files Likely Touched

- `apps/clinic-web/src/app/settings/bot-builder/page.tsx` — поверхность проверки в оболочке.
- `apps/clinic-web/src/features/owner-cabinet/components/guided-intake-settings.tsx` и `apps/clinic-web/src/features/owner-cabinet/components/intake-preview.tsx` — сценарии редактора и симулятора.
- `apps/clinic-web/src/features/owner-cabinet/components/bot-commands-settings.test.tsx` — существующий набор тестов.
- `docs/demos/bot-editor.html` — справочный стенд.

## Implementation Steps

- [ ] Подготовить синтетический шаблон с двумя путями к передаче сотруднику и тестовыми исходами сохранения и публикации.
- [ ] Повторить матрицу Edge и зафиксировать результаты взаимодействия, панели и тёмную тему.
- [ ] Пройти полевую ошибку и её исправление с клавиатурой и экранным диктором.
- [ ] Выполнить проверки из раздела Verification и записать исходы вместе с ограничениями проверки Telegram и реальной публикации.

## Verification

- Открыть `/settings/bot-builder` в Edge на пяти указанных ширинах. Пройти ветку «После приёма» и оба перехода к передаче сотруднику, проверить переключение области с сохранением ввода и видимость фокуса.
- Прогнать `pnpm --filter vetdietderm-web typecheck`, `pnpm --filter vetdietderm-web exec eslint src/app/settings/bot-builder/page.tsx src/app/_components/app-shell.tsx src/app/_components/settings.tsx src/features/owner-cabinet/components/guided-intake-settings.tsx src/features/owner-cabinet/components/intake-navigation.tsx src/features/owner-cabinet/components/intake-preview.tsx` и `pnpm --filter vetdietderm-web test src/features/owner-cabinet/components/bot-commands-settings.test.tsx`.
- Если выполняется `pnpm --filter vetdietderm-web test`, зафиксировать статус известного нарушения и результаты остальных тестов.
