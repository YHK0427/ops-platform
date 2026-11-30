"""설문 운영진 API — 만들기·저장·상태 (설계 3.1)."""
import copy
import io
import hashlib
import json
import os
import random
import secrets
import uuid
from datetime import datetime, timezone
from types import SimpleNamespace
from email.utils import formatdate
from typing import Optional
from urllib.parse import quote
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Body, Depends, HTTPException, Request, Response
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.deps import get_current_cohort_id, get_db, require_staff, require_staff_or_viewer, resolve_current_user_row
from app.models import (Announcement, Ledger, Member, PushSubscription, Session, Survey, SurveyFile, SurveyParticipation,
                        SurveyResponse, SurveyReward, Team, TeamBuildingBoard, User)
from app.schemas.survey import SurveyCreate, SurveyOut, SurveySave, SurveySettings
from app.services.merit import apply_merit, revert_ledger
from app.services.survey_diff import apply_acks, classify
from app.routers.surveys_me import _DIR as _FILE_DIR, blur_mtime
from app.services.survey_guard import reset_survey_counters
from app.services.survey_identity import anon_key, kst_midnight
from app.services.survey_results import aggregate, reward_preview
from app.services.survey_presets import PRESETS
from app.services.survey_roster import board_teams, build_snapshot, team_names
from app.services.survey_schema import iter_questions, validate_schema

router = APIRouter(prefix="/surveys/manage", tags=["surveys-manage"])

_SETTING_KEYS = [k for k in SurveySettings.model_fields if k not in ("opens_at", "team_session_id")]
_AUDIENCES = {"MEMBERS_STAFF", "MEMBERS", "ANYONE", "SELECTED"}
_KST = ZoneInfo("Asia/Seoul")
_ANON_RANK = {"NAMED": 0, "ANON": 1, "ANON_STRICT": 2}


class SurveyOpenError(Exception):
    def __init__(self, errors: list[str]):
        self.errors = errors


class OpenIn(BaseModel):
    push: bool = False


class ScheduleIn(BaseModel):
    opens_at: datetime
    push: bool = False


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


def _team_based(s) -> bool:
    """같은 팀원 질문이 있는 팀별 설문 (세션이든 팀빌딩 보드든)."""
    return bool((s.snapshot or {}).get("teams")) or any(
        ((q.get("config") or {}) if q.get("type") == "people" else ((q.get("config") or {}).get("people_source") or {})).get("source") == "SAME_TEAM"
        for _, q in iter_questions(s.schema or {}))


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


def _picked(answers, ref) -> bool:
    """ref "qid" = 그 질문에 답함, "qid/oid" = 그 선택지를 고름 (단일·드롭다운 option, 복수 options, 순위 order — 정확히 같은 ID)."""
    qid, _, oid = ref.partition("/")
    v = (answers or {}).get(qid)
    if v in (None, "", [], {}):
        return False
    if not oid:
        return True
    return isinstance(v, dict) and (v.get("option") == oid or oid in (v.get("options") or [])
                                    or oid in (v.get("order") or []))


async def _affected(db, s: Survey, change, total, new_set, new_schema) -> int:
    """확인 창에 보일 인원. 지우기·개수 줄이기 = 그 질문/선택지에 답한 수, 필수로 = 이미 낸 수,
    마감 앞당기기 = 아직 안 낸 수, 대상 줄이기 = 빠지는 사람 수(이름은 detail["dropped"])."""
    if change.kind in ("question_removed", "count_reduced", "option_removed"):
        rows = (await db.execute(select(SurveyResponse.answers).where(SurveyResponse.survey_id == s.id))).scalars().all()
        return sum(_picked(a, change.ref) for a in rows)
    if change.kind == "closes_earlier":
        return len(await _nonrespondents(db, s, await _responses(db, s.id)))
    if change.kind == "audience_reduced":
        old = (s.snapshot or {}).get("audience") or {}
        new = (await build_snapshot(db, SimpleNamespace(
            cohort_id=s.cohort_id, schema=new_schema, audience=new_set["audience"],
            audience_member_ids=new_set.get("audience_member_ids"), audience_user_ids=new_set.get("audience_user_ids"))))["audience"]
        mm = sorted(set(old.get("member_ids") or []) - set(new["member_ids"]))
        uu = sorted(set(old.get("user_ids") or []) - set(new["user_ids"]))
        names = list((await db.execute(select(Member.name).where(Member.id.in_(mm)))).scalars().all()) if mm else []
        names += list((await db.execute(select(User.display_name).where(User.id.in_(uu)))).scalars().all()) if uu else []
        change.detail["dropped"] = names[:10]
        return len(mm) + len(uu)
    return total


async def push_reselect(db, s: Survey, refs: list[str], arq_pool) -> int:
    """선택지를 지우거나 바꾼 뒤 — 그걸 고른 사람에게 "다시 골라주세요". 보낸 구독 수.
    실명은 응답 행에서, 익명은 대상 쪽에서 anon_key 를 계산해 맞춘다 (_nonrespondents 와 같은 방식). 완전 익명은 못 찾는다."""
    if not refs or arq_pool is None or s.anonymity == "ANON_STRICT" or not s.allow_edit:
        return 0
    rows = [r for r in await _responses(db, s.id) if any(_picked(r.answers, ref) for ref in refs)]
    if s.anonymity == "NAMED":
        mids = {r.member_id for r in rows if r.member_id}
        uids = {r.user_id for r in rows if r.user_id}
    else:
        keys = {r.anon_key for r in rows if r.anon_key}
        aud = (s.snapshot or {}).get("audience") or {}
        mids = {m for m in aud.get("member_ids") or [] if anon_key(s.id, "MEMBER", m) in keys}
        uids = {u for u in aud.get("user_ids") or [] if anon_key(s.id, "USER", u) in keys}
    conds = ([PushSubscription.member_id.in_(mids)] if mids else []) + ([PushSubscription.user_id.in_(uids)] if uids else [])
    if not conds:
        return 0
    ids = list((await db.execute(select(PushSubscription.id).where(or_(*conds)))).scalars().all())
    if ids:
        await arq_pool.enqueue_job("task_send_push", payload={
            "title": f"설문 선택지가 바뀌었어요 — {s.title}", "body": "다시 확인해 주세요",
            "url": f"/member/surveys/{s.id}", "tag": f"survey-{s.id}-reselect"}, subscription_ids=ids)
    return len(ids)


