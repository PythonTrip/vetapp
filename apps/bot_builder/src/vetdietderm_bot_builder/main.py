"""Independent ASGI entry point for the clinic Telegram gateway and builder."""
import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from loguru import logger
from sqlalchemy.engine import Connection
from sqlalchemy.exc import SQLAlchemyError
from starlette.concurrency import run_in_threadpool

from vetdietderm_api.api_errors import ERROR_RESPONSES, install_error_handlers
from vetdietderm_bot_builder.router import router as bot_router
from vetdietderm_api.db import get_engine
from vetdietderm_api.messaging.delivery import run_delivery_worker
from vetdietderm_api.messaging.intake import run_business_worker
from vetdietderm_api.orm import load_models
from vetdietderm_api.owners.bot_commands import run_draft_file_sweeper
from vetdietderm_api.owners.clinic_bots import repair_callback_subscriptions
from vetdietderm_api.settings import get_settings
from vetdietderm_bot_builder.webhook import router as webhook_router
from vetdietderm_api.telegram.worker import run_worker
from vetdietderm_api.v1_security import csrf_marker, require_staff_identity

REACQUIRE_DELAY_SECONDS = 1
MAX_REACQUIRE_DELAY_SECONDS = 30


def acquire_lease():
    # Transaction-scoped advisory lock is released on rollback/connection loss.
    connection = get_engine().connect()
    try:
        if not connection.exec_driver_sql("SELECT pg_try_advisory_xact_lock(864109317152)").scalar_one():
            raise RuntimeError("Another Telegram Bot Builder owns this database")
        return connection
    except BaseException:
        connection.close()
        raise


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    lease = await run_in_threadpool(acquire_lease)
    await run_in_threadpool(repair_callback_subscriptions)

    def start_workers() -> None:
        # A new flag per set of workers: a stopped queue worker leaves nothing behind.
        app.state.queue_failing = asyncio.Event()
        app.state.workers = [asyncio.create_task(run) for run in (
            run_worker(app.state.queue_failing), run_business_worker(), run_delivery_worker(),
            run_draft_file_sweeper(),
        )]

    start_workers()
    stopping = asyncio.Event()
    probe_lock = asyncio.Lock()
    lease_lost = False

    async def check_lease() -> bool:
        nonlocal lease_lost
        async with probe_lock:
            if not lease_lost:
                try:
                    # The lock belongs to this open transaction. A pooled ping
                    # could succeed even after PostgreSQL terminated its owner.
                    await run_in_threadpool(lease.exec_driver_sql, "SELECT 1")
                except SQLAlchemyError as exc:
                    lease_lost = True
                    logger.error("Bot Builder lease check failed ({}), stopping workers", type(exc).__name__)
                    for worker in app.state.workers:
                        worker.cancel()
            return not lease_lost

    async def pause(seconds: float) -> bool:
        """Wait unless shutdown starts; report whether it has."""
        try:
            await asyncio.wait_for(stopping.wait(), timeout=seconds)
        except TimeoutError:
            pass
        return stopping.is_set()

    def discard_lease(connection: Connection) -> None:
        # Never return this connection to the pool: it may still hold the lock.
        try:
            connection.invalidate()
            connection.close()
        except Exception as exc:
            logger.warning("Bot Builder lease close failed ({})", type(exc).__name__)

    async def monitor_lease() -> None:
        nonlocal lease, lease_lost
        while not stopping.is_set():
            if await check_lease():
                await pause(1)
                continue
            # No new owner attempt while an old worker can still touch the queue.
            await asyncio.gather(*app.state.workers, return_exceptions=True)
            await run_in_threadpool(discard_lease, lease)
            lease = None
            delay = REACQUIRE_DELAY_SECONDS
            while lease is None:
                if await pause(delay):
                    return
                try:
                    # Not cancelled on shutdown, so a late connection is still closed below.
                    lease = await run_in_threadpool(acquire_lease)
                except Exception as exc:
                    logger.warning("Bot Builder lease re-acquire failed ({})", type(exc).__name__)
                    delay = min(delay * 2, MAX_REACQUIRE_DELAY_SECONDS)
            if not stopping.is_set():
                start_workers()
                lease_lost = False
                logger.info("Bot Builder lease re-acquired, workers restarted")

    app.state.check_lease = check_lease
    monitor = asyncio.create_task(monitor_lease())
    try:
        yield
    finally:
        stopping.set()
        await monitor
        # Workers of a lost lease are cancelled already; a second cancel would
        # interrupt the drain of their current transaction.
        if not lease_lost:
            for worker in app.state.workers:
                worker.cancel()
        await asyncio.gather(*app.state.workers, return_exceptions=True)
        if lease is not None:
            await run_in_threadpool(lease.close)


def create_app() -> FastAPI:
    settings = get_settings()
    load_models()
    app = FastAPI(title="VetApp Telegram Bot Builder", version="1.0.0", lifespan=lifespan)
    app.add_middleware(CORSMiddleware, allow_credentials=True, allow_origins=settings.client_origins,
                       allow_methods=["*"], allow_headers=["*"], expose_headers=["ETag"])
    app.include_router(bot_router)
    app.include_router(bot_router, prefix="/v1/staff", dependencies=[Depends(csrf_marker), Depends(require_staff_identity)],
                       responses=ERROR_RESPONSES)
    app.include_router(webhook_router)
    install_error_handlers(app, settings.client_origins)

    @app.get("/health", tags=["health"])
    def health() -> dict[str, str]:
        return {"status": "ok"}

    @app.get("/ready", tags=["health"])
    async def ready(request: Request) -> dict[str, str]:
        # One failed queue write is enough: Compose needs five failed checks, 15 s apart.
        if (
            not await request.app.state.check_lease()
            or any(worker.done() for worker in request.app.state.workers)
            or request.app.state.queue_failing.is_set()
        ):
            raise HTTPException(503, "Bot worker unavailable")
        return {"status": "ok"}

    return app


app = create_app()
