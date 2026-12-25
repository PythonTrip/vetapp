---
source: review of VetApp project and deployment @ d05ecfe91379d07c785cdac404aab87b9eb1c783
cycle_id: 2026-12-24-review-vetapp
status: Done
complexity: M
criticality: Medium
context: M
---

# Связать образы деплоя с исходниками и результатами CI

## Description

Теги работающих образов, checkout VPS и локальный main различаются. Контейнеры без метки ревизии не дают проверить происхождение сборки. GitHub Actions запускает Release CI после публикации.

## Requirements

- **F15** · `infra/docker/api.Dockerfile`, `infra/docker/clinic-web.Dockerfile` и `infra/compose.vps.yml`. Собирать API, Bot Builder и frontend из одной зафиксированной ревизии. Записывать `org.opencontainers.image.revision` и хранить идентификаторы образов вместе с проверенной ревизией и конфигурацией запуска.
- Добавить проверку, которая сравнивает объявленную ревизию и идентификаторы работающих образов с результатом сборки. Вывод ограничить метаданными, достаточными для диагностики расхождения.
- **F17** · `.github/workflows/ci.yml:3`. Сделать проверки доступными до публикации через pull request и сохранить существующий запуск по релизу. Проверять точный коммит и сохранить требования к исполнению всех настроенных тестов.
- Проверить всё на изолированном стеке с тестовой конфигурацией. Действия на VPS в эту задачу не входят.

## Acceptance Criteria

- Для одного коммита проверяемые идентификаторы и метка ревизии совпадают с запущенными образами. Подмена одного образа приводит к явному расхождению.
- Изменение открытого PR инициирует проверки до публикации. Публикация по-прежнему запускает Release CI. Ошибка или пропуск обязательных тестов делает проверку красной.
- Диагностика не выводит секреты и значения конфигурации входа.

## Dependencies

- `docs/issues/review-vetapp/fix-owner-chat-migration.md` восстанавливает историческую миграцию в API-проверках.
- `docs/issues/review-vetapp/fix-api-compatibility-checks.md` восстанавливает проверки контракта и интеграций перед подключением обязательных запусков.
- GitHub Actions и локальный Docker Engine для проверки сборки и Compose.

## Context to Load

- `.github/workflows/ci.yml` (edit)
- `infra/docker/api.Dockerfile` (edit)
- `infra/docker/clinic-web.Dockerfile` (edit)
- `infra/docker-compose.yml` (edit)
- `infra/compose.vps.yml`
- `README.md`
- `docs/oidc.md`
- `apps/api/tests/e2e/test_compose_readiness.py` (edit)

## Verification

Проверить `docker compose --env-file infra/.env.example -f infra/docker-compose.yml config --quiet`. Запустить изолированный Compose E2E и сверить метку и идентификаторы запущенных образов.

## Evidence

- attempt 0, профиль mega-implementer, без повтора: DONE_WITH_CONCERNS, проверка limited на 79e2c4a (dirty).
- compose config --quiet: passed; Compose E2E с подменой образа и пустой ревизией: 1 passed (78 с); api:check, check, web-тесты: passed.
- Пропуски: GitHub Actions локально не запускается, actionlint не установлен, compose.vps.yml требует файлов сервера.
- src/test/setup.ts добавлен в git: без него web-тесты не запускаются в чистом checkout.
- Деплой должен перейти на сборку скриптом и up -d --no-build.