# ── open (cron 도 부른다) ─────────────────────────────────────────────────────

def _people_cfgs(schema):
    """사람 고르기 질문 (지운·숨긴 질문은 뺀다 — 응답자에게 안 보인다)."""
    for _, q in iter_questions(schema or {}):
        if q.get("hidden"):
            continue
        cfg = q.get("config") or {}
        if q.get("type") == "people":
            yield q, cfg, cfg.get("count")
        elif q.get("type") == "rank" and isinstance(cfg.get("people_source"), dict):
            yield q, cfg["people_source"], cfg.get("top_n")


async def _validate_open(db, survey, *, title=True, only=None) -> list[str]:
    """only = 사람 출처를 검사할 질문 ID (None = 전부). 시작된 설문 저장은 새 질문만 —
    시작 뒤 고른 사람이 비활성되거나 팀·세션이 지워져도 기존 질문 때문에 저장이 영영 막히지 않게."""
    errs = []
    if title and not (survey.title or "").strip():
        errs.append("제목을 입력해주세요.")
    # 시작·예약 때만 (title=True) — 시작된 설문 자동 저장은 질문을 다 지웠다 새로 넣는 중일 수 있다
    if title and not any(not q.get("hidden") and q.get("type") != "info" for _, q in iter_questions(survey.schema or {})):
        errs.append("답할 질문이 없어요. 질문을 하나 이상 넣어주세요. (안내 글은 질문으로 세지 않아요)")
    errs += validate_schema(survey.schema or {})
    if survey.audience not in _AUDIENCES:
        errs.append("대상 값이 올바르지 않아요.")
    elif survey.audience == "SELECTED" and not (survey.audience_member_ids or survey.audience_user_ids):
        errs.append("선택한 대상이 없어요.")
    for q, cfg, _ in _people_cfgs(survey.schema):
        if only is not None and q["id"] not in only:
            continue
        src, sid, name = cfg.get("source"), cfg.get("session_id"), q.get("title") or q.get("id")
        if src == "SAME_TEAM" and cfg.get("board_id"):  # 세션 대신 팀빌딩 보드
            data = (await db.execute(select(TeamBuildingBoard.data).where(
                TeamBuildingBoard.id == cfg["board_id"], TeamBuildingBoard.cohort_id == survey.cohort_id))).scalar()
            if data is None:
                errs.append(f"'{name}': 팀빌딩 보드를 찾을 수 없어요.")
            elif not board_teams(data):
                errs.append(f"'{name}': 팀빌딩 보드에 아직 조 배정이 없어요.")
        elif src == "SAME_TEAM":
            sid = sid or survey.team_session_id
            if not sid:
                errs.append(f"'{name}': 같은 팀원 질문에 세션을 골라주세요.")
            elif not (await db.execute(select(Team.id).join(Session, Session.id == Team.session_id).where(
                    Team.session_id == sid, Session.cohort_id == survey.cohort_id).limit(1))).first():
                errs.append(f"'{name}': 선택한 세션에 팀이 없어요.")
        elif src == "ATTENDEES":
            ok = sid and (await db.execute(select(Session.id).where(
                Session.id == sid, Session.cohort_id == survey.cohort_id))).first()
            if not ok:
                errs.append(f"'{name}': 출석 세션을 찾을 수 없어요.")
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
    warnings, errs = await _check_counts(db, survey, snap)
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


async def _check_counts(db, survey, snap) -> tuple[list[str], list[str]]:
    """snapshot 후보 수 확인 — (경고, 오류). 시작·저장 모두."""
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
                names = await team_names(db, bad)
                warnings.append(f"'{name}': 고를 수 있는 팀원이 없는 팀 — " + ", ".join(names.get(int(t), t) for t in bad)
                                + " (응답 대상에서 빠져요)")
        elif isinstance(n, int) and len(cands) < n + (excl := excl_self if cfg.get("count_mode", "EXACT") != "MAX" else 0):
            errs.append(f"'{name}': 후보가 {len(cands)}명이라 본인을 빼면 {max(len(cands) - 1, 0)}명뿐이에요. {n}명을 고를 수 없어요."
                        if excl else f"'{name}': 후보가 {len(cands)}명뿐이라 {n}명을 고를 수 없어요.")
    return warnings, errs


async def teams_changed(db, s: Survey) -> bool:
    """시작 때 고정한 팀 구성이 지금 세션 팀과 다른가 — 운영진에게 '팀 구성이 바뀌었어요' 안내용."""
    teams = (s.snapshot or {}).get("teams")
    if not teams or s.status not in ("OPEN", "PAUSED", "SCHEDULED") or s.deleted_at:
        return False
    return (await build_snapshot(db, s)).get("teams") != teams


