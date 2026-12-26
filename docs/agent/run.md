# Run, Debug, Docker, and Environment

<!-- Base rules from Mega. Change them only under Project Rules. -->

Read before you start or debug the project, change a Dockerfile or compose file,
or add an environment variable.

## Run

Use the project's start command when Project Rules names one. Otherwise:

1. Copy `.env.example` to `.env` and fill it in.
2. Services: `docker compose --profile local-infra up -d`.
3. API: `uv run --package api uvicorn api.main:app --reload`.
4. Web: the package manager's `dev` script in `apps/web`.

## Start command

Rules for adding or changing a one-command start.

- One command brings up the whole stack and runs on Windows and Linux. The same
  command updates after `git pull` and is safe to repeat: it keeps data.
- It creates only what is missing. It never overwrites `.env` or regenerates a
  secret that has a value: a database keeps the password its volume was
  created with.
- It waits for health, for example
  `docker compose up -d --build --wait`.
- Dependencies use `depends_on` with a condition (`service_healthy`,
  `service_completed_successfully`). Migrations are a one-shot step that
  finishes before the application starts.
- With `--wait`, a long-running service depends on every one-shot container.
  Otherwise the command can fail although the container exited with 0.

## Doctor

Rules for adding or changing a diagnostics command.

- It only reads: no fixes, restarts, migrations, or file writes.
- It works when the stack is down.
- Each check reports a status, the reason, and the next command.
- It covers tools, configuration, ports, dependencies, application health, and
  migrations.
- Exit codes: `0` passed or warnings only, `1` a check failed, `2` the command
  itself failed.
- It never prints secret values.

## Debug

- Daily work: the application on the host, infrastructure in containers.
- Full-container mode: before a release, and for failures that appear only on
  Linux or between containers.
- Debuggers are off by default. Turn them on only for a session, without
  auto-reload for the API:
  - API: `uv run --package api --with debugpy python -m debugpy --listen 127.0.0.1:5678 -m uvicorn api.main:app`.
  - Web: add `-- --inspect` to the `dev` script.
- Publish database and debugger ports on `127.0.0.1` only. An open debugger port
  allows arbitrary code execution.
- Committed launch configurations for editors and agents hold no secrets.
- Services log to stdout, and container logs are rotated (`local` driver, or
  `max-size` and `max-file`). Read them with
  `docker compose logs -f --since 10m <service>`.
- A request keeps one `X-Request-ID` across services, and each log line has it.
- Reproduce a failure in a separate Compose project (`-p repro-<name>`) on
  disposable data, never on the real data. A project name does not isolate host
  ports, bind mounts, or external volumes: override them.

## Docker

- Multi-stage builds, a versioned base image, a non-root user, a
  `.dockerignore`, locked dependency install (`uv sync --frozen`).
- Production services have a restart policy and a healthcheck.
- No secrets in images, build arguments, or compose files.
- `down -v`, `prune`, and volume removal only on request.

## Environment

- `.env.example` is committed with placeholders. `.env` is never committed, and
  agents never read it.
- The application reads variables through one `Settings` class and fails at
  startup when a required one is missing. It reports all errors at once, without
  values.
- Compose marks a required variable as `${VAR:?message}`.
- A new variable is added to `.env.example` and `Settings` in the same change.
- On the server `.env` lives in the deploy directory with mode 600. CI secrets
  live in the forge secret store.

## Project Rules

- The base Run commands do not apply. Use the
  [README](../../README.md#локальный-запуск): `pnpm dev:api`,
  `pnpm dev:bot-builder`, and `pnpm dev`, each in its own terminal, or
  `pnpm compose up -d --build` for containers.
- Compose files are `infra/docker-compose.yml`, `infra/compose.vps.yml` (VPS only),
  and `infra/docker-compose.test.yml` (test database). There are no Compose
  profiles, and Compose does not start PostgreSQL for the application.
- On the VPS run Compose from `infra` with `COMPOSE_FILE=docker-compose.yml:compose.vps.yml`.
  Never specify only the base file. Check both services with
  `python3 scripts/check_vps_auth.py` before recreating them. See [VPS](../oidc.md#развёртывание-на-vps).
- Environment files: `apps/api/.env` for local API and Bot Builder,
  `apps/clinic-web/.env.local` for local web, `infra/.env` for Compose. Each has
  its own example file.
- Run one Bot Builder instance per database: it holds a PostgreSQL lock.
- There is no one-command start for the whole local stack and no doctor command.
