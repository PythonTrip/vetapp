# Vet Space

Клиническое рабочее пространство ветеринарного врача с фокусом на дерматологию, диетологию и длительное сопровождение пациентов.

Продукт не заменяет клиническое решение врача. Оценка рациона показывает источник и версию методики и оставляет решение специалисту.

| Что нужно | Где описано |
| --- | --- |
| Возможности продукта и ограничения | [docs/PROJECT.md](docs/PROJECT.md#current-functionality) |
| План и история циклов | [docs/ROADMAP.md](docs/ROADMAP.md) |
| Архитектура, данные и доступ | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) |
| Контракт API и клиент для приложений | [docs/api-contract.md](docs/api-contract.md) |
| Бот клиники в Telegram | [docs/architecture/telegram-bot-builder.md](docs/architecture/telegram-bot-builder.md) |
| Вход через Syndex ID и настройка VPS | [docs/oidc.md](docs/oidc.md) |

## Структура репозитория

- `apps/clinic-web/` — интерфейс врача на Next.js. Браузер ходит в `/api`, Route Handler проксирует запросы в FastAPI.
- `apps/api/` — FastAPI, Alembic, тесты и операторские скрипты. Отдельный uv-проект, клинические расчёты живут здесь.
- `apps/bot_builder/` — сервис Telegram-бота. Устанавливается как локальная зависимость `apps/api/`.
- `packages/` — типы API, HTTP-клиент, UI-примитивы и прокси для web.
- `infra/` — Dockerfile, Compose, фрагменты nginx и скрипт релиза.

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