async def refresh_snapshot_of(db, s: Survey, total: int) -> None:
    """시작된 설문의 명단 갱신. 응답 0개 = 통째로 새로. 있으면 대상 명단만 새로 + 새 질문의 후보 추가 —
    이미 받은 표가 엉키지 않게 기존 팀·기존 질문 후보는 그대로 (팀 설문은 대상도 그 팀 그대로)."""
    fresh = await build_snapshot(db, s)
    old = s.snapshot
    if not total or old is None:
        s.snapshot = fresh
        return
    teams = old.get("teams")
    s.snapshot = {"audience": old["audience"] if teams else fresh["audience"], "teams": teams,
                  "candidates": {**fresh["candidates"], **(old.get("candidates") or {})}}


async def _strengthen(db, s: Survey, old: str, new: str) -> list[str]:
    """응답이 있는 설문을 더 익명으로 — 이미 받은 행도 새 규칙대로 바꾼다 (save_survey 트랜잭션, 설문 행 잠금 안).
    →ANON: anon_key 계산 후 사람 ID·이름·IP 삭제. →ANON_STRICT: participations 만들고 식별값·수정 기록 삭제, 시각은 한국 0시.
    완전 익명이 된 파일 이름 목록을 돌려준다 (커밋 뒤 디스크 시각 흐리기)."""
    rows = await _responses(db, s.id)
    if old == "NAMED":
        who = {r.id: (r.respondent_kind, r.member_id if r.respondent_kind == "MEMBER" else
                      r.user_id if r.respondent_kind == "USER" else r.guest_token_hash) for r in rows}
    else:  # ANON → 사람은 anon_key 로만 — 이 기수 사람 전부의 키를 계산해 맞춘다 (_nonrespondents 와 같은 방식)
        mids = (await db.execute(select(Member.id).where(Member.cohort_id == s.cohort_id))).scalars().all()
        uids = (await db.execute(select(User.id).where(User.cohort_id == s.cohort_id))).scalars().all()
        rev = {anon_key(s.id, "MEMBER", m): ("MEMBER", m) for m in mids} | {
            anon_key(s.id, "USER", u): ("USER", u) for u in uids}
        who = {r.id: rev.get(r.anon_key) for r in rows}
    random.shuffle(rows)  # 참여 기록 id 순서가 응답 id 순서와 짝지어지지 않게
    for r in rows:
        k = who.get(r.id)
        if new == "ANON":
            r.anon_key = anon_key(s.id, *k) if k and k[1] is not None else None
        else:
            if k and k[0] in ("MEMBER", "USER") and k[1] is not None:  # 계정 없는 사람은 원래도 참여 기록 없음
                db.add(SurveyParticipation(survey_id=s.id, respondent_kind=k[0],
                                           member_id=k[1] if k[0] == "MEMBER" else None,
                                           user_id=k[1] if k[0] == "USER" else None,
                                           submitted_date=kst_midnight(r.submitted_at or _now()).date()))
            r.anon_key = r.updated_at = r.edit_count = None
            r.submitted_at = kst_midnight(r.submitted_at or _now())
        r.member_id = r.user_id = r.guest_token_hash = r.guest_name = r.ip = None
    strict = []
    for f in (await db.execute(select(SurveyFile).where(SurveyFile.survey_id == s.id))).scalars().all():
        if f.response_id is not None:
            f.uploaded_by_id = f.guest_token_hash = None
            if new == "ANON_STRICT":
                f.created_at = kst_midnight(f.created_at or _now())
                strict.append((f.stored_name, f.created_at))
        elif old == "NAMED":  # 아직 안 낸 업로드 — 익명 소유 키로 바꿔야 제출 때 내 파일로 인정된다
            rid_ = f.guest_token_hash if f.uploaded_by_kind == "GUEST" else f.uploaded_by_id
            f.guest_token_hash = anon_key(s.id, f.uploaded_by_kind, rid_) if rid_ is not None else None
            f.uploaded_by_id = None
    await db.flush()
    return strict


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
                    "anonymity": r.anonymity, "team_based": _team_based(r),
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
             response_count=await _resp_count(db, sid), teams_changed=await teams_changed(db, s),
             editors=await _editors(request, sid, f"survey_edit:{sid}:{me.id if me else ''}"))
    return json.loads(json.dumps(d, default=str))


