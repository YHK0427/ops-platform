"""설문 운영진 API — 만들기·저장·상태 (설계 3.1)."""
import copy
import json
import secrets
from datetime import datetime, timezone
from typing import Optional
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Body, Depends, HTTPException, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.deps import get_current_cohort_id, get_db, require_staff, require_staff_or_viewer, resolve_current_user_row
from app.models import (Member, PushSubscription, Session, Survey, SurveyResponse, SurveyReward, Team)
from app.schemas.survey import SurveyCreate, SurveyOut, SurveySave, SurveySettings
from app.services.survey_diff import apply_acks, classify
from app.services.survey_presets import PRESETS
from app.services.survey_roster import build_snapshot
from app.services.survey_schema import iter_questions, validate_schema

router = APIRouter(prefix="/surveys/manage", tags=["surveys-manage"])

_SETTING_KEYS = [k for k in SurveySettings.model_fields if k not in ("opens_at", "team_session_id")]
_AUDIENCES = {"MEMBERS_STAFF", "MEMBERS", "ANYONE", "SELECTED"}
_KST = ZoneInfo("Asia/Seoul")


class SurveyOpenError(Exception):
    def __init__(self, errors: list[str]):
        self.errors = errors


class OpenIn(BaseModel):
    push: bool = False


class ScheduleIn(BaseModel):
    opens_at: datetime


class ReopenIn(BaseModel):
    closes_at: Optional[datetime] = None


# ── helpers ──────────────────────────────────────────────────────────────────

def _now():
    return datetime.now(timezone.utc)


def _aware(d: datetime) -> datetime:
    return d if d.tzinfo else d.replace(tzinfo=_KST)


def _out(s: Survey) -> dict:
    return SurveyOut.model_validate(s).model_dump(by_alias=True, mode="json")


async def _get(db, cohort_id, sid, *, for_update=False) -> Survey:
    q = select(Survey).where(Survey.id == sid, Survey.cohort_id == cohort_id)
    if for_update:
        q = q.with_for_update()
    s = (await db.execute(q)).scalar_one_or_none()
    if s is None:
        raise HTTPException(404, "설문을 찾을 수 없어요")
    return s


async def _resp_count(db, sid) -> int:
    return (await db.execute(select(func.count()).select_from(SurveyResponse)
                             .where(SurveyResponse.survey_id == sid))).scalar() or 0


def _same_team_sid(schema):
    for _, q in iter_questions(schema or {}):
        cfg = q.get("config") or {}
        src = cfg if q.get("type") == "people" else (cfg.get("people_source") or {})
        if isinstance(src, dict) and src.get("source") == "SAME_TEAM" and src.get("session_id"):
            return src["session_id"]
    return None


def _cmp_settings(d: dict) -> dict:
    """classify 비교용 — 옛/새 모두 같은 키·같은 정규화(naive=KST → aware)."""
    out = {k: d.get(k) for k in _SETTING_KEYS + ["team_session_id"]}
    c = d.get("closes_at")
    out["closes_at"] = _aware(c).isoformat() if c else None
    return out


def _trashed(s):
    if s.deleted_at is not None:
        raise HTTPException(409, "휴지통에 있는 설문이에요")


def _conflict(content, code):
    return JSONResponse(content, status_code=code)


async def _affected(db, sid, change, total) -> int:
    if change.kind in ("question_removed", "made_required", "count_reduced", "option_removed"):
        qid, _, oid = change.ref.partition("/")
        rows = (await db.execute(select(SurveyResponse.answers).where(SurveyResponse.survey_id == sid))).scalars().all()
        n = 0
        for a in rows:
            v = (a or {}).get(qid)
            if v in (None, "", [], {}):
                continue
            if not oid or oid in json.dumps(v, ensure_ascii=False):
                n += 1
        return n
    return total


# ── open (cron 도 부른다) ─────────────────────────────────────────────────────

def _people_cfgs(schema):
    for _, q in iter_questions(schema or {}):
        cfg = q.get("config") or {}
        if q.get("type") == "people":
            yield q, cfg, cfg.get("count")
        elif q.get("type") == "rank" and isinstance(cfg.get("people_source"), dict):
            yield q, cfg["people_source"], cfg.get("top_n")


