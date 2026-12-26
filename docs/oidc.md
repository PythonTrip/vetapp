# Вход сотрудников через Syndex ID

Режим включается при наличии обеих переменных `OIDC_CLIENT_ID` и `OIDC_CLIENT_SECRET`
у FastAPI. Если обе пусты, работает прежний вход через `MODULE_AUTH_URL`.
Одна заполненная переменная считается ошибкой конфигурации. Для всех экземпляров API
задайте одинаковые настройки и общую PostgreSQL.

## Пароль в VetApp

Вместо `OIDC_ISSUER`, `OIDC_CLIENT_ID` и `OIDC_CLIENT_SECRET` можно использовать
`BFF_ISSUER`, `BFF_CLIENT_ID` и `BFF_CLIENT_SECRET`. Выберите один набор имён.
В Compose задавайте их в окружении API через `infra/.env`. Для локального запуска
FastAPI использует `apps/api/.env`. Секрет храните только на сервере.

В Syndex ID откройте Applications → VetApp → Authentication, выберите Local
и опубликуйте политику с методом password. В Edit settings на шаге 2 укажите
callback и origin `https://vetapp.syndex-ai.ru`, на шаге 3 разрешите нужные scopes.
Шаблон Copy .env на вкладке Overview может содержать только openid.

В Syndex ID Management для `vetapp-oidc` включите Embedded Login на вкладке
Overview & Credentials. Через MCP проверьте приложение командой `applications_get`.
Поля `embedded_login_enabled` и `embedded_login_available` должны быть true.
После этого в VetApp
установите `BFF_EMBEDDED_LOCAL=true`, `BFF_CLIENT_TYPE=confidential` и задайте
`FRONTEND_URL=https://vetapp.syndex-ai.ru`. Поддерживается только указанный
origin с issuer `https://syndexid.syndex-ai.ru`. Для Shared и localhost оставьте
`BFF_EMBEDDED_LOCAL=false`.

Проверьте, что discovery возвращает JSON без перенаправлений. В браузере
проверьте POST на `/api/auth-service/oidc/embedded` без пароля и отправку
формы прямо на `https://syndexid.syndex-ai.ru/oauth/embedded`. MFA и восстановление
обрабатывает провайдер. VetApp начинает новую попытку при каждом нажатии
«Войти». Попытка действует 10 минут. Для входа из встроенного браузера, который
ограничивает навигацию или cookies, откройте VetApp в системном браузере.

При `BFF_SCOPES=openid` подтверждается только личность. Клинические данные
закрыты, доступен выход. Для работы с клиникой сначала разрешите клиенту
`email` и `organizations`, затем задайте `BFF_SCOPES=openid email organizations`
и войдите заново. Права для профиля и продления сессии добавляйте после согласования.

## Подключение

1. Зарегистрируйте confidential client с точным callback
   `{FRONTEND_URL}/api/auth-service/oidc/callback`. Для стандартного локального
   адреса это `http://127.0.0.1:3000/api/auth-service/oidc/callback`, для
   основного сайта — `https://vetapp.syndex-ai.ru/api/auth-service/oidc/callback`.
   Используйте адрес из регистрации и для открытия сайта в браузере.
   HTTP на loopback подходит только при поддержке такой регистрации провайдером.
2. Используйте credential с `oauth:token`. Настройка по умолчанию для VetApp —
   `BFF_SCOPES=openid email organizations organization_members offline_access`. Если значение задано
   явно, синхронизируйте его на API и bot-builder. Нужен подтверждённый email.
   Если запрошено право на список сотрудников, провайдер должен его выдать при входе
   и обновлении токена. Для клиента без этого права используйте `openid email organizations`.
   Для ротации в Syndex ID нужны разрешение `offline_access` и зарегистрированное
   согласие. Проверьте через MCP `applications_get` список `scope_allowlist`,
   флаг `offline_access_granted` и дату `offline_consent_recorded_at`.
   На VPS обновите явное значение в `staff-login.env` и пересоздайте API и bot-builder.
   Проверьте наличие `offline_access` в параметре `scope` при переходе с
   `/api/auth-service/oidc/start`. Для получения refresh token войдите заново.
   Без него сессия завершается при истечении access token (для VetApp через 15 минут).
   С ним BFF обновляет токены при следующем запросе после истечения access token.
   Локальная сессия ограничена 30 днями с момента входа и может завершиться раньше.
3. Задайте переменные в `apps/api/.env` или окружении API в Compose.
   `OIDC_ISSUER` должен совпадать с issuer из discovery, по умолчанию
   `https://syndexid.syndex-ai.ru`. Туннель на localhost:8000 позволяет проверить
   discovery и JWKS. Для работы SDK серверу нужен доступ к самому issuer.
   Если туннель занимает порт API, запустите FastAPI на другом порту и задайте
   `API_INTERNAL_URL` для Next.js соответственно. Не передавайте секрет в Next.js.
4. Из `apps/api` выполните `uv sync --locked`, затем `uv run alembic upgrade head`.
   Перезапустите API и веб-приложение. Исключите query string callback из логов
   прокси и сервера. Доступ к таблицам OIDC и резервным копиям ограничьте как к секретам.
   Приватный Python SDK 0.1.0 подключён из `apps/api/vendor/syndex-id`
   (module_auth, packages/python, d47af3a290e6cd595324b1b97825b50b00fc45fd).

## Проверка в изолированном окружении

- С прежней cookie откройте сайт. Ожидается кнопка входа через Syndex ID.
  Регистрация и подтверждение почты проходят у провайдера. Затем снова начните вход на сайте.
- После callback проверьте перенаправление на главную и HttpOnly cookie
  `vetapp_session`. В ответе `/api/auth-service/me` должны быть только данные профиля и членства.
- Без членства клинический доступ закрыт. При единственном активном членстве
  провайдер выбирает его автоматически. Для нескольких клиник проверьте выбор
  при входе и переключение в настройках. Проверьте ограничения наблюдателя.
- Дождитесь истечения access token и откройте две страницы одновременно.
  При разрешённом offline access обе должны открыться. Выход из Vet Space
  завершает текущий grant, оставляя SSO. При недоступности провайдера удаляется
  локальная сессия, отзыв grant у провайдера не гарантирован.
- Автоматическая проверка с тестовыми RSA-ключами запускается из `apps/api`
  командой `uv run pytest tests/secure/test_oidc.py`.

## Развёртывание на VPS

В `infra/.env` на сервере задайте `COMPOSE_FILE=docker-compose.yml:compose.vps.yml`.
Запускайте Compose из `infra` без явного `-f`. Для переопределений нужен Compose
с поддержкой `!reset`. Проверьте командой `docker compose config --quiet`.
Оба сервиса, API и bot-builder, проверяют одну сессию и используют один
закрытый файл `/root/.config/vetapp/staff-login.env` с правами 0600.
В нём задаются `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`, `BFF_SCOPES`,
`BFF_EMBEDDED_LOCAL` и при необходимости `BFF_LOCAL_MIGRATION` и `BFF_LOCAL_CLINIC`.
Не печатайте итоговую конфигурацию с секретами в логах.

Образы собирайте и проверяйте [скриптом релиза](../README.md#сборка-релиза-и-проверка-запущенных-образов).
Из `infra` параметры `--env-file` и `-f` не нужны:
`python3 scripts/release_images.py build`, затем `docker compose up -d --no-build`
и `python3 scripts/release_images.py verify`.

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
