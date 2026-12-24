---
source: review of VetApp project and deployment @ d05ecfe91379d07c785cdac404aab87b9eb1c783
cycle_id: 2026-12-24-review-vetapp
status: Done
complexity: S
criticality: Medium
context: M
---

# Сохранить черновик переписки в пределах сессии сотрудника

## Description

Черновик живёт в модульном кэше после смены сотрудника, а переход из галереи заменяет его целиком.

## Requirements

- **F7** · `apps/clinic-web/src/features/inbox/inbox-context.tsx:42` и `apps/clinic-web/src/features/authentication/auth-provider.tsx:45`. Привязать временные черновики и ключи ожидающей отправки к сотруднику и клинике. Очищать прежнее состояние при выходе и смене личности или клиники.
- Игнорировать позднее завершение отправки старой сессии при записи в кэш новой сессии.
- **F10** · `apps/clinic-web/src/app/_components/dermatology-gallery.tsx:155`. Добавлять файл к совместимому черновику, сохраняя текст, заметку, цитату и ожидающие ответы. Показывать выбор перед заменой конфликтующего вложения.

## Acceptance Criteria

- Черновик сотрудника А недоступен после смены профиля на Б в открытой вкладке. Возврат к контакту в рамках той же сессии сохраняет текущий черновик.
- Запоздалое завершение предыдущей отправки не возвращает прежнее состояние.
- Переход из галереи сохраняет черновик. Отмена замены оставляет прежнее вложение и текст.

## Dependencies

- None

## Context to Load

- `apps/clinic-web/src/features/inbox/inbox-context.tsx` (edit)
- `apps/clinic-web/src/features/inbox/components/composer.tsx` (edit)
- `apps/clinic-web/src/features/authentication/auth-provider.tsx` (edit)
- `apps/clinic-web/src/app/_components/dermatology-gallery.tsx` (edit)
- `apps/clinic-web/src/features/authentication/auth-provider.test.tsx` (edit)
- `apps/clinic-web/src/app/_components/dermatology-gallery.test.tsx` (edit)

## Verification

Запустить `pnpm --filter vetdietderm-web test`. Проверить повторное открытие чата и смену профиля на фокусе с синтетическими учётными записями.

## Evidence

- attempt 0, профиль mega-implementer, без повтора: DONE_WITH_CONCERNS, проверка limited на 8ecf256 (dirty).
- Web: 185 passed; typecheck и lint: passed. Повторное открытие чата и смена профиля на фокусе проверены компонентными тестами с синтетическими пользователями.
- Пропуск: проверка в живом браузере, нужен запущенный стек со входом.
- Замечания для ревью: visit-summary-dialog по-прежнему теряет заметку и цитату; src/test/setup.ts исключён .gitignore, поэтому web-тесты не запускаются в чистом checkout.
