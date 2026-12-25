# Vet Space

Клиническое рабочее пространство ветеринарного врача с фокусом на дерматологию, диетологию и длительное сопровождение пациентов.

[Концепция и три направления развития](docs/PROJECT.md#product-cycle-roadmap)

Продукт не заменяет клиническое решение врача. Оценка рациона показывает источник и версию методики и оставляет решение специалисту.

## Что уже работает

Главная страница «Сегодня» показывает расписание на день, обращения без ответа, незавершённые приёмы и контроль. Остальные разделы доступны из навигации.

- клиент и пациент как отдельные сущности;
- приём со структурированным анамнезом и осмотром, диагнозами и VAS;
- шаблоны приёма и клинический справочник полей;
- расписание записей;
- галерея (файлы на диске, метаданные в PostgreSQL);
- Telegram Inbox, обращения, ответственные, файлы, связь с пациентом и приёмом;
- предпросмотр PDF по итогам приёма и подготовка сообщения владельцу;
- каталог кормов, рацион и оценка по FEDIAF 2025;
- аккаунт и необязательная организация через внешний module-auth.

Owner Cabinet и Telegram Mini App выведены из эксплуатации. Исходники сохранены в ветке
`archive/owner-cabinet`. Сотрудникам доступны исторические регистрации и заявки на визит.
Бот клиники и переписка в Telegram работают независимо от кабинета. Развитие универсального
Bot Builder заморожено. В «Настройки → Telegram-бот клиники» можно подключить плагин «Запись на приём», настроить название в меню и вопросы, пройти тестовый диалог и опубликовать настройки.
Подтверждённая анкета появится в «Сообщениях». Из этого же раздела открывается полный Bot Builder. В меню сообщения выберите
«Записать на приём», проверьте пациента, текст и время, затем сохраните запись.
Из записи можно вернуться к каждому выбранному сообщению, а из сообщения открыть запись.
В приёме отдельно сохраняются рекомендации для владельца и задача контроля.
Контроль на сегодня и просроченные задачи видны на главной, будущие задачи — в карточке пациента.

Пока нет: knowledge/AI, проверки препаратов, калькуляторов дозы и инфузии, подписанных приёмов, S3.

## Стек

- Next.js и TypeScript в `apps/clinic-web/` — только интерфейс. Браузер ходит в `/api`, Route Handler проксирует запросы в FastAPI.
- FastAPI и Pydantic в `apps/api/`. Клинические расчёты живут на сервере.
- PostgreSQL, схема через Alembic. Prisma в рантайме нет.
- Нормы FEDIAF 2025 — пакет `vetdietderm_api.standards.fediaf.v2025`, не таблицы SQL.
- Аккаунты — внешний module-auth. Браузер хранит только HttpOnly cookie.

## Локальный запуск

### Docker Compose с существующим PostgreSQL

Compose поднимает FastAPI (`vetapp-api`), Telegram Bot Builder (`bot-builder`) и Clinic UI (`vetapp-frontend`). API и Bot Builder используют существующий PostgreSQL. Сеть Docker `shared-backend` — внешняя (создаётся один раз).

#### Команды запуска

```bash
# 1) Сеть (если ещё нет)
docker network create shared-backend

# 2) Env для Compose
cp infra/.env.example infra/.env
# Заполните DATABASE_ADDRESS, DATABASE_PORT, DATABASE_NAME,
# DATABASE_USER, DATABASE_PASSWORD и MODULE_AUTH_URL в infra/.env.

# 3) Сборка и запуск API, Bot Builder и Clinic UI
docker compose --project-name vetapp --env-file infra/.env -f infra/docker-compose.yml up -d --build

# То же через pnpm-обёртку (нужны Node/pnpm в корне репозитория):
# pnpm compose up -d --build
```

Полезные команды:

```bash
docker compose --project-name vetapp --env-file infra/.env -f infra/docker-compose.yml ps
docker compose --project-name vetapp --env-file infra/.env -f infra/docker-compose.yml logs -f
docker compose --project-name vetapp --env-file infra/.env -f infra/docker-compose.yml down
# pnpm compose ps | logs -f | down
```

Том вложений сохраняется при `down`. После смены `NEXT_PUBLIC_API_URL` / `API_INTERNAL_URL` пересоберите с `--build`.

Для PostgreSQL на этом VPS задайте `DATABASE_ADDRESS=host.docker.internal` и опубликованный порт базы (в примере `15432`). Для удалённой базы укажите её DNS-имя/IP и порт (обычно `5432`). `127.0.0.1` внутри контейнера указывает на сам контейнер. PostgreSQL должен разрешать соединения из сети Docker. Если Postgres уже в `shared-backend` (например `pgsql`), укажите его hostname как `DATABASE_ADDRESS`.

`DATABASE_SSLMODE` по умолчанию — `prefer`; для сервера, требующего TLS, задайте `require` или подходящий режим проверки сертификата. Пароль можно записать в одинарных кавычках, чтобы Compose не подставлял переменные вместо символов `$`. Спецсимволы в пароле кодировать как URL не нужно.

Перед запуском API автоматически выполняется `alembic upgrade head` для указанной базы. Frontend запускается после успешной проверки API и подключения к БД. Вложения сохраняются в постоянном томе `attachments`; существующие локальные файлы из `apps/api/data/attachments` в него автоматически не переносятся.

Перед обновлением базы с сохранёнными токенами ботов задайте `CLINIC_BOT_ENCRYPTION_KEY` (ключ Fernet). Миграция зашифрует существующие токены. Для подключения и проверки ботов также задайте `TELEGRAM_PUBLIC_BASE_URL` с публичным HTTPS-адресом установки.

На VPS с несколькими приложениями схема такая:

| Кто | Куда |
| --- | --- |
| nginx `vetapp.syndex-ai.ru` | `127.0.0.1:3003` (vetapp-frontend) и `127.0.0.1:8001` для `/telegram/webhooks/` |
| браузер | `https://…/api/*` → Next Route Handler → Docker DNS `vetapp-api` |
| vetapp-frontend | Docker DNS `http://vetapp-api:8000` (сеть `shared-backend`) |
| vetapp-api | Postgres по `DATABASE_ADDRESS` (у вас `pgsql` в `shared-backend`) |
| отладка API с хоста | `127.0.0.1:8001` (в интернет не публиковать) |

Порты на этом хосте (loopback): frontend `3003`, API `8001`; заняты другими стеками `3000`/`3001`/`3002`/`8000`. Имена в общей сети уникальны: `vetapp-api`, `vetapp-frontend` — не используйте короткое `api`, чтобы не пересечься с другими compose-проектами. Уберите nginx-маршрут на бывший owner host `127.0.0.1:3004`, если он ещё есть.

Единственный `location` nginx с прямым доступом к FastAPI — `/telegram/webhooks/`. Запросы браузера к `/api` по-прежнему проходят через Next.js.

Пример настройки nginx для интерфейса и вебхука Telegram.

```nginx
server {
    server_name vetapp.syndex-ai.ru;

    location /telegram/webhooks/ {
        proxy_pass http://127.0.0.1:8001;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    }

    location / {
        proxy_pass http://127.0.0.1:3003;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    }
}
```

### Сборка релиза и проверка запущенных образов

Скрипт `infra/scripts/release_images.py` собирает API, Bot Builder и frontend из одного коммита, записывает его в метку образа `org.opencontainers.image.revision` и сохраняет идентификаторы образов и хеши конфигурации запуска в `infra/.tmp/release-record.json` (путь меняется через `--record`). После `--` передайте те же параметры Compose, что и для запуска. Нужен чистый checkout.

```bash
python3 infra/scripts/release_images.py build -- --project-name vetapp --env-file infra/.env -f infra/docker-compose.yml
docker compose --project-name vetapp --env-file infra/.env -f infra/docker-compose.yml up -d --no-build
python3 infra/scripts/release_images.py verify --revision "$(git rev-parse HEAD)" -- --project-name vetapp --env-file infra/.env -f infra/docker-compose.yml
```

`verify` завершается с ошибкой, если контейнер не запущен, образ, ревизия или конфигурация запуска отличаются от записи либо ревизия не указана. Выводятся только сервис, ревизия и идентификатор образа. Обычный `up --build` собирает образы без ревизии и не проходит проверку.

### Без Docker

Стек: Next.js UI в `apps/clinic-web/`, FastAPI в `apps/api/`, PostgreSQL на `127.0.0.1:15432`. Нужны Node.js 22+, pnpm 11.25.0 и Python 3.13+ (`uv`).

```bash
cp apps/api/.env.example apps/api/.env
cp apps/clinic-web/.env.example apps/clinic-web/.env.local
corepack enable
pnpm install --frozen-lockfile
# заполните DATABASE_* и MODULE_AUTH_URL
# для PostgreSQL на этом компьютере: DATABASE_ADDRESS=127.0.0.1

# API
uv sync --project apps/api
pnpm db:migrate
pnpm dev:api

# Telegram Bot Builder (отдельный терминал)
pnpm dev:bot-builder

# UI (отдельный терминал)
pnpm dev
```

`NEXT_PUBLIC_API_URL` (по умолчанию `/api`) и `API_INTERNAL_URL` (локально `http://127.0.0.1:8000`) читаются из `apps/clinic-web/.env.local` (или других стандартных env-файлов Next.js в этом приложении). UI: `http://127.0.0.1:3000`. API: через Route Handler `/api/*` → FastAPI.

API читает `apps/api/.env`; переменные процесса имеют приоритет. Compose использует отдельный `infra/.env`. Старый `DATABASE_URL` поддерживается и имеет приоритет над отдельными `DATABASE_*`; удалите его из env при переходе на новый формат. В Docker локальные env-файлы не копируются в образы, параметры передаёт Compose.

Функции, API и развертывание [Telegram Bot Builder](docs/architecture/telegram-bot-builder.md).

## Пользователи и организации (module-auth)

Приложение использует `/api` того же origin и серверный BFF в FastAPI.
`MODULE_AUTH_URL=http://127.0.0.1:8321` — адрес локального SSH-туннеля.
Для локальной разработки задайте `AUTH_COOKIE_SECURE=false`; для HTTPS — `true`.
В контейнере адрес auth должен быть доступен из контейнера: loopback хоста там недоступен.
`API_INTERNAL_URL` задаёт адрес Vet Space API для Next.js (локально `http://127.0.0.1:8000`).

Перед запуском выполните `uv run alembic upgrade head` из `apps/api`.
Миграция 0022 добавляет `tenant_id`, `created_by` и таблицу серверных сессий.
Старые клинические записи с NULL tenant недоступны новым организациям; автоматического переноса нет.
Общие стандартные шаблоны и каталог продуктов остаются доступны для чтения.
Редактирование общего каталога требует глобальной роли `super_admin`.
Пациенты, приёмы, расписание, вложения, коммуникации, рационы и пользовательские шаблоны
изолированы по организации. Личные шаблоны привязаны к user_id, а не имени врача.
Личное рабочее место использует tenant_id=NULL и created_by=user_id: другие пользователи
не видят эти записи. Старые NULL-записи без created_by по-прежнему недоступны.
В настройках можно выбрать личное рабочее место или общие данные текущей организации.
Выбор передаётся как X-Vetapp-Workspace (personal по умолчанию / organization); API
проверяет членство и роли только для организационного контекста. Личные данные не переносятся
при создании организации и остаются доступны при возвращении в личное рабочее место.
Наблюдатели не могут менять клинические записи; вычисления без сохранения доступны.

Вход и регистрация находятся на стартовом экране. Подтверждение почты — email + 6 цифр.
После входа сразу доступно личное рабочее место; организация необязательна и настраивается в настройках.
В настройках: профиль, название организации, участники, роли, приглашения и выход.
Приглашать можно зарегистрированные аккаунты с подтверждённой почтой.
В module-auth настройте ссылки писем на frontend:
`AUTH_ORG_INVITE_BASE_URL` → `/org-invite?token=` и ссылку восстановления → `/reset-password?token=`
(согласно правилам сборки URL вашей конфигурации сервиса).
При нескольких членствах Vet Space сам выбирает одну клинику: прежнюю, пока перенос не завершён, затем клинику назначения, иначе старейшую, где пользователь владелец (для `super_admin` — старейшее членство); если выбрать нельзя, доступ отклоняется. Ручного переключения нет.

Браузер получает только случайный HttpOnly/SameSite cookie; токены находятся в PostgreSQL.
Блокировка строки сессии сериализует обновление токенов между вкладками и процессами API.
Токены никогда не возвращаются браузеру. Защитите доступ и резервные копии БД как секреты.
При неопределённом исходе refresh (сетевой таймаут) требуется повторный вход, чтобы не повторять
одноразовый refresh-токен. Истёкшие строки `browser_sessions` можно периодически удалять по `expires`.
Проверка пользователя и текущей организации идёт через авторитетный `/me` на каждый запрос;
при недоступности module-auth клинический доступ закрывается с 503. Отсутствие организации не блокирует аккаунт.

## Структура и команды монорепозитория

- `apps/api/` — независимый uv-проект: исходники, Alembic, тесты, фикстуры, операторские скрипты и локальные данные.
- `apps/bot_builder/` — FastAPI-приложение Telegram Bot Builder и код сценариев бота. Пакет устанавливается как локальная зависимость `apps/api/`.
- `apps/clinic-web/` — Next.js приложение врача (staff). Owner Cabinet runtime удалён.
- `infra/` — Dockerfile, Compose и параметры deployment. Имя Compose-проекта `vetapp`, сервисы, DNS-алиасы и том `vetapp_attachments` сохранены.
- `packages/api-contract` — типы, генерируемые из FastAPI OpenAPI; `packages/api-client` — общий HTTP-клиент для web и будущего mobile. Генерация: `pnpm api:generate`, проверка актуальности: `pnpm api:check`. [Контракт и настройка платформ](docs/api-contract.md).
- `apps/mobile` пока не создано. Python не входит в pnpm workspace.

Из корня: `pnpm dev`, `pnpm dev:api`, `pnpm db:migrate`, `pnpm check`, `pnpm build`, `pnpm test`.
`pnpm test` запускает все web- и Python-тесты, включая PostgreSQL integration; нужна доступная тестовая БД с правом CREATE SCHEMA.
Только модульные Python-тесты: `uv run --directory apps/api pytest --ignore=tests/integration`.
Операторский сбор каталога: `uv sync --directory apps/api --group tools`, затем
`uv run --directory apps/api --group tools python scripts/fetch_products.py`.
Каталог сохраняется в `apps/api/data/products_normalized.json`.

У каждого приложения свои env-файлы, тесты и `.tmp/` (pytest/Vitest/TypeScript cache).
Локальные вложения находятся в `apps/api/data/attachments`; относительный явно заданный `ATTACHMENT_DIR` по-прежнему разрешается от корня репозитория.
Старый корневой `.env` при миграции перенесён в `infra/.env`; настройки API перенесены в `apps/api/.env` с сохранением приоритета существующих значений приложения.
Параметры web из старого корневого env перенесены в `apps/clinic-web/.env.local`, если такого файла ещё не было.
Для других checkout перенесите значения вручную; старый корневой env больше не загружается.
[CI](.github/workflows/ci.yml) запускается при открытии и обновлении pull request (на коммите head ветки, без merge с базовой) и при публикации GitHub Release, включая prerelease (на коммите опубликованного тега). Перед выкладкой дождитесь успешного завершения проверок этого релиза. Push без pull request и создание тега сами по себе CI не запускают.

Чтобы повторить проверки PostgreSQL локально, запустите `pnpm test:db up -d --wait`.
В окружении терминала задайте `DATABASE_URL` и `VAT_QA_POSTGRES_DSN` равными
`postgresql+psycopg://vetapp:test-only@127.0.0.1:15433/vetapp_test`.
Для проверки готовности сервисов в отдельном стеке Docker задайте также `VAT_QA_COMPOSE=1`.
Выполните `pnpm test`, затем остановите тестовую БД командой `pnpm test:db down`.
Тестовая БД живёт в tmpfs и не использует deployment-сеть или постоянные тома.
