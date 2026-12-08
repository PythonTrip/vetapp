"""Independent ASGI entry point for the clinic Telegram gateway and builder."""
import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from loguru import logger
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
    workers = [asyncio.create_task(run()) for run in (
        run_worker, run_business_worker, run_delivery_worker, run_draft_file_sweeper,
    )]
    app.state.workers = workers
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
                except SQLAlchemyError:
                    lease_lost = True
                    logger.error("Bot Builder lost its database lease, stopping workers")
                    for worker in workers:
                        worker.cancel()
            return not lease_lost

    async def monitor_lease() -> None:
        while not stopping.is_set():
            if not await check_lease():
                return
            try:
                await asyncio.wait_for(stopping.wait(), timeout=1)
            except TimeoutError:
                pass

    app.state.check_lease = check_lease
    monitor = asyncio.create_task(monitor_lease())
    try:
        yield
    finally:
        stopping.set()
        await monitor
        if not lease_lost:
            for worker in workers:
                worker.cancel()
        await asyncio.gather(*workers, return_exceptions=True)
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
        if not await request.app.state.check_lease() or any(worker.done() for worker in request.app.state.workers):
            raise HTTPException(503, "Bot worker unavailable")
        return {"status": "ok"}

    return app


app = create_app()