@router.put("/{sid}")
async def save_survey(sid: int, body: SurveySave, request: Request, db: AsyncSession = Depends(get_db),
                      cohort_id: int = Depends(get_current_cohort_id), _=Depends(require_staff)):
    s = await _get(db, cohort_id, sid, for_update=True)
    if body.base_version != s.schema_version:
        return _conflict({"detail": "다른 운영진이 먼저 저장했어요", "version": s.schema_version}, 409)
    new_schema = copy.deepcopy(body.schema_)
    new_set = body.settings.model_dump()
    new_set["team_session_id"] = _same_team_sid(new_schema)
    if new_set["audience"] == "ANYONE" and next(_people_cfgs(new_schema), None):
        raise HTTPException(400, "기수원 이름이 밖에 보여서 로그인한 사람만 받을 수 있어요")
    _trashed(s)
    for _, q in iter_questions(new_schema):  # 다른 기수 팀빌딩 보드는 못 쓴다
        src = (q.get("config") or {}) if q.get("type") == "people" else ((q.get("config") or {}).get("people_source") or {})
        bid = src.get("board_id") if isinstance(src, dict) else None
        if bid and not (await db.execute(select(TeamBuildingBoard.id).where(
                TeamBuildingBoard.id == bid, TeamBuildingBoard.cohort_id == cohort_id))).first():
            raise HTTPException(400, "다른 기수의 팀빌딩 보드는 쓸 수 없어요")
    if new_set["team_session_id"] and not (await db.execute(select(Session.id).where(
            Session.id == new_set["team_session_id"], Session.cohort_id == cohort_id))).first():
        raise HTTPException(400, "다른 기수의 세션은 쓸 수 없어요")
    if new_set["closes_at"]:
        new_set["closes_at"] = _aware(new_set["closes_at"])
    total = await _resp_count(db, sid)
    if total:
        old_set = _cmp_settings({**{k: getattr(s, k) for k in _SETTING_KEYS}, "team_session_id": s.team_session_id,
                                 "closes_at": s.closes_at})
        rows = (await db.execute(select(SurveyResponse.answers).where(SurveyResponse.survey_id == sid))).scalars().all()
        answered = {qid for a in rows for qid in (a or {}) if _picked(a, qid)}
        needs, blocked = classify(s.schema or {}, new_schema, old_set, _cmp_settings(new_set), answered)
        if blocked:
            return _conflict({"blocked": [{"kind": c.kind, "ref": c.ref, "detail": c.detail} for c in blocked]}, 422)
        have = {(a.get("kind"), a.get("ref")) for a in body.acks}
        missing = [c for c in needs if (c.kind, c.ref) not in have]
        if missing:
            return _conflict({"needs_ack": [
                {"kind": c.kind, "ref": c.ref, "detail": c.detail, "affected": await _affected(db, s, c, total, new_set, new_schema)}
                for c in missing]}, 409)
        new_schema = apply_acks(s.schema or {}, new_schema, body.acks, answered)
    # "다시 골라주세요" 는 이번 저장에서 확인한 선택지 삭제 · 이름이 바뀐 선택지만
    acked = {a.get("ref") for a in body.acks if a.get("kind") == "option_removed"}
    old_l, new_l = _labels(s.schema), _labels(new_schema)
    renamed = {r for r, lab in new_l.items() if r in old_l and old_l[r] != lab}
    reselect = [r for r in body.notify_reselect if r in acked | renamed]
    old_anon, old_close = s.anonymity, s.closes_at
    known = set((s.snapshot or {}).get("candidates") or {}) if s.snapshot is not None else {
        q["id"] for _, q in iter_questions(s.schema or {})}
    s.title, s.description, s.schema = body.title, body.description, new_schema
    for k in _SETTING_KEYS:
        setattr(s, k, new_set[k])
    s.team_session_id = new_set["team_session_id"]
    s.schema_version = s.schema_version + 1
    if s.status != "DRAFT":  # 시작·예약된 설문은 저장도 시작 검사를 통과해야 한다 (응답자 화면이 깨지지 않게)
        errs = await _validate_open(db, s, title=False,
                                    only={q["id"] for _, q in iter_questions(new_schema)} - known)
        if not errs and s.snapshot is not None:
            await refresh_snapshot_of(db, s, total)
            errs = (await _check_counts(db, s, s.snapshot))[1]
        if errs:
            await db.rollback()
            return _conflict({"detail": errs, "errors": errs}, 422)
    if (old_close and _aware(old_close)) != new_set["closes_at"]:
        s.reminded_at = None  # 마감이 바뀌면 마감 임박 알림을 새 마감 기준으로 다시
    strict_files = await _strengthen(db, s, old_anon, s.anonymity) if total and _ANON_RANK[s.anonymity] > _ANON_RANK[old_anon] else []
    await db.commit()
    for name, when in strict_files:
        blur_mtime([name], when)
    await db.refresh(s)
    out = _out(s)
    if total and reselect:
        try:
            out["notified"] = await push_reselect(db, s, reselect, getattr(request.app.state, "arq_pool", None))
        except Exception:  # 알림 실패가 저장을 되돌리면 안 된다
            out["notified"] = 0
    return out


@router.post("/{sid}/questions/{qid}/restore")
async def restore_question(sid: int, qid: str, db: AsyncSession = Depends(get_db),
                           cohort_id: int = Depends(get_current_cohort_id), _=Depends(require_staff)):
    """결과 "지운 질문" 되살리기 — hidden 만 푼다 (답은 원래 보관돼 있다). 저장과 같이 행 잠금 + schema_version+1 이라
    열려 있던 편집기는 다음 저장에서 409(새로 불러오기)를 받고, 옛 schema 로 다시 숨기지 못한다."""
    s = await _get(db, cohort_id, sid, for_update=True)
    _trashed(s)
    schema = copy.deepcopy(s.schema or {})
    q = next((q for _, q in iter_questions(schema) if q.get("id") == qid), None)
    if q is None or not q.get("hidden"):
        raise HTTPException(404, "되살릴 지운 질문이 없어요")
    known = set((s.snapshot or {}).get("candidates") or {}) if s.snapshot is not None else {
        x["id"] for _, x in iter_questions(schema)}
    q["hidden"] = False
    s.schema, s.schema_version = schema, s.schema_version + 1
    if s.status != "DRAFT":  # save_survey 와 같은 검사 — 응답자 화면이 깨지지 않게
        errs = await _validate_open(db, s, title=False, only={qid} - known)
        if not errs and s.snapshot is not None:
            await refresh_snapshot_of(db, s, await _resp_count(db, sid))
            errs = (await _check_counts(db, s, s.snapshot))[1]
        if errs:
            await db.rollback()
            return _conflict({"detail": errs, "errors": errs}, 422)
    await db.commit()
    await db.refresh(s)
    return _out(s)


