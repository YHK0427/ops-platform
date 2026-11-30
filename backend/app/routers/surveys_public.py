"""설문 공개 링크 — 계정 없는 응답자 (설계 3.3). audience ANYONE 설문만 응답을 받는다."""
import json

from fastapi import APIRouter, Depends, File, Form, Header, HTTPException, Request, UploadFile
from fastapi.responses import JSONResponse
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.deps import get_db, get_real_ip
from app.models import Survey
from app.routers.surveys_me import _is_open, _my_response, save_response, store_upload
from app.services.survey_access import VISIBLE as _VISIBLE, view_rng
from app.services.survey_answers import RespondentCtx
from app.services.survey_guard import guard_request, guard_upload
from app.services.survey_identity import guest_hash
from app.services.survey_schema import respondent_view

router = APIRouter(prefix="/public/surveys", tags=["surveys-public"])

_MAX_BODY = 50 * 1024 * 1024 + 64 * 1024


async def _survey(db, token, *, lock=False) -> Survey:
    q = select(Survey).where(Survey.public_token == token, Survey.deleted_at.is_(None), Survey.status.in_(_VISIBLE))
    s = (await db.execute(q.with_for_update() if lock else q)).scalar_one_or_none()
    if s is None:
        raise HTTPException(404, "설문을 찾을 수 없어요")
    return s


def _need_anyone(s):
    if s.audience != "ANYONE":
        raise HTTPException(403, "로그인이 필요한 설문이에요")


def _ctx(s, token, name, ip) -> RespondentCtx:
    _need_anyone(s)
    if not isinstance(token, str) or not 16 <= len(token) <= 128:
        raise HTTPException(422, "guest_token 이 필요해요")
    return RespondentCtx(kind="GUEST", cohort_id=s.cohort_id, guest_hash=guest_hash(token),
                         guest_name=name if isinstance(name, str) else None, ip=ip)


@router.get("/{token}")
async def get_public(token: str, request: Request, db: AsyncSession = Depends(get_db),
                     x_guest_token: str | None = Header(None)):
    ip = get_real_ip(request)
    await guard_request(request.app.state.arq_pool, ip, count=False)  # 조회는 안 센다 (같은 와이파이 새로고침)
    s = await _survey(db, token)
    if s.audience != "ANYONE":
        return {"login_required": True, "id": s.id, "title": s.title}  # id: 로그인한 사람을 응답 화면으로 보낼 때
    d = {"id": s.id, "title": s.title, "description": s.description, "status": s.status, "closes_at": s.closes_at,
         "anonymity": s.anonymity, "allow_edit": s.allow_edit, "show_progress": s.show_progress,
         "confirm_message": s.confirm_message, "can_submit": _is_open(s), "name_required": s.anonymity == "NAMED",
         "schema_version": s.schema_version,
         "multi": not s.one_per_person,  # 한 사람 한 번 끔 = 낼 때마다 새 응답, 고치기 없음 (명세 6장)
         # 섞기 순서는 기기 토큰마다 고정 (다시 불러와도 같은 순서)
         "schema": respondent_view(s.schema, s.shuffle_questions, view_rng(
             s, guest_hash(x_guest_token) if x_guest_token and 16 <= len(x_guest_token) <= 128 else "guest")),
         "candidates": {},
         "submitted": None, "my_response": None}
    if x_guest_token and 16 <= len(x_guest_token) <= 128 and s.anonymity != "ANON_STRICT":  # 이상한 토큰은 무시
        r = await _my_response(db, s, _ctx(s, x_guest_token, None, ip))
        d["submitted"] = r is not None
        if r is not None:
            d["my_response"] = {"answers": r.answers, "submitted_at": r.submitted_at, "updated_at": r.updated_at,
                                "edit_count": r.edit_count, "guest_name": r.guest_name}
    return JSONResponse(json.loads(json.dumps(d, default=str)))


@router.put("/{token}/response")
async def submit_public(token: str, body: dict, request: Request, db: AsyncSession = Depends(get_db)):
    ip = get_real_ip(request)
    await guard_request(request.app.state.arq_pool, ip)
    s = await _survey(db, token)
    _need_anyone(s)  # 잠그기 전에 거른다 — 로그인 설문 PUT 으로 행 잠금을 잡지 못하게
    s = await _survey(db, token, lock=True)
    ctx = _ctx(s, body.get("guest_token"), body.get("guest_name"), ip)
    return await save_response(db, s, body, ctx)


@router.post("/{token}/files", status_code=201)
async def upload_public(token: str, request: Request, question_id: str = Form(...), guest_token: str = Form(...),
                        file: UploadFile = File(...), db: AsyncSession = Depends(get_db)):
    ip = get_real_ip(request)
    redis = request.app.state.arq_pool
    await guard_request(redis, ip)
    s = await _survey(db, token)
    ctx = _ctx(s, guest_token, None, ip)
    size = int(request.headers.get("content-length") or 0)
    if size > _MAX_BODY:  # 카운터에 올리기 전에 거른다 (질문별 한도는 store_upload 가 다시 확인)
        raise HTTPException(413, "파일은 50MB 이하만 가능해요")
    await guard_upload(redis, db, s, ip, size)
    return await store_upload(db, s, ctx, request, question_id, file)
