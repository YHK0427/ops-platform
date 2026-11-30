import logging
import time
from contextlib import asynccontextmanager

from arq import create_pool
from arq.connections import RedisSettings
from fastapi import FastAPI, Request
from fastapi.exception_handlers import http_exception_handler, request_validation_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.config import settings
from app.logging_config import setup_logging
from app.routers import assignments, auth, cohorts, crawler, evaluation, generation, live_feedback, members, sessions, ledger, scoring, team_building, notifications, dev_feedback, audit_log, infra_status, patch_notes, share, excuses, session_votes, penalty_rules, surveys_manage, surveys_me, surveys_public
import app.audit_hook  # noqa: F401 — import 시 SQLAlchemy Session에 after_flush 훅 등록
import app.roster_hook  # noqa: F401 — 출결 명단 변경 → 실시간 피드백 보드 알림

logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(app: FastAPI):
    setup_logging()
    logger.info("Application starting")
    # ARQ Redis Pool 생성
    app.state.arq_pool = await create_pool(RedisSettings.from_dsn(settings.REDIS_URL))
    # 실시간 피드백 Redis pub/sub 구독 시작 (워커마다 1개)
    from app.services.live_feedback_ws import manager as live_feedback_manager
    await live_feedback_manager.start_subscriber()
    from app.services.live_feedback_ws import vote_manager
    await vote_manager.start_subscriber()
    # 심사 결과 실시간 반영 pub/sub 구독 시작 (워커마다 1개)
    from app.services.scoring_ws import manager as scoring_manager
    await scoring_manager.start_subscriber()
    yield
    await scoring_manager.stop_subscriber()
    await live_feedback_manager.stop_subscriber()
    await vote_manager.stop_subscriber()
    await app.state.arq_pool.close()


_is_prod = settings.ENV == "production"

app = FastAPI(
    title="UnivPT Ops API",
    version="1.0.0",
    docs_url=None if _is_prod else "/api/docs",
    redoc_url=None if _is_prod else "/api/redoc",
    openapi_url=None if _is_prod else "/api/openapi.json",
    lifespan=lifespan,
)

# CORS
app.add_middleware(
    CORSMiddleware,
    allow_origins=[o.strip() for o in settings.CORS_ORIGINS.split(",")],
    allow_credentials=True,
    allow_methods=["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Content-Type", "Authorization"],
    expose_headers=["Content-Disposition", "X-Unmatched-Merits"],
    max_age=3600,
)


def _actor_label(request: Request) -> str:
    # 설문 응답 경로는 누가 냈는지 남기지 않는다 — 익명 설문의 제출 시각과 짝지어질 수 있어서 (접속 기록 _ANON_PATH 와 같은 기준)
    if _ANON_PATH.match(request.url.path):
        return "anon"
    actor = request.scope.get("actor") or {}
    return actor.get("username") or "anon"


# 4xx 의 사유(detail)는 응답으로만 나가고 어디에도 안 남았다 — 오류가 나도 "왜"를 알 수 없었다.
# scope 에 적어두면 접속 기록 미들웨어와 요청 로그가 같이 남긴다. 응답은 기본 처리 그대로.
@app.exception_handler(StarletteHTTPException)
async def http_exception_logged(request: Request, exc: StarletteHTTPException):
    request.scope["error_detail"] = str(exc.detail)[:300]
    return await http_exception_handler(request, exc)


@app.exception_handler(RequestValidationError)
async def validation_exception_logged(request: Request, exc: RequestValidationError):
    request.scope["error_detail"] = "; ".join(
        f"{'.'.join(str(x) for x in e.get('loc', ()))}: {e.get('msg')}" for e in exc.errors()
    )[:300]
    return await request_validation_exception_handler(request, exc)


@app.exception_handler(Exception)
async def global_exception_handler(request: Request, exc: Exception):
    logger.error(f"Unhandled: {request.method} {request.url.path} by {_actor_label(request)} — {type(exc).__name__}: {exc}", exc_info=exc)
    return JSONResponse(status_code=500, content={"detail": "Internal server error"})


from app.access_log import _ANON_PATH, access_log_middleware  # noqa: E402

# 접속 기록 — 누가 언제 어느 화면을 봤는지. 응답을 돌려준 뒤 뒤에서 쓴다.
app.middleware("http")(access_log_middleware)


@app.middleware("http")
async def log_requests(request: Request, call_next):
    start = time.time()
    response = await call_next(request)
    duration = time.time() - start
    if duration > 1.0 or response.status_code >= 400:
        why = request.scope.get("error_detail")
        logger.info(
            f"{request.method} {request.url.path} → {response.status_code} ({duration:.2f}s) by {_actor_label(request)}"
            + (f" — {why}" if why else "")
        )
    return response


# 라우터 등록
app.include_router(auth.router, prefix="/api/v1")
app.include_router(members.router, prefix="/api/v1")
app.include_router(sessions.router, prefix="/api/v1")
app.include_router(crawler.router, prefix="/api/v1")
app.include_router(assignments.router, prefix="/api/v1")
app.include_router(ledger.router, prefix="/api/v1")
app.include_router(generation.router, prefix="/api/v1")
app.include_router(cohorts.router, prefix="/api/v1")
app.include_router(team_building.router, prefix="/api/v1")
app.include_router(evaluation.router, prefix="/api/v1")
app.include_router(live_feedback.router, prefix="/api/v1")
app.include_router(penalty_rules.router, prefix="/api/v1")
app.include_router(notifications.router, prefix="/api/v1")
app.include_router(scoring.router, prefix="/api/v1")
app.include_router(dev_feedback.router, prefix="/api/v1")
app.include_router(patch_notes.router, prefix="/api/v1")
# 공유 링크 랜딩 — /api 접두사 없이 /go/... 로 연다. 카카오톡 크롤러가 보는 주소라
# 사람이 읽고 옮겨적기 쉬워야 하고, 미리보기 태그는 서버가 직접 내려줘야 한다.
app.include_router(share.router)
app.include_router(audit_log.router, prefix="/api/v1")
app.include_router(infra_status.router, prefix="/api/v1")
app.include_router(excuses.portal_router, prefix="/api/v1")
app.include_router(excuses.router, prefix="/api/v1")
app.include_router(session_votes.router, prefix="/api/v1")
app.include_router(surveys_manage.router, prefix="/api/v1")
app.include_router(surveys_me.router, prefix="/api/v1")
# 공개(무로그인) 채점 폼 — 인증 의존성 없음. 라우터 내부에서 public_token + 레이트리밋으로 방어.
app.include_router(scoring.public_router, prefix="/api/v1")
app.include_router(surveys_public.router, prefix="/api/v1")


@app.get("/health")
async def health():
    """Docker healthcheck 전용"""
    return {"status": "ok"}