async def _validate_open(db, survey) -> list[str]:
    errs = []
    if not (survey.title or "").strip():
        errs.append("제목을 입력해주세요.")
    errs += validate_schema(survey.schema or {})
    if survey.audience not in _AUDIENCES:
        errs.append("대상 값이 올바르지 않아요.")
    elif survey.audience == "SELECTED" and not (survey.audience_member_ids or survey.audience_user_ids):
        errs.append("선택한 대상이 없어요.")
    for q, cfg, _ in _people_cfgs(survey.schema):
        src, sid, name = cfg.get("source"), cfg.get("session_id"), q.get("title") or q.get("id")
        if src == "SAME_TEAM":
            sid = sid or survey.team_session_id
            if not sid:
                errs.append(f"'{name}': 같은 팀원 질문에 회차를 골라주세요.")
            elif not (await db.execute(select(Team.id).join(Session, Session.id == Team.session_id).where(
                    Team.session_id == sid, Session.cohort_id == survey.cohort_id).limit(1))).first():
                errs.append(f"'{name}': 선택한 회차에 팀이 없어요.")
        elif src == "ATTENDEES":
            ok = sid and (await db.execute(select(Session.id).where(
                Session.id == sid, Session.cohort_id == survey.cohort_id))).first()
            if not ok:
                errs.append(f"'{name}': 출석 회차를 찾을 수 없어요.")
        elif src == "PICK":
            ids = set(cfg.get("pick_ids") or [])
            n = (await db.execute(select(func.count()).select_from(Member).where(
                Member.id.in_(ids), Member.is_active.is_(True), Member.cohort_id == survey.cohort_id))).scalar() if ids else 0
            if not ids or n != len(ids):
                errs.append(f"'{name}': 고른 사람 중 없거나 비활성인 사람이 있어요.")
    return errs


async def open_survey(db, survey, *, push: bool, arq_pool) -> list[str]:
    """검증 → snapshot 고정 → OPEN → (선택) 푸시. 호출자가 commit. 실패 시 SurveyOpenError."""
    errs = await _validate_open(db, survey)
    if errs:
        raise SurveyOpenError(errs)
    snap = await build_snapshot(db, survey)
    warnings, errs = [], []
    for q, cfg, n in _people_cfgs(survey.schema):
        src, name = cfg.get("source"), q.get("title") or q.get("id")
        excl_self = 1 if cfg.get("exclude_self") else 0
        cands = snap["candidates"].get(q["id"], [])
        if src == "SAME_TEAM":
            ex = set(cfg.get("exclude_ids") or [])
            bad = [t for t, ms in (snap.get("teams") or {}).items()
                   if len([m for m in ms if m not in ex]) - excl_self < 1]
            if bad:
                names = dict((await db.execute(select(Team.id, Team.name).where(Team.id.in_([int(t) for t in bad])))).all())
                warnings.append(f"'{name}': 고를 수 있는 팀원이 없는 팀 — " + ", ".join(names.get(int(t), t) for t in bad))
        elif isinstance(n, int) and len(cands) < n + (excl_self if cfg.get("count_mode", "EXACT") != "MAX" else 0):
            errs.append(f"'{name}': 후보가 {len(cands)}명뿐이라 {n}명을 고를 수 없어요.")
    if errs:
        raise SurveyOpenError(errs)
    survey.snapshot = snap
    survey.status = "OPEN"
    survey.opened_at = _now()
    survey.closed_at = None
    if push:
        try:
            warnings += await _push_open(db, survey, snap, arq_pool)
        except Exception:  # 푸시 실패가 열기를 막지 않게
            warnings.append("알림을 보내지 못했어요.")
    return warnings


async def _push_open(db, survey, snap, arq_pool) -> list[str]:
    aud = snap["audience"]
    conds = []
    if aud["member_ids"]:
        conds.append(PushSubscription.member_id.in_(aud["member_ids"]))
    if aud["user_ids"]:
        conds.append(PushSubscription.user_id.in_(aud["user_ids"]))
    if not conds:
        return ["알림 대상이 없어요."]
    ids = list((await db.execute(select(PushSubscription.id).where(or_(*conds)))).scalars().all())
    if not ids or arq_pool is None:
        return ["알림을 받을 수 있는 기기가 없어요."] if not ids else ["알림 큐를 쓸 수 없어요."]
    body = (survey.description or "").strip().replace("\n", " ")[:120] or "응답해주세요"
    await arq_pool.enqueue_job("task_send_push", payload={
        "title": f"새 설문 — {survey.title}", "body": body,
        "url": f"/member/surveys/{survey.id}", "tag": f"survey-{survey.id}"}, subscription_ids=ids)
    return []


