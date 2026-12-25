import json
import os
import shutil
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from secrets import token_hex
from threading import Event
from time import monotonic

import httpx
import pytest
from alembic.config import Config
from alembic.script import ScriptDirectory
from sqlalchemy import create_engine, text
from sqlalchemy.engine import URL
from sqlalchemy.exc import OperationalError
from sqlalchemy.pool import NullPool

from tests.postgres_auth_stub import CSRF, sign_in_staff


API_ROOT = Path(__file__).resolve().parents[2]
REPO_ROOT = API_ROOT.parents[1]
DEPENDENT_SERVICES = ("frontend", "bot-builder")
LEGACY_REVISION = "0039_owner_problem_request"


class ComposeStack:
    def __init__(self, tmp_path):
        self.project = f"vetapp-qa-{token_hex(8)}"
        self.password = token_hex(24)
        self.env = {
            key: value
            for key, value in os.environ.items()
            if not key.upper().startswith(("COMPOSE_", "DOCKER_"))
        }
        self.env.update(
            {
                "DATABASE_ADDRESS": "postgres",
                "DATABASE_PORT": "5432",
                "DATABASE_NAME": "vetapp_qa",
                "DATABASE_USER": "vat_qa",
                "DATABASE_PASSWORD": self.password,
                "DATABASE_SSLMODE": "disable",
                "MODULE_AUTH_URL": "http://auth-stub:8080",
                "API_INTERNAL_URL": "http://vetapp-api:8000",
                "AUTH_COOKIE_SECURE": "false",
                "AUTH_COOKIE_SAMESITE": "lax",
                "FRONTEND_URL": "http://127.0.0.1",
                "API_ALLOWED_ORIGINS": "[]",
                "NEXT_PUBLIC_API_URL": "/api",
            }
        )
        stub = (API_ROOT / "tests" / "postgres_auth_stub.py").read_text(
            encoding="utf-8"
        )
        override = tmp_path / "compose.override.yaml"
        # Unique resource names and random loopback ports permit parallel QA runs.
        override.write_text(
            f"""
services:
  api:
    container_name: {self.project}-api
    ports: !override ["127.0.0.1::8000"]
  frontend:
    container_name: {self.project}-frontend
    ports: !override ["127.0.0.1::3000"]
  postgres:
    image: postgres:16
    environment:
      POSTGRES_DB: vetapp_qa
      POSTGRES_USER: vat_qa
      POSTGRES_PASSWORD: ${{DATABASE_PASSWORD}}
    ports: ["127.0.0.1::5432"]
    tmpfs: ["/var/lib/postgresql/data"]
    networks: [shared]
  auth-stub:
    image: {self.project}-api
    entrypoint: ["python", "-c", {json.dumps(stub)}]
    networks: [shared]
networks:
  shared:
    name: {self.project}
    external: false
""",
            encoding="utf-8",
        )
        interpolation = tmp_path / "compose-interpolation.txt"
        interpolation.touch()
        self.record = tmp_path / "release-record.json"
        self.compose_args = (
            "compose",
            "--env-file",
            str(interpolation),
            "--project-name",
            self.project,
            "--file",
            str(REPO_ROOT / "infra" / "docker-compose.yml"),
            "--file",
            str(override),
        )

    def docker(self, *args, timeout=30):
        result = subprocess.run(
            ("docker", *args),
            cwd=REPO_ROOT,
            env=self.env,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
            check=False,
        )
        assert result.returncode == 0, (
            f"docker {' '.join(args)}: {result.stderr.strip()}"
        )
        return result.stdout.strip()

    def compose(self, *args, timeout=30):
        return self.docker(*self.compose_args, *args, timeout=timeout)

    def release(self, action, expect=0, timeout=60):
        """Run the release script against this stack and return its output."""
        result = subprocess.run(
            (
                sys.executable,
                str(REPO_ROOT / "infra" / "scripts" / "release_images.py"),
                action,
                "--allow-dirty",
                "--record",
                str(self.record),
                "--",
                *self.compose_args[1:],
            ),
            cwd=REPO_ROOT,
            env=self.env,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
            check=False,
        )
        output = result.stdout + result.stderr
        assert result.returncode == expect, f"release {action}: {output[-4000:]}"
        assert self.password not in output
        return output

    def state(self, service):
        container = self.compose("ps", "--all", "--quiet", service)
        if not container:
            return {}
        return json.loads(
            self.docker("inspect", "--format", "{{json .State}}", container)
        )

    def address(self, service, port):
        address = self.compose("port", service, str(port))
        host, published = address.rsplit(":", 1)
        assert host == "127.0.0.1"
        return f"http://{address}", int(published)