def _labels(schema) -> dict:
    """{"qid/oid": 선택지 이름}"""
    return {f"{q['id']}/{o.get('id')}": o.get("label") or "" for _, q in iter_questions(schema or {})
            for o in (q.get("config") or {}).get("options") or []}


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
    if s.closes_at and _aware(s.closes_at) <= _now():
        raise HTTPException(400, "마감 시각이 이미 지났어요")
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
    if s.closes_at and _aware(s.closes_at) <= at:
        raise HTTPException(400, "마감이 시작보다 앞이에요")
    errs = await _validate_open(db, s)  # 예약 시각에 cron 이 조용히 실패하지 않게 지금 확인 (후보 수는 시작 때 명단 기준)
    if errs:
        raise HTTPException(400, errs)
    s.status, s.opens_at, s.push_on_open = "SCHEDULED", at, body.push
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
        s.closes_at, s.reminded_at = _aware(body.closes_at), None  # 새 마감 기준으로 임박 알림 다시
    elif "closes_at" in body.model_fields_set:  # null 을 보냄 = 마감 없이
        s.closes_at, s.reminded_at = None, None
    elif s.closes_at and _aware(s.closes_at) <= _now():
        raise HTTPException(400, "마감 시각이 이미 지났어요")
    s.status, s.closed_at = "OPEN", None
    paid = (await db.execute(select(SurveyReward.id).where(
        SurveyReward.survey_id == sid, SurveyReward.cancelled_at.is_(None)).limit(1))).first()
    await db.commit()
    await db.refresh(s)
    return {**_out(s), "warnings": ["상점이 이미 지급됐어요"] if paid else []}


@router.post("/{sid}/guest-uploads")
async def guest_uploads(sid: int, request: Request, db: AsyncSession = Depends(get_db),
                        cohort_id: int = Depends(get_current_cohort_id), _=Depends(require_staff)):
    s = await _get(db, cohort_id, sid)
    _trashed(s)
    s.guest_uploads_blocked = False
    await db.commit()
    await reset_survey_counters(request.app.state.arq_pool, sid)
    return {"guest_uploads_blocked": False}


@router.post("/{sid}/refresh-snapshot")
async def refresh_snapshot(sid: int, db: AsyncSession = Depends(get_db),
                           cohort_id: int = Depends(get_current_cohort_id), _=Depends(require_staff)):
    s = await _get(db, cohort_id, sid, for_update=True)
    _trashed(s)
    if s.status == "DRAFT":
        raise HTTPException(400, "작성 중인 설문은 시작할 때 명단을 불러와요")
    # 응답이 있으면 대상 명단·새 질문 후보만 (받은 표가 엉키지 않게 기존 팀·후보는 그대로)
    total = await _resp_count(db, sid)
    if total and await teams_changed(db, s):  # 명세 10장 — 응답이 있으면 팀 다시 불러오기는 막는다
        raise HTTPException(409, f"응답이 {total}개 있어 팀 구성은 다시 불러올 수 없어요. 받은 표가 엉키지 않게 시작할 때 팀 그대로 가요.")
    await refresh_snapshot_of(db, s, total)
    await db.commit()
    return {"snapshot": s.snapshot}


@router.delete("/{sid}", status_code=204)
async def delete_survey(sid: int, db: AsyncSession = Depends(get_db),
                        cohort_id: int = Depends(get_current_cohort_id), _=Depends(require_staff)):
    s = await _get(db, cohort_id, sid)
    names = []
    # 응답 없으면 바로 삭제 — 올리다 만 파일도 디스크에서 (DB 먼저).
    # 공지에 붙어 있으면 휴지통으로 — 바로 지우면 공지 연결이 SET NULL 로 끊겨 "삭제된 설문" 표시 없이 칸이 사라진다.
    attached = (await db.execute(select(Announcement.id).where(Announcement.survey_id == sid).limit(1))).first()
    if await _resp_count(db, sid) == 0 and not attached:
        names = (await db.execute(select(SurveyFile.stored_name).where(SurveyFile.survey_id == sid))).scalars().all()
        await db.delete(s)
    else:
        s.deleted_at = _now()
    await db.commit()
    for n in names:
        try:
            os.remove(os.path.join(_FILE_DIR, n))
        except OSError:
            pass
    return Response(status_code=204)


@router.post("/{sid}/restore")
async def restore(sid: int, db: AsyncSession = Depends(get_db),
                  cohort_id: int = Depends(get_current_cohort_id), _=Depends(require_staff)):
    s = await _get(db, cohort_id, sid)
    s.deleted_at = None
    await db.commit()
    await db.refresh(s)
    return _out(s)


# ── 결과·응답·엑셀·리마인드·상점 (설계 6~7) ───────────────────────────────────────

class RewardItem(BaseModel):
    question_id: str
    member_ids: list[int] = Field(min_length=1)
    score: int = Field(ge=1, le=100)
    reason: str = Field(min_length=1, max_length=200)


class RewardsIn(BaseModel):
    items: list[RewardItem] = Field(min_length=1)


async def _responses(db, sid, by_time=False) -> list[SurveyResponse]:
    """by_time = 실명 설문의 제출 순서. 익명은 id(UUID) 순 — 시각 순이면 '응답 N' 번호로 누가 냈는지 짐작돼서."""
    order = (SurveyResponse.submitted_at, SurveyResponse.id) if by_time else (SurveyResponse.id,)
    return list((await db.execute(select(SurveyResponse).where(SurveyResponse.survey_id == sid)
                                  .order_by(*order))).scalars().all())