# ── 목록·만들기·조회·저장 ──────────────────────────────────────────────────────

@router.get("")
async def list_surveys(status: Optional[str] = None, db: AsyncSession = Depends(get_db),
                       cohort_id: int = Depends(get_current_cohort_id), _=Depends(require_staff_or_viewer)):
    q = select(Survey).where(Survey.cohort_id == cohort_id)
    if status == "TRASH":
        q = q.where(Survey.deleted_at.is_not(None))
    else:
        q = q.where(Survey.deleted_at.is_(None))
        if status:
            q = q.where(Survey.status == status)
    rows = (await db.execute(q.order_by(Survey.id.desc()))).scalars().all()
    counts = dict((await db.execute(select(SurveyResponse.survey_id, func.count()).where(
        SurveyResponse.survey_id.in_([r.id for r in rows])).group_by(SurveyResponse.survey_id))).all()) if rows else {}
    out = []
    for r in rows:
        aud = (r.snapshot or {}).get("audience") or {}
        out.append({"id": r.id, "title": r.title, "status": r.status, "opens_at": r.opens_at, "closes_at": r.closes_at,
                    "created_at": r.created_at, "deleted_at": r.deleted_at,
                    "response_count": counts.get(r.id, 0),
                    "target_count": (len(aud.get("member_ids", [])) + len(aud.get("user_ids", []))) if aud else None})
    return json.loads(json.dumps(out, default=str))


@router.post("", status_code=201)
async def create_survey(body: SurveyCreate, db: AsyncSession = Depends(get_db),
                        cohort_id: int = Depends(get_current_cohort_id), user: dict = Depends(require_staff)):
    me = await resolve_current_user_row(db, user)
    s = Survey(cohort_id=cohort_id, title="", public_token=secrets.token_urlsafe(32),
               created_by_user_id=me.id if me else None)
    if body.copy_from:
        src = await _get(db, cohort_id, body.copy_from)
        if src.deleted_at is not None:
            raise HTTPException(404, "휴지통에 있는 설문은 복사할 수 없어요")
        s.preset_key = src.preset_key
        s.title, s.description = (src.title + " (복사)")[:200], src.description
        s.schema = copy.deepcopy(src.schema)
        for k in _SETTING_KEYS + ["team_session_id"]:
            setattr(s, k, getattr(src, k))
    else:
        key = body.preset_key or "blank"
        if key not in PRESETS:
            raise HTTPException(400, "없는 프리셋이에요")
        schema, st = PRESETS[key]()
        pages = schema.get("pages") or []
        if pages:  # 프리셋 설명은 설문 설명으로
            s.description, pages[0]["description"] = pages[0].get("description", ""), ""
        s.schema, s.preset_key = schema, key
        for k, v in st.items():
            setattr(s, k, v)
        s.team_session_id = _same_team_sid(schema)
    db.add(s)
    await db.commit()
    await db.refresh(s)
    return _out(s)


async def _editors(request, sid, my_key):
    try:
        out = []
        async for k in request.app.state.arq_pool.scan_iter(match=f"survey_edit:{sid}:*"):
            if (k.decode() if isinstance(k, bytes) else k) == my_key:
                continue
            v = await request.app.state.arq_pool.get(k)
            if v:
                out.append(v.decode() if isinstance(v, bytes) else v)
        return out
    except Exception:
        return []


@router.get("/{sid}")
async def get_survey(sid: int, request: Request, db: AsyncSession = Depends(get_db),
                     cohort_id: int = Depends(get_current_cohort_id), user: dict = Depends(require_staff_or_viewer)):
    s = await _get(db, cohort_id, sid)
    me = await resolve_current_user_row(db, user)
    d = _out(s)
    d.update(snapshot=s.snapshot, deleted_at=s.deleted_at, guest_uploads_blocked=s.guest_uploads_blocked,
             response_count=await _resp_count(db, sid),
             editors=await _editors(request, sid, f"survey_edit:{sid}:{me.id if me else ''}"))
    return json.loads(json.dumps(d, default=str))