def wait_until(probe, seconds, description):
    deadline = monotonic() + seconds
    interval = Event()
    while monotonic() < deadline:
        value = probe()
        if value:
            return value
        interval.wait(0.2)
    pytest.fail(f"Timed out waiting for {description}")


@pytest.fixture
def compose_stack(postgres_qa_settings, tmp_path):
    if not postgres_qa_settings.compose:
        pytest.skip("Set VAT_QA_COMPOSE=1 for a disposable local Docker Compose run")
    if not shutil.which("docker"):
        pytest.skip("Docker CLI is unavailable")
    stack = ComposeStack(tmp_path)
    context = stack.docker(
        "context", "inspect", "--format", "{{.Endpoints.docker.Host}}"
    )
    assert context.startswith(("npipe://", "unix://")), (
        "The Compose check requires a local Docker engine"
    )
    stack.compose("config", "--quiet")
    stack.docker("info", "--format", "{{.ServerVersion}}")
    try:
        stack.release("build", timeout=900)
        stack.compose("up", "--detach", "postgres", timeout=180)
        yield stack
    finally:
        stack.compose(
            "down", "--volumes", "--remove-orphans", "--rmi", "local", timeout=120
        )


def check_release_traceability(stack, record_testsuite_property):
    record = json.loads(stack.record.read_text(encoding="utf-8"))
    revision = record["revision"]
    assert revision.removesuffix("-dirty") == subprocess.check_output(
        ("git", "rev-parse", "HEAD"), cwd=REPO_ROOT, text=True
    ).strip()
    assert stack.password not in stack.record.read_text(encoding="utf-8")
    record_testsuite_property("revision", revision)

    output = stack.release("verify")
    for service, built in record["services"].items():
        assert f"{service}: OK revision={revision} image={built['image_id']}" in output
        record_testsuite_property(f"{service}.image_id", built["image_id"])

    # First the same revision label on a different image, then no revision at all.
    image = f"{stack.project}-frontend"
    original = record["services"]["frontend"]["image_id"]
    original_tag = f"{image}:original"
    recreate = ("up", "--detach", "--no-build", "--no-deps", "--force-recreate")
    stack.docker("tag", original, original_tag)
    try:
        for label, declared in (
            ("vetapp.qa.substituted=1", revision),
            ('org.opencontainers.image.revision=""', "missing"),
        ):
            dockerfile = stack.record.with_name("substitute.Dockerfile")
            dockerfile.write_text(
                f"FROM {original_tag}\nLABEL {label}\n", encoding="utf-8"
            )
            stack.docker(
                "build",
                "--tag",
                image,
                "--file",
                str(dockerfile),
                str(dockerfile.parent),
                timeout=180,
            )
            stack.compose(*recreate, "frontend", timeout=120)
            output = stack.release("verify", expect=1)
            assert f"frontend: MISMATCH image differs from recorded {original}" in output
            assert f"revision={declared} image=" in output
            assert "api: OK " in output and "bot-builder: OK " in output
        stack.docker("tag", original_tag, image)
        stack.compose(*recreate, "frontend", timeout=120)
        stack.release("verify")
    finally:
        stack.docker("image", "rm", original_tag)


