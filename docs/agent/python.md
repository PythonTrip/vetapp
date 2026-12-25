# Python

<!-- Base rules from Mega. Change them only under Project Rules. -->

Read before you write or change Python code.

## Stack

- `uv` for everything: `uv add`, `uv remove`, `uv run`. No `pip`, no manual
  `venv`. Several apps form one `uv` workspace.
- Python 3.13 or newer.
- FastAPI, Pydantic v2, `pydantic-settings`, `loguru`, `httpx`.
- SQLAlchemy 2 (async) with Alembic when there is a database.
- `ruff`, `pyright`, `pytest`.

## Code

- Strict typing. No `Any`; `T | None` instead of `Optional[T]`.
- Pydantic models for every payload and DTO; no raw dictionaries across layers.
- Configuration only through `pydantic-settings`, never `os.environ` in
  business logic.
- `loguru` only, not `logging`. `@logger.catch()` on entry points and async
  tasks.
- `pathlib.Path`, f-strings, `StrEnum` and `IntEnum` for fixed value sets.

## Checks

`uv run ruff check`, `uv run ruff format --check`, `uv run pyright`.

## Project Rules

- `apps/api/` is the uv project and holds `uv.lock`. `apps/bot_builder/` is its
  editable path dependency, and `apps/api/vendor/syndex-id` is a workspace member.
  There is no root `pyproject.toml`; run uv with `--directory apps/api`.
- SQLAlchemy is synchronous here (`create_engine`, psycopg). Do not add an async
  engine alongside it.
- `ruff` and `pyright` are not project dependencies and have no configuration. The
  check is `pnpm test:api`; without PostgreSQL run
  `uv run --directory apps/api pytest --ignore=tests/integration`.
- After an API schema change run `pnpm api:generate` and commit both generated
  files in `packages/api-contract`.
