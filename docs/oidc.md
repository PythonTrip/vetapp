# Вход сотрудников через Syndex ID

## Развёртывание на VPS

API и bot-builder используют общую PostgreSQL и один файл настроек входа. На сервере нужны Docker Compose с поддержкой `!reset` и два файла:

- В `infra/.env` задайте `COMPOSE_FILE=docker-compose.yml:compose.vps.yml` и `FRONTEND_URL=https://vetapp.syndex-ai.ru`.
- В `/root/.config/vetapp/staff-login.env` (права `0600`) храните `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` и параметры ниже. Сохраните существующие привязки `BFF_LOCAL_CLINIC` и `BFF_LOCAL_MIGRATION`.

```dotenv
BFF_EMBEDDED_LOCAL=true
BFF_SCOPES=openid email organizations organization_members offline_access
```

**После изменения настроек входа** пересоздайте оба сервиса на текущих образах. Обычный `restart` сохраняет старое окружение. При изменении кода следуйте [инструкции релиза](../README.md#сборка-релиза-и-проверка-запущенных-образов).

```bash
cd /root/apps/vetapp/infra &&
python3 scripts/check_vps_auth.py &&
docker compose up -d --no-build --no-deps --force-recreate --wait api bot-builder &&
curl -fsS https://vetapp.syndex-ai.ru/api/auth-service/oidc/config
```

Проверьте `"enabled":true` и `"embedded":true`. После смены прав войдите заново. Скрипт проверяет итоговые настройки Compose до запуска. Не выводите полный `docker compose config`, в нём есть секреты.

### Если появилась «Ошибка сервиса пользователей»

| Симптом | Что проверить |
| --- | --- |
| Контейнеры healthy, но `enabled=false` и `/api/auth-service/oidc/start` отвечает 404 | При отсутствии обоих OIDC-параметров API переключается на старый вход. Убедитесь, что подключён `compose.vps.yml`. Повторите команды выше без одиночного `-f docker-compose.yml`. |
| `enabled=true`, но `embedded=false` | Проверьте `BFF_EMBEDDED_LOCAL` и адрес сайта. |
| Сессия завершается через 15 минут | Проверьте `offline_access` в запросе входа и согласие в Syndex ID. Новый grant требует повторного входа. |
| Syndex ID возвращает 421 на локальную проверку | Проверьте заголовок `Host` в healthcheck провайдера. Для рабочего адреса используйте `syndexid.syndex-ai.ru`. |

## Настройки Syndex ID

В Management откройте `vetapp-oidc`. Через MCP используйте `applications_get`.

- Клиент Local, confidential, credential с `oauth:token`. Метод password опубликован. В Overview & Credentials включён Embedded Login. Поля `embedded_login_enabled` и `embedded_login_available` равны true.
- Issuer — `https://syndexid.syndex-ai.ru`, origin — `https://vetapp.syndex-ai.ru`, callback — `https://vetapp.syndex-ai.ru/api/auth-service/oidc/callback`.
- В `scope_allowlist` включены все права из `BFF_SCOPES`. Для продления сессии нужны `offline_access_granted=true` и зарегистрированное согласие с датой `offline_consent_recorded_at`.

Пароль отправляется браузером прямо в Syndex ID. Альтернативный вход через сайт провайдера, восстановление и MFA остаются доступны у провайдера. BFF хранит токены на сервере, браузер получает HttpOnly cookie `vetapp_session`. При наличии refresh token BFF обновляет сессию при первом запросе после истечения access token. Срок локальной сессии ограничен 30 днями с момента входа. Выход завершает текущий grant, сохраняя SSO.

## Локальная проверка

Для отдельного тестового клиента задайте в `apps/api/.env` значения `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` и `FRONTEND_URL`. Допустимы соответствующие имена `BFF_ISSUER`, `BFF_CLIENT_ID`, `BFF_CLIENT_SECRET`. Укажите точный callback `{FRONTEND_URL}/api/auth-service/oidc/callback`. Для localhost и Shared отключите встроенную форму (`BFF_EMBEDDED_LOCAL=false`). Секрет храните только на сервере. Одно заполненное поле из пары ID и secret вызывает ошибку запуска.

Для клиники нужны подтверждённая почта и как минимум `openid email organizations`. При `openid` доступна только проверка личности. Подключайте `organization_members` и `offline_access` по разрешениям тестового клиента.

После [локального запуска](../README.md#локальный-запуск) проверьте вход, выбор клиники, защищённую страницу и выход. Тесты с локальным провайдером запускаются из корня командой `uv run --directory apps/api pytest tests/secure/test_oidc.py`. Исключите query string callback из логов и ограничьте доступ к таблицам OIDC и резервным копиям.

## Привязка одной клиники

Для переноса одной клиники `BFF_LOCAL_CLINIC` принимает JSON в одинарных
кавычках. Укажите `issuer`, `client_id`, `local_org` и `local_owner` из Local,
прежние UUID `clinic_id` и `staff_id` из VetApp и подтверждённый `email`.
Флаг `super_admin` по умолчанию выключен. При его включении VetApp проверяет
локальный субъект, адрес, выбранную организацию и действующую роль владельца.
Для отзыва прав уберите флаг и пересоздайте оба сервиса.

## Список сотрудников и перенос Shared → Local

В настройках OAuth-клиента разрешите `organization_members` вместе с
`organizations`. Добавьте `organization_members` к действующему значению
`BFF_SCOPES` на API и bot-builder. Сотрудники входят заново после смены scopes.
VetApp читает все страницы `GET /oauth/organizations/{org_id}/members`.
Syndex ID проверяет действующее право `org.members.read` на выбранную клинику.
VetApp исключает наблюдателей из назначения диалогов. При отказе провайдера
получение списка завершается ошибкой. Если новый scope ещё не настроен,
назначение по-прежнему доступно только самому себе.

Для переноса нескольких сотрудников или клиник возьмите **подтверждённый**
манифест из Management API `GET /management/applications/{application_id}/local-migration`.
Сверьте его с прежними ID в VetApp на копии базы. Добавьте в JSON поля
`issuer` и `client_id` приложения и задайте его в `BFF_LOCAL_MIGRATION`
в одинарных кавычках. Остальные поля манифеста — `users`, `organizations`,
`membership_count` и `shared_only_system_roles`. Ключи в обеих картах содержат
прежние UUID Shared, значения — новые UUID Local. В запросах к Syndex ID BFF
использует Local ID. Профиль, список сотрудников и клинические запросы в
VetApp используют прежние ID. Строки клиник и сотрудников в базе сохраняют
существующие ключи. Изменение карты требует нового входа.

Манифест не выдаёт системных прав. Существующий явный `BFF_LOCAL_CLINIC`
можно сохранить для проверенного владельца с `super_admin`. Если манифест
содержит те же пары, они должны совпадать. После настройки проверьте
переключение клиник, доступ к прежним записям и назначение диалога коллеге.

В публичном HTTPS-блоке Syndex ID подключите `infra/nginx/syndexid-public.conf`
вместо редиректа. Административные маршруты должны оставаться закрытыми.
В HTTPS-блоке VetApp подключите `infra/nginx/vetapp-callback.conf`.
Проверьте конфигурацию через `nginx -t` до перезагрузки.

## Ограничения при переходе

Управление приглашениями, создание клиники и изменение профиля через OIDC
в VetApp пока недоступны. Первичная публикация анкет из старых данных
требует действующего доступа к списку сотрудников. До переключения
проверьте публикацию анкет, объединение старых кодов клиники, незавершённые
приглашения и перенос личных данных в прежнем режиме. Выбор организации через
OIDC сам по себе не переносит личные записи.
