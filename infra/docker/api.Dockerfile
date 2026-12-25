FROM python:3.13-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends fonts-dejavu-core \
    && rm -rf /var/lib/apt/lists/*

COPY --from=ghcr.io/astral-sh/uv:0.9.26 /uv /usr/local/bin/uv
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    UV_LINK_MODE=copy \
    UV_PYTHON_DOWNLOADS=never \
    PATH="/app/apps/api/.venv/bin:$PATH"
WORKDIR /app/apps/api
COPY apps/api/vendor/syndex-id ./vendor/syndex-id
COPY apps/api/pyproject.toml apps/api/uv.lock ./
COPY apps/bot_builder/pyproject.toml ../bot_builder/
RUN uv sync --frozen --no-dev --no-install-project --no-install-package vetdietderm-bot-builder
COPY apps/bot_builder/src ../bot_builder/src
COPY apps/api/src ./src
COPY apps/api/alembic ./alembic
COPY apps/api/alembic.ini ./
RUN uv sync --frozen --no-dev \
    && useradd --create-home app \
    && mkdir -p /data/attachments \
    && chown -R app:app /data
USER app
EXPOSE 8000
CMD ["uvicorn", "vetdietderm_api.main:app", "--host", "0.0.0.0", "--port", "8000"]

# Declared last so that a new commit keeps every layer above cached.
ARG VCS_REVISION=""
LABEL org.opencontainers.image.revision="$VCS_REVISION"