@router.put("/{sid}")
async def save_survey(sid: int, body: SurveySave, db: AsyncSession = Depends(get_db),
                      cohort_id: int = Depends(get_current_cohort_id), _=Depends(require_staff)):
    s = await _get(db, cohort_id, sid, for_update=True)
    if body.base_version != s.schema_version:
        return _conflict({"detail": "다른 운영진이 먼저 저장했어요", "version": s.schema_version}, 409)
    new_schema = copy.deepcopy(body.schema_)
    new_set = body.settings.model_dump()
    new_set["team_session_id"] = _same_team_sid(new_schema)
    _trashed(s)
    if new_set["team_session_id"] and not (await db.execute(select(Session.id).where(
            Session.id == new_set["team_session_id"], Session.cohort_id == cohort_id))).first():
        raise HTTPException(400, "다른 기수의 회차는 쓸 수 없어요")
    if new_set["closes_at"]:
        new_set["closes_at"] = _aware(new_set["closes_at"])
    total = await _resp_count(db, sid)
    if total:
        old_set = _cmp_settings({**{k: getattr(s, k) for k in _SETTING_KEYS}, "team_session_id": s.team_session_id,
                                 "closes_at": s.closes_at})
        needs, blocked = classify(s.schema or {}, new_schema, old_set, _cmp_settings(new_set))
        if blocked:
            return _conflict({"blocked": [{"kind": c.kind, "ref": c.ref, "detail": c.detail} for c in blocked]}, 422)
        have = {(a.get("kind"), a.get("ref")) for a in body.acks}
        missing = [c for c in needs if (c.kind, c.ref) not in have]
        if missing:
            return _conflict({"needs_ack": [
                {"kind": c.kind, "ref": c.ref, "detail": c.detail, "affected": await _affected(db, sid, c, total)}
                for c in missing]}, 409)
        new_schema = apply_acks(s.schema or {}, new_schema, body.acks)
    s.title, s.description, s.schema = body.title, body.description, new_schema
    for k in _SETTING_KEYS:
        setattr(s, k, new_set[k])
    s.team_session_id = new_set["team_session_id"]
    s.schema_version = s.schema_version + 1
    await db.commit()
    await db.refresh(s)
    return _out(s)


@router.post("/{sid}/heartbeat", status_code=204)
async def heartbeat(sid: int, request: Request, db: AsyncSession = Depends(get_db),
                    cohort_id: int = Depends(get_current_cohort_id), user: dict = Depends(require_staff)):
    _trashed(await _get(db, cohort_id, sid))
    me = await resolve_current_user_row(db, user)
    pool = getattr(request.app.state, "arq_pool", None)
    if pool is None:
        return Response(status_code=204)
    await pool.set(f"survey_edit:{sid}:{me.id if me else ''}",
                                         (me.display_name if me else user["username"]), ex=30)
    return Response(status_code=204)


# ── 상태 전환 ─────────────────────────────────────────────────────────────────

def _need_status(s, *allowed):
    if s.deleted_at is not None or s.status not in allowed:
        raise HTTPException(400, f"지금 상태({s.status})에서는 할 수 없어요")


@router.post("/{sid}/open")
async def open_(sid: int, request: Request, body: OpenIn = Body(default_factory=OpenIn),
                db: AsyncSession = Depends(get_db), cohort_id: int = Depends(get_current_cohort_id),
                _=Depends(require_staff)):
    s = await _get(db, cohort_id, sid, for_update=True)
    _need_status(s, "DRAFT", "SCHEDULED")
    try:
        warnings = await open_survey(db, s, push=body.push, arq_pool=getattr(request.app.state, "arq_pool", None))
    except SurveyOpenError as e:
        raise HTTPException(400, e.errors)
    await db.commit()
    await db.refresh(s)
    return {**_out(s), "snapshot": s.snapshot, "warnings": warnings}


@router.post("/{sid}/schedule")
async def schedule(sid: int, body: ScheduleIn, db: AsyncSession = Depends(get_db),
                   cohort_id: int = Depends(get_current_cohort_id), _=Depends(require_staff)):
    s = await _get(db, cohort_id, sid, for_update=True)
    _need_status(s, "DRAFT", "SCHEDULED")
    at = _aware(body.opens_at)
    if at <= _now():
        raise HTTPException(400, "시작 시각은 지금보다 뒤여야 해요")
    s.status, s.opens_at = "SCHEDULED", at
    await db.commit()
    await db.refresh(s)
    return _out(s)