async def _nonrespondents(db, s: Survey, rows) -> list[dict]:
    """안 낸 사람만. 익명은 응답 행에서 사람을 복원하지 않고 대상 쪽에서 anon_key 를 계산해 비교한다."""
    aud = (s.snapshot or {}).get("audience") or {}
    mids, uids = aud.get("member_ids") or [], aud.get("user_ids") or []
    if s.anonymity == "NAMED":
        dm = {r.member_id for r in rows if r.member_id}
        du = {r.user_id for r in rows if r.user_id}
    elif s.anonymity == "ANON":
        keys = {r.anon_key for r in rows if r.anon_key}
        dm = {m for m in mids if anon_key(s.id, "MEMBER", m) in keys}
        du = {u for u in uids if anon_key(s.id, "USER", u) in keys}
    else:
        ps = (await db.execute(select(SurveyParticipation).where(SurveyParticipation.survey_id == s.id))).scalars().all()
        dm, du = {p.member_id for p in ps if p.member_id}, {p.user_id for p in ps if p.user_id}
    mm = [m for m in mids if m not in dm]
    uu = [u for u in uids if u not in du]
    mn = dict((await db.execute(select(Member.id, Member.name).where(Member.id.in_(mm), Member.is_active.is_(True)))).all()) if mm else {}
    un = dict((await db.execute(select(User.id, User.display_name).where(User.id.in_(uu), User.is_active.is_(True)))).all()) if uu else {}
    return ([{"kind": "MEMBER", "id": m, "name": mn[m]} for m in mm if m in mn]  # 비활성은 제외
            + [{"kind": "USER", "id": u, "name": un[u]} for u in uu if u in un])


async def _names(db, cohort_id, rows, with_respondents=True):
    """응답 속 사람 ID -> 이름 (people/rank 답 + 실명이면 응답자)."""
    mids, uids = set(), set()
    for r in rows:
        for v in (r.answers or {}).values():
            if isinstance(v, dict):
                ids = [i for i in (v.get("ids") or []) + (v.get("order") or []) if isinstance(i, int)]
                mids.update(ids)
                uids.update(ids)
    if with_respondents:
        mids |= {r.member_id for r in rows if r.member_id}
        uids |= {r.user_id for r in rows if r.user_id}
    mn = dict((await db.execute(select(Member.id, Member.name).where(Member.id.in_(mids), Member.cohort_id == cohort_id)))
              .all()) if mids else {}
    un = dict((await db.execute(select(User.id, User.display_name).where(User.id.in_(uids), User.cohort_id == cohort_id)))
              .all()) if uids else {}
    return mn, un


def _date(r) -> str:
    return r.submitted_at.astimezone(_KST).date().isoformat() if r.submitted_at else ""


@router.get("/{sid}/results")
async def results(sid: int, db: AsyncSession = Depends(get_db), cohort_id: int = Depends(get_current_cohort_id),
                  _=Depends(require_staff_or_viewer)):
    s = await _get(db, cohort_id, sid)
    rows = await _responses(db, sid)
    resp = [{"answers": r.answers or {}, "team_id": r.team_id} for r in rows]
    mn, un = await _names(db, cohort_id, rows, with_respondents=False)
    snap = s.snapshot or {}
    aud = snap.get("audience") or {}
    tname = await team_names(db, snap.get("teams") or {})
    in_aud = set(aud.get("member_ids") or [])
    teams = [{"id": int(t), "name": tname.get(int(t), t), "member_count": len(in_aud.intersection(ms)),
              "response_count": sum(1 for r in rows if r.team_id == int(t))} for t, ms in (snap.get("teams") or {}).items()]
    # 고를 팀원이 없어 대상에서 빠진 팀(1인 팀 등)은 "0/1" 카드로 보이지 않게 — 이미 받은 응답이 있으면 남긴다
    teams = [t for t in teams if t["member_count"] or t["response_count"]]
    return json.loads(json.dumps({
        "status": s.status, "anonymity": s.anonymity, "closes_at": s.closes_at,
        "response_count": len(rows), "target_count": len(aud.get("member_ids", [])) + len(aud.get("user_ids", [])),
        "questions": aggregate(s.schema or {}, resp, s.anonymity),
        "names": {"members": mn, "users": un},  # 후보 이름표(질문 결과의 사람 ID 용) — 응답자와 무관
        "teams": teams, "nonrespondents": await _nonrespondents(db, s, rows)}, default=str))


@router.get("/{sid}/responses")
async def responses(sid: int, cursor: int = 0, limit: int = 50, db: AsyncSession = Depends(get_db),
                    cohort_id: int = Depends(get_current_cohort_id), _=Depends(require_staff_or_viewer)):
    s = await _get(db, cohort_id, sid)
    limit, cursor = max(1, min(limit, 200)), max(cursor, 0)
    named = s.anonymity == "NAMED"
    order = (SurveyResponse.submitted_at, SurveyResponse.id) if named else (SurveyResponse.id,)  # _responses 와 같은 이유
    rows = list((await db.execute(select(SurveyResponse).where(SurveyResponse.survey_id == sid)
                                  .order_by(*order).offset(cursor).limit(limit + 1))).scalars().all())
    more, rows = len(rows) > limit, rows[:limit]
    mn, un = await _names(db, cohort_id, rows, with_respondents=named)
    out = []
    for i, r in enumerate(rows):
        d = {"id": str(r.id), "label": f"응답 {cursor + i + 1}", "answers": r.answers or {}, "submitted_date": _date(r)}
        if named:  # 익명·완전 익명은 이름·종류·시각·수정 횟수를 아예 담지 않는다
            d.update(kind=r.respondent_kind, member_id=r.member_id, user_id=r.user_id,
                     name=mn.get(r.member_id) or un.get(r.user_id) or r.guest_name or "",
                     submitted_at=r.submitted_at.isoformat() if r.submitted_at else None,
                     edited=bool(r.edit_count))
        out.append(d)
    return {"items": out, "next_cursor": cursor + limit if more else None, "names": {"members": mn, "users": un},
            "files": await _file_names(db, s, rows)}