> **На рабочем VPS эти команды не подходят.** Явный `-f infra/docker-compose.yml` отключает `COMPOSE_FILE` из `infra/.env`, поэтому `compose.vps.yml` не применяется и вход через Syndex ID перестаёт работать. Обёртка `pnpm compose` тоже не для VPS. Запускайте Compose из `infra` без `-f`:
>
> ```bash
> cd ~/apps/vetapp/infra
> docker compose up -d --build
> ```
>
> Настройка сервера описана в [docs/oidc.md](docs/oidc.md#развёртывание-на-vps).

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

Перед запуском API автоматически выполняется `alembic upgrade head` для указанной базы. Bot Builder и frontend запускаются после успешной проверки API и подключения к БД. Вложения сохраняются в постоянном томе `attachments`. Локальные файлы из `apps/api/data/attachments` в него не переносятся.

Перед обновлением базы с сохранёнными токенами ботов задайте `CLINIC_BOT_ENCRYPTION_KEY` (ключ Fernet). Миграция зашифрует существующие токены. Для подключения и проверки ботов также задайте `TELEGRAM_PUBLIC_BASE_URL` с публичным HTTPS-адресом установки.

### Сеть и nginx на VPS

На VPS с несколькими приложениями схема такая:

| Кто | Куда |
| --- | --- |
| nginx `vetapp.syndex-ai.ru` | `127.0.0.1:3003` (vetapp-frontend) и `127.0.0.1:8001` для `/telegram/webhooks/` |
| браузер | `https://…/api/*` → Next Route Handler → Docker DNS `vetapp-api` |
| vetapp-frontend | Docker DNS `http://vetapp-api:8000` (сеть `shared-backend`) |
| vetapp-api | Postgres по `DATABASE_ADDRESS` (у вас `pgsql` в `shared-backend`) |
| отладка API с хоста | `127.0.0.1:8001` (в интернет не публиковать) |

Порты на этом хосте (loopback): frontend `3003`, API `8001`; заняты другими стеками `3000`/`3001`/`3002`/`8000`. Имена в общей сети уникальны: `vetapp-api`, `vetapp-frontend` — не используйте короткое `api`, чтобы не пересечься с другими compose-проектами.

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

На VPS выполняйте то же из `infra` без `--env-file` и `-f`, чтобы применился `compose.vps.yml`:

```bash
cd ~/apps/vetapp/infra
python3 scripts/release_images.py build
docker compose up -d --no-build
python3 scripts/release_images.py verify --revision "$(git rev-parse HEAD)"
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

API читает `apps/api/.env`; переменные процесса имеют приоритет. Compose использует отдельный `infra/.env`. Если задан `DATABASE_URL`, он имеет приоритет над отдельными `DATABASE_*`. В Docker локальные env-файлы не копируются в образы, параметры передаёт Compose.

## Вход и клиники

Есть два способа входа сотрудников. Если заданы `OIDC_CLIENT_ID` и `OIDC_CLIENT_SECRET`, работает [вход через Syndex ID](docs/oidc.md). Иначе используется module-auth по адресу `MODULE_AUTH_URL`.

- Адрес module-auth должен быть доступен из процесса API. `http://127.0.0.1:8321` подходит для локального SSH-туннеля, но не для контейнера.
- Для локальной разработки по HTTP задайте `AUTH_COOKIE_SECURE=false`, для HTTPS — `true`.
- В module-auth направьте ссылки писем на frontend: `AUTH_ORG_INVITE_BASE_URL` → `/org-invite?token=`, восстановление пароля → `/reset-password?token=`.

Все клинические данные принадлежат клинике, личного рабочего места нет. В режиме module-auth врач без членства при первом входе получает новую клинику. Если членств несколько, Vet Space выбирает одну клинику сам, в таком порядке:

1. клиника, куда врача перенесло завершённое приглашение;
2. старейшая клиника, где он владелец;
3. для `super_admin` — старейшее членство.

Пока перенос по приглашению не завершён, действует прежняя клиника. Если выбрать нельзя, доступ отклоняется. Ручное переключение клиник есть только при входе через Syndex ID.

Наблюдатель читает данные и считает рацион без сохранения. Общий каталог кормов меняет только `super_admin`.

Браузер получает только HttpOnly cookie, токены хранятся в PostgreSQL. Защищайте доступ к базе и её резервные копии как секреты. Если module-auth недоступен, клинический доступ закрывается с ответом 503.

## Команды и проверки

Из корня: `pnpm dev`, `pnpm dev:api`, `pnpm dev:bot-builder`, `pnpm db:migrate`, `pnpm check`, `pnpm build`, `pnpm test`.
`pnpm test` запускает все web- и Python-тесты, включая интеграционные. Для них нужна тестовая PostgreSQL с правом CREATE SCHEMA.
Python-тесты без интеграционных: `uv run --directory apps/api pytest --ignore=tests/integration`.

После изменения схемы API выполните `pnpm api:generate` и закоммитьте оба файла из `packages/api-contract`. Актуальность проверяет `pnpm api:check`.

Чтобы повторить проверки PostgreSQL локально, запустите `pnpm test:db up -d --wait`.
В окружении терминала задайте `DATABASE_URL` и `VAT_QA_POSTGRES_DSN` равными
`postgresql+psycopg://vetapp:test-only@127.0.0.1:15433/vetapp_test`.
Для проверки готовности сервисов в отдельном стеке Docker задайте также `VAT_QA_COMPOSE=1`.
Выполните `pnpm test`, затем остановите тестовую БД командой `pnpm test:db down`.
Тестовая БД живёт в tmpfs и не использует deployment-сеть или постоянные тома.

[CI](.github/workflows/ci.yml) запускается при открытии и обновлении pull request (на коммите head ветки, без merge с базовой) и при публикации GitHub Release, включая prerelease (на коммите опубликованного тега). Перед выкладкой дождитесь успешного завершения проверок этого релиза. Push без pull request и создание тега сами по себе CI не запускают.

### Каталог кормов

Операторский сбор каталога сохраняет результат в `apps/api/data/products_normalized.json`:

```bash
uv sync --directory apps/api --group tools
uv run --directory apps/api --group tools python scripts/fetch_products.py
```

Явно заданный относительный `ATTACHMENT_DIR` отсчитывается от корня репозитория. По умолчанию вложения лежат в `apps/api/data/attachments`.
