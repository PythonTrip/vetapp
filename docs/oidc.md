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

На сервере Syndex ID добавьте client ID VetApp в `AUTH_EMBEDDED_LOCAL_CLIENTS`
через запятую, сохранив существующие ID. Пустой элемент или некорректный ID
отключает встроенный вход для всех приложений. Примените окружение на всех
экземплярах провайдера. В консоли отдельного переключателя нет. После этого в VetApp
установите `BFF_EMBEDDED_LOCAL=true`, `BFF_CLIENT_TYPE=confidential` и задайте
`FRONTEND_URL=https://vetapp.syndex-ai.ru`. Поддерживается только указанный
origin с issuer `https://syndexid.syndex-ai.ru`. Для Shared и localhost оставьте
`BFF_EMBEDDED_LOCAL=false`.

Проверьте, что discovery возвращает JSON без перенаправлений. В браузере
проверьте POST на `/api/auth-service/oidc/embedded` без пароля и отправку
формы прямо на `https://syndexid.syndex-ai.ru/oauth/embedded`. MFA и восстановление
обрабатывает провайдер. Для повторного входа обновите страницу после 10 минут.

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
2. Выдайте credential с `oauth:token`. Разрешите `openid email profile organizations offline_access`.
   Обязательны `openid email organizations` и подтверждённый email. Для ротации
   разрешите offline access с согласием. Без него сессия заканчивается вместе с access token.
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
   (module_auth, sdk/python, da8bb9ad29ae2084db22de38218d4d1774c2bb86).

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
`BFF_EMBEDDED_LOCAL` и при необходимости `BFF_LOCAL_CLINIC`.
Не печатайте итоговую конфигурацию с секретами в логах.

Для переноса одной клиники `BFF_LOCAL_CLINIC` принимает JSON в одинарных
кавычках. Укажите `issuer`, `client_id`, `local_org` и `local_owner` из Local,
прежние UUID `clinic_id` и `staff_id` из VetApp и подтверждённый `email`.
Флаг `super_admin` по умолчанию выключен. При его включении VetApp проверяет
локальный субъект, адрес, выбранную организацию и действующую роль владельца.
Для отзыва прав уберите флаг и пересоздайте оба сервиса.

В публичном HTTPS-блоке Syndex ID подключите `infra/nginx/syndexid-public.conf`
вместо редиректа. Административные маршруты должны оставаться закрытыми.
В HTTPS-блоке VetApp подключите `infra/nginx/vetapp-callback.conf`.
Проверьте конфигурацию через `nginx -t` до перезагрузки.

## Ограничения при переходе

Провайдер раскрывает членства текущего пользователя. Полного списка сотрудников,
управления приглашениями, создания клиники, изменения профиля и системной роли
super_admin в этом контракте нет. В OIDC пользователь с правом ответа может
назначить диалог себе или снять назначение. Для назначения коллегам нужен
источник полного состава клиники. Он также необходим для первичной
публикации анкет из старых данных. До переключения
проверьте публикацию анкет, объединение старых кодов клиники, незавершённые
приглашения и перенос личных данных в прежнем режиме. Выбор организации через
OIDC сам по себе не переносит личные записи.