def _file_ids(answers):
    return [i for v in (answers or {}).values() if isinstance(v, dict) for i in v.get("file_ids") or []]


def _file_label(s, f, n) -> str:
    """익명은 원래 파일 이름(이름·학번이 들어가기 쉽다) 대신 "파일-N.확장자" — N 은 그 답 안의 순서."""
    if s.anonymity == "NAMED":
        return f.original_name
    return f"파일-{n}{os.path.splitext(f.stored_name)[1]}"


async def _file_names(db, s, rows) -> dict:
    """{file_id: {name, size}} — 응답에 붙은 파일만."""
    order = {i: n for r in rows for q, v in (r.answers or {}).items() if isinstance(v, dict)
             for n, i in enumerate(v.get("file_ids") or [], 1)}
    if not order:
        return {}
    fs = (await db.execute(select(SurveyFile).where(SurveyFile.survey_id == s.id, SurveyFile.response_id.is_not(None),
                                                    SurveyFile.id.in_([uuid.UUID(i) for i in order])))).scalars().all()
    return {str(f.id): {"name": _file_label(s, f, order[str(f.id)]), "size": f.size} for f in fs}


@router.get("/{sid}/files/{file_id}")
async def download_file(sid: int, file_id: uuid.UUID, db: AsyncSession = Depends(get_db),
                        cohort_id: int = Depends(get_current_cohort_id), _=Depends(require_staff_or_viewer)):
    s = await _get(db, cohort_id, sid)  # 다른 기수면 404
    f = (await db.execute(select(SurveyFile).where(SurveyFile.id == file_id, SurveyFile.survey_id == sid,
                                                   SurveyFile.response_id.is_not(None)))).scalar_one_or_none()
    r = await db.get(SurveyResponse, f.response_id) if f else None
    path = os.path.join(_FILE_DIR, f.stored_name) if f else ""
    if r is None or str(f.id) not in _file_ids(r.answers) or not os.path.exists(path):
        raise HTTPException(404, "파일을 찾을 수 없어요")
    name = (await _file_names(db, s, [r]))[str(f.id)]["name"]
    headers = {
        "Content-Disposition": "attachment; filename*=UTF-8''" + quote(name),
        "Content-Security-Policy": "default-src 'none'; sandbox",
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, no-store",
    }
    if s.anonymity != "NAMED":  # FileResponse 는 디스크 mtime 으로 Last-Modified·ETag 를 만든다 → 올린 시각이 샌다
        headers["Last-Modified"] = formatdate(kst_midnight(f.created_at or _now()).timestamp(), usegmt=True)
        headers["ETag"] = '"' + hashlib.sha256(f"survey-file:{f.id}".encode()).hexdigest()[:32] + '"'
    return FileResponse(path, media_type=f.content_type, headers=headers)


@router.delete("/{sid}/responses/{rid}", status_code=204)
async def delete_response(sid: int, rid: uuid.UUID, db: AsyncSession = Depends(get_db),
                          cohort_id: int = Depends(get_current_cohort_id), _=Depends(require_staff)):
    _trashed(await _get(db, cohort_id, sid))
    r = (await db.execute(select(SurveyResponse).where(SurveyResponse.id == rid, SurveyResponse.survey_id == sid))).scalar_one_or_none()
    if r is None:
        raise HTTPException(404, "응답을 찾을 수 없어요")
    await db.delete(r)
    await db.commit()
    return Response(status_code=204)


@router.post("/{sid}/remind")
async def remind(sid: int, request: Request, db: AsyncSession = Depends(get_db),
                 cohort_id: int = Depends(get_current_cohort_id), _=Depends(require_staff)):
    s = await _get(db, cohort_id, sid)
    _need_status(s, "OPEN")
    non = await _nonrespondents(db, s, await _responses(db, sid))
    mids = [n["id"] for n in non if n["kind"] == "MEMBER"]
    uids = [n["id"] for n in non if n["kind"] == "USER"]
    conds = ([PushSubscription.member_id.in_(mids)] if mids else []) + ([PushSubscription.user_id.in_(uids)] if uids else [])
    ids = list((await db.execute(select(PushSubscription.id).where(or_(*conds)))).scalars().all()) if conds else []
    pool = getattr(request.app.state, "arq_pool", None)
    if ids and pool is not None:
        await pool.enqueue_job("task_send_push", payload={
            "title": f"설문 마감 전 알림 — {s.title}", "body": "아직 응답하지 않으셨어요",
            "url": f"/member/surveys/{s.id}", "tag": f"survey-remind-{s.id}"}, subscription_ids=ids)
    return {"count": len(non), "devices": len(ids) if pool is not None else 0}