@router.post("/{sid}/unschedule")
async def unschedule(sid: int, db: AsyncSession = Depends(get_db),
                     cohort_id: int = Depends(get_current_cohort_id), _=Depends(require_staff)):
    s = await _get(db, cohort_id, sid, for_update=True)
    _need_status(s, "SCHEDULED")
    s.status, s.opens_at = "DRAFT", None
    await db.commit()
    await db.refresh(s)
    return _out(s)


@router.post("/{sid}/pause")
async def pause(sid: int, db: AsyncSession = Depends(get_db),
                cohort_id: int = Depends(get_current_cohort_id), _=Depends(require_staff)):
    s = await _get(db, cohort_id, sid, for_update=True)
    _need_status(s, "OPEN")
    s.status = "PAUSED"
    await db.commit()
    await db.refresh(s)
    return _out(s)


@router.post("/{sid}/close")
async def close(sid: int, db: AsyncSession = Depends(get_db),
                cohort_id: int = Depends(get_current_cohort_id), _=Depends(require_staff)):
    s = await _get(db, cohort_id, sid, for_update=True)
    _need_status(s, "OPEN", "PAUSED")
    s.status, s.closed_at = "CLOSED", _now()
    await db.commit()
    await db.refresh(s)
    return _out(s)


@router.post("/{sid}/reopen")
async def reopen(sid: int, body: ReopenIn = Body(default_factory=ReopenIn), db: AsyncSession = Depends(get_db),
                 cohort_id: int = Depends(get_current_cohort_id), _=Depends(require_staff)):
    s = await _get(db, cohort_id, sid, for_update=True)
    _need_status(s, "CLOSED", "PAUSED")
    if body.closes_at:
        if _aware(body.closes_at) <= _now():
            raise HTTPException(400, "마감 시각은 지금보다 뒤여야 해요")
        s.closes_at = _aware(body.closes_at)
    s.status, s.closed_at = "OPEN", None
    paid = (await db.execute(select(SurveyReward.id).where(
        SurveyReward.survey_id == sid, SurveyReward.cancelled_at.is_(None)).limit(1))).first()
    await db.commit()
    await db.refresh(s)
    return {**_out(s), "warnings": ["상점이 이미 지급됐어요"] if paid else []}


@router.post("/{sid}/guest-uploads")
async def guest_uploads(sid: int, db: AsyncSession = Depends(get_db),
                        cohort_id: int = Depends(get_current_cohort_id), _=Depends(require_staff)):
    s = await _get(db, cohort_id, sid)
    _trashed(s)
    s.guest_uploads_blocked = False
    await db.commit()
    return {"guest_uploads_blocked": False}


@router.post("/{sid}/refresh-snapshot")
async def refresh_snapshot(sid: int, db: AsyncSession = Depends(get_db),
                           cohort_id: int = Depends(get_current_cohort_id), _=Depends(require_staff)):
    s = await _get(db, cohort_id, sid, for_update=True)
    _trashed(s)
    if await _resp_count(db, sid):
        raise HTTPException(400, "응답이 있으면 명단을 다시 불러올 수 없어요")
    s.snapshot = await build_snapshot(db, s)
    await db.commit()
    return {"snapshot": s.snapshot}


@router.delete("/{sid}", status_code=204)
async def delete_survey(sid: int, db: AsyncSession = Depends(get_db),
                        cohort_id: int = Depends(get_current_cohort_id), _=Depends(require_staff)):
    s = await _get(db, cohort_id, sid)
    if await _resp_count(db, sid) == 0:
        await db.delete(s)
    else:
        s.deleted_at = _now()
    await db.commit()
    return Response(status_code=204)


@router.post("/{sid}/restore")
async def restore(sid: int, db: AsyncSession = Depends(get_db),
                  cohort_id: int = Depends(get_current_cohort_id), _=Depends(require_staff)):
    s = await _get(db, cohort_id, sid)
    s.deleted_at = None
    await db.commit()
    await db.refresh(s)
    return _out(s)