def test_compose_waits_for_migrated_api(compose_stack, record_testsuite_property):
    """CHECK-API-PG-COMPOSE-READINESS"""
    stack = compose_stack
    _, pg_port = stack.address("postgres", 5432)
    engine = create_engine(
        URL.create(
            "postgresql+psycopg",
            username="vat_qa",
            password=stack.password,
            host="127.0.0.1",
            port=pg_port,
            database="vetapp_qa",
        ),
        poolclass=NullPool,
        connect_args={"connect_timeout": 2},
    )

    def postgres_is_reachable():
        try:
            with engine.connect() as db:
                return db.scalar(text("SELECT 1")) == 1
        except OperationalError:
            return False

    try:
        wait_until(postgres_is_reachable, 30, "PostgreSQL to accept TCP queries")
        stack.compose(
            "run",
            "--rm",
            "--no-deps",
            "api",
            "alembic",
            "upgrade",
            LEGACY_REVISION,
            timeout=120,
        )
        with ThreadPoolExecutor(max_workers=1) as executor:
            with engine.begin() as lock:
                assert (
                    lock.execute(
                        text("SELECT version_num FROM alembic_version")
                    ).scalar_one()
                    == LEGACY_REVISION
                )
                lock.execute(text("LOCK TABLE appointments IN ACCESS SHARE MODE"))
                lock_pid = lock.scalar(text("SELECT pg_backend_pid()"))
                starting = executor.submit(
                    stack.compose,
                    "up",
                    "--detach",
                    "--no-build",
                    "auth-stub",
                    "api",
                    *DEPENDENT_SERVICES,
                    timeout=240,
                )

                def migration_is_blocked():
                    with engine.connect() as monitor:
                        return monitor.scalar(
                            text("""
                            SELECT EXISTS (
                                SELECT 1 FROM pg_stat_activity
                                WHERE datname = current_database()
                                  AND :holder = ANY(pg_blocking_pids(pid))
                            )
                        """),
                            {"holder": lock_pid},
                        )

                wait_until(
                    migration_is_blocked, 60, "Alembic to wait on the appointments lock"
                )
                assert postgres_is_reachable()

                def api_health_attempt():
                    health = stack.state("api").get("Health", {})
                    return health if health.get("Log") else None

                health_during_migration = wait_until(
                    api_health_attempt, 75, "the API health probe to run"
                )
                assert migration_is_blocked()
                started_early = {
                    service: state.get("StartedAt")
                    for service in DEPENDENT_SERVICES
                    if (state := stack.state(service))
                    and not state.get("StartedAt", "").startswith("0001-01-01")
                }
            starting.result()

        config = Config()
        config.set_main_option("script_location", str(API_ROOT / "alembic"))
        head = ScriptDirectory.from_config(config).get_current_head()
        assert head is not None

        def database_at_head():
            with engine.connect() as db:
                return (
                    db.execute(
                        text("SELECT version_num FROM alembic_version")
                    ).scalar_one()
                    == head
                )

        wait_until(database_at_head, 30, f"the database to reach Alembic head {head}")
        assert stack.state("api")["Health"]["Status"] == "healthy"
        wait_until(
            lambda: stack.state("bot-builder").get("Health", {}).get("Status") == "healthy",
            60,
            "Bot Builder to acquire its database lease and start its workers",
        )
        check_http_and_proxies(stack)
        check_release_traceability(stack, record_testsuite_property)
        assert (
            health_during_migration["Status"] != "healthy" and not started_early
        ), (
            f"While Alembic waited: API health={health_during_migration['Status']}, "
            f"dependent services already started={started_early}"
        )
    finally:
        engine.dispose()


def check_http_and_proxies(stack):
    api, _ = stack.address("api", 8000)
    clinic, _ = stack.address("frontend", 3000)
    with (
        httpx.Client(base_url=api, headers=CSRF, trust_env=False) as staff,
    ):

        def get_health():
            try:
                return staff.get("/health").status_code == 200
            except httpx.TransportError:
                return False

        wait_until(get_health, 30, "Uvicorn to serve /health")
        sign_in_staff(staff)
        bot = staff.get("/v1/staff/clinic-bot")
        assert bot.status_code == 200, bot.text
        assert bot.json()["bot_id"] is None
        join = staff.get("/join-codes/current")
        assert join.status_code == 200, join.text
        staff_cookie = staff.cookies.get("vetapp_session")
        assert staff_cookie

        def proxy_read(path, cookie):
            try:
                response = httpx.get(
                    path, headers={"Cookie": cookie}, trust_env=False, timeout=3
                )
            except httpx.TransportError:
                return None
            return response if response.status_code != 502 else None

        staff_read = wait_until(
            lambda: proxy_read(
                f"{clinic}/api/join-codes/current", f"vetapp_session={staff_cookie}"
            ),
            45,
            "the clinic web proxy to reach the database-backed join-code route",
        )
        assert staff_read.status_code == 200, staff_read.text
        assert staff_read.json()["code"] == join.json()["code"]