@router.get("/{sid}/export.xlsx")
async def export_xlsx(sid: int, db: AsyncSession = Depends(get_db), cohort_id: int = Depends(get_current_cohort_id),
                      _=Depends(require_staff_or_viewer)):
    from app.services.survey_export import build_workbook

    s = await _get(db, cohort_id, sid)
    rows = await _responses(db, sid, by_time=s.anonymity == "NAMED")  # 엑셀도 제출 순서
    named = s.anonymity == "NAMED"
    mn, un = await _names(db, cohort_id, rows, with_respondents=named)
    tname = await team_names(db, {r.team_id for r in rows} | {int(t) for t in ((s.snapshot or {}).get("teams") or {})})
    wb = build_workbook(
        title=s.title, schema=s.schema or {}, anonymity=s.anonymity, mn=mn, un=un, team_names=tname,
        exported_at=datetime.now(_KST).replace(tzinfo=None),
        rows=[{"name": mn.get(r.member_id) or un.get(r.user_id) or r.guest_name or "", "kind": r.respondent_kind,
               "team_id": r.team_id, "answers": r.answers or {},
               "submitted_at": r.submitted_at.astimezone(_KST) if r.submitted_at else None} for r in rows])
    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)
    return StreamingResponse(buf, media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                             headers={"Content-Disposition": f"attachment; filename=survey-{sid}.xlsx"})


@router.get("/{sid}/rewards/preview")
async def rewards_preview(sid: int, db: AsyncSession = Depends(get_db), cohort_id: int = Depends(get_current_cohort_id),
                          _=Depends(require_staff_or_viewer)):
    s = await _get(db, cohort_id, sid)
    resp = [{"answers": r.answers or {}, "team_id": r.team_id} for r in await _responses(db, sid)]
    items = reward_preview(s.schema or {}, resp, s.snapshot or {})
    ids = {r["member_id"] for it in items for r in it["rows"]}
    mn = dict((await db.execute(select(Member.id, Member.name).where(Member.id.in_(ids)))).all()) if ids else {}
    paid = {r.question_id: r for r in (await db.execute(select(SurveyReward).where(
        SurveyReward.survey_id == sid, SurveyReward.cancelled_at.is_(None)))).scalars().all()}
    for it in items:
        for r in it["rows"]:
            r["name"] = mn.get(r["member_id"], str(r["member_id"]))
        p = paid.get(it["question_id"])
        it["given"] = {"reward_id": p.id, "member_ids": p.member_ids, "score": p.score, "reason": p.reason,
                       "given_at": str(p.given_at)} if p else None
    return {"can_give": s.status == "CLOSED", "items": items}


@router.post("/{sid}/rewards")
async def give_rewards(sid: int, body: RewardsIn, db: AsyncSession = Depends(get_db),
                       cohort_id: int = Depends(get_current_cohort_id), user: dict = Depends(require_staff)):
    s = await _get(db, cohort_id, sid, for_update=True)
    _trashed(s)
    if s.status != "CLOSED":
        raise HTTPException(409, "마감된 설문만 상점을 줄 수 있어요")
    valid = {it["question_id"] for it in reward_preview(s.schema or {}, [], s.snapshot or {})}
    qids = [i.question_id for i in body.items]
    if len(set(qids)) != len(qids) or not set(qids) <= valid:
        raise HTTPException(400, "상점을 줄 수 없는 질문이에요")
    if (await db.execute(select(SurveyReward.id).where(
            SurveyReward.survey_id == sid, SurveyReward.question_id.in_(qids), SurveyReward.cancelled_at.is_(None)).limit(1))).first():
        raise HTTPException(409, "이미 상점을 준 질문이에요")
    want = {m for i in body.items for m in i.member_ids}
    members = {m.id: m for m in (await db.execute(select(Member).where(
        Member.id.in_(want), Member.cohort_id == cohort_id, Member.is_active.is_(True))
        .order_by(Member.id).with_for_update())).scalars().all()}
    if set(members) != want:
        raise HTTPException(400, "이 기수의 활성 기수원이 아닌 대상이 있어요")
    me = await resolve_current_user_row(db, user)
    out = []
    try:
        for it in body.items:
            mids = list(dict.fromkeys(it.member_ids))
            ledgers = [await apply_merit(db, members[m], it.score, it.reason, user["username"], s.team_session_id) for m in mids]
            rw = SurveyReward(survey_id=sid, question_id=it.question_id, ledger_ids=[l.id for l in ledgers], member_ids=mids,
                              score=it.score, reason=it.reason, given_by_user_id=me.id if me else None)
            db.add(rw)
            await db.flush()
            out.append({"reward_id": rw.id, "question_id": it.question_id, "member_ids": mids})
        await db.commit()
    except IntegrityError as e:
        await db.rollback()
        if "uq_survey_reward_active" not in str(e.orig):
            raise
        raise HTTPException(409, "이미 상점을 준 질문이에요")
    return {"given": out}


@router.delete("/{sid}/rewards/{reward_id}")
async def cancel_reward(sid: int, reward_id: int, db: AsyncSession = Depends(get_db),
                        cohort_id: int = Depends(get_current_cohort_id), _=Depends(require_staff)):
    await _get(db, cohort_id, sid)
    rw = (await db.execute(select(SurveyReward).where(SurveyReward.id == reward_id, SurveyReward.survey_id == sid)
                           .with_for_update())).scalar_one_or_none()
    if rw is None:
        raise HTTPException(404, "상점 지급 기록을 찾을 수 없어요")
    if rw.cancelled_at is not None:
        raise HTTPException(409, "이미 취소됐어요")
    for l in (await db.execute(select(Ledger).where(Ledger.id.in_(rw.ledger_ids)))).scalars().all():  # 이미 지운 행은 건너뜀
        await revert_ledger(db, l)
    rw.cancelled_at = _now()
    await db.commit()
    return {"cancelled": reward_id}
