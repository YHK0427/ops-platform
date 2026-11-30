"""설문 응답자 API — 목록·조회·제출·파일 (설계 3.2, 6)."""
import json
import os
import uuid
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import JSONResponse
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.deps import get_db, get_respondent
from app.models import Member, Survey, SurveyFile, SurveyParticipation, SurveyResponse, Team, User
from app.services.portal_excuse import sniff_type
from app.services.survey_access import VISIBLE as _VISIBLE, in_audience as _in_audience, rid as _rid, view_rng
from app.services.survey_answers import AnswerError, clean_answers, unseen_changes
from app.services.survey_guard import check_disk
from app.services.survey_identity import anon_key, kst_midnight
from app.services.survey_roster import candidates_for, team_of
from app.services.survey_schema import find_question, iter_questions, respondent_view

router = APIRouter(prefix="/surveys/me", tags=["surveys-me"])

_DIR = "/app/files/uploads/survey"
_BLOCKED_EXT = {".exe", ".bat", ".cmd", ".msi", ".sh", ".ps1", ".apk", ".dll", ".js", ".vbs", ".scr", ".com", ".jar",
                ".hta", ".pif", ".cpl", ".wsf", ".lnk", ".reg", ".msp", ".jse"}
_IMG = ("image/png", "image/jpeg", "image/gif", "image/webp")


def _now():
    return datetime.now(timezone.utc)


def _is_open(s) -> bool:
    return s.status == "OPEN" and not (s.closes_at and s.closes_at <= _now())


def _need_open(s) -> None:
    if not _is_open(s):  # 멈춤은 마감이 아니다 (명세 7장) — 화면 본문 "잠시 멈췄어요" 와 같은 말로
        raise HTTPException(409, "잠시 멈춘 설문이에요. 다시 열리면 이어서 낼 수 있어요" if s.status == "PAUSED" else "마감됐어요")


async def _survey(db, ctx, sid, *, lock=False) -> Survey:
    q = select(Survey).where(Survey.id == sid, Survey.cohort_id == ctx.cohort_id, Survey.deleted_at.is_(None),
                             Survey.status.in_(_VISIBLE))
    s = (await db.execute(q.with_for_update() if lock else q)).scalar_one_or_none()
    if s is None:
        raise HTTPException(404, "설문을 찾을 수 없어요")
    if not _in_audience(s, ctx):
        raise HTTPException(403, "이 설문의 대상이 아니에요")
    ctx.team_id = team_of(s.snapshot or {}, ctx.member_id) if ctx.kind == "MEMBER" else None
    return s


def _akey(s, ctx):
    return anon_key(s.id, ctx.kind, _rid(ctx))


async def _my_response(db, s, ctx):
    if s.anonymity == "ANON_STRICT":
        return None
    if s.anonymity == "ANON":
        cond = SurveyResponse.anon_key == _akey(s, ctx)
    elif ctx.kind == "GUEST":
        cond = SurveyResponse.guest_token_hash == ctx.guest_hash
    else:
        cond = (SurveyResponse.member_id if ctx.kind == "MEMBER" else SurveyResponse.user_id) == _rid(ctx)
    return (await db.execute(select(SurveyResponse).where(SurveyResponse.survey_id == s.id, cond))).scalar_one_or_none()


def _part_col(ctx):
    return SurveyParticipation.member_id if ctx.kind == "MEMBER" else SurveyParticipation.user_id


async def _participated(db, s, ctx) -> bool:
    if ctx.kind == "GUEST":  # 완전 익명 + 계정 없음: 식별값이 없어 '냈는지' 확인 불가 (설계상 1인 1회 미적용)
        return False
    return (await db.execute(select(SurveyParticipation.id).where(
        SurveyParticipation.survey_id == s.id, _part_col(ctx) == _rid(ctx)))).first() is not None


async def _answered_ids(db, ctx, surveys) -> set:
    done = set()
    named = [s.id for s in surveys if s.anonymity == "NAMED"]
    if named:
        col = SurveyResponse.member_id if ctx.kind == "MEMBER" else SurveyResponse.user_id
        done |= set((await db.execute(select(SurveyResponse.survey_id).where(
            SurveyResponse.survey_id.in_(named), col == _rid(ctx)))).scalars())
    anon = {_akey(s, ctx): s.id for s in surveys if s.anonymity == "ANON"}
    if anon:
        done |= {anon[k] for k in (await db.execute(select(SurveyResponse.anon_key).where(
            SurveyResponse.anon_key.in_(list(anon))))).scalars()}
    strict = [s.id for s in surveys if s.anonymity == "ANON_STRICT"]
    if strict:
        done |= set((await db.execute(select(SurveyParticipation.survey_id).where(
            SurveyParticipation.survey_id.in_(strict), _part_col(ctx) == _rid(ctx)))).scalars())
    return done


# ── 목록 ─────────────────────────────────────────────────────────────────────

@router.get("")
async def my_surveys(db: AsyncSession = Depends(get_db), ctx=Depends(get_respondent)):
    rows = (await db.execute(select(Survey).where(
        Survey.cohort_id == ctx.cohort_id, Survey.deleted_at.is_(None), Survey.status.in_(_VISIBLE),
        Survey.snapshot.is_not(None)).order_by(Survey.id.desc()))).scalars().all()
    rows = [s for s in rows if _in_audience(s, ctx)]
    done = await _answered_ids(db, ctx, rows)
    # 팀별 설문이면 내 팀 이름 (목록 칩)
    my_team = {s.id: team_of(s.snapshot or {}, ctx.member_id) for s in rows if ctx.kind == "MEMBER" and s.team_session_id}
    tids = {t for t in my_team.values() if t}
    tname = dict((await db.execute(select(Team.id, Team.name).where(Team.id.in_(tids)))).all()) if tids else {}
    out = {"pending": [], "answered": [], "missed": []}
    for s in rows:
        item = {"id": s.id, "title": s.title, "status": s.status, "closes_at": s.closes_at, "answered": s.id in done,
                "anonymity": s.anonymity, "allow_edit": s.allow_edit, "team": tname.get(my_team.get(s.id)),
                "question_count": sum(1 for _, q in iter_questions(s.schema or {})
                                      if not q.get("hidden") and q.get("type") != "info")}
        if s.id in done:
            out["answered"].append(item)
        elif s.status == "CLOSED" or (s.status == "OPEN" and not _is_open(s)):
            out["missed"].append(item)
        else:
            out["pending"].append(item)
    live = [i for i in out["pending"] if i["status"] == "OPEN"]  # 멈춤(PAUSED)은 배너 개수에서 뺀다
    out["pending_count"] = len(live)
    out["nearest_close"] = min((i["closes_at"] for i in live if i["closes_at"]), default=None)
    return JSONResponse(json.loads(json.dumps(out, default=str)))


# ── 조회 ─────────────────────────────────────────────────────────────────────

async def _candidate_names(db, s, ctx) -> dict:
    """people/rank(사람) 질문별 후보 [{id, name}] — 비활성 멤버·운영진 제외."""
    snap, out = s.snapshot or {}, {}
    if ctx.kind == "GUEST":  # 사람 고르기 질문이 있는 설문은 ANYONE 으로 저장 불가
        return out
    for _, q in iter_questions(s.schema or {}):
        if q.get("hidden") or q["id"] not in (snap.get("candidates") or {}):
            continue
        ids = candidates_for(snap, q, ctx)
        cfg = q.get("config") or {}
        src = cfg if q.get("type") == "people" else (cfg.get("people_source") or {})
        if src.get("source") == "STAFF":
            rows = (await db.execute(select(User.id, User.display_name).where(
                User.id.in_(ids), User.is_active.is_(True)))).all()
        else:
            rows = (await db.execute(select(Member.id, Member.name).where(
                Member.id.in_(ids), Member.is_active.is_(True)))).all()
        names = dict(rows)
        out[q["id"]] = [{"id": i, "name": names[i]} for i in ids if i in names]
    return out


@router.get("/{sid}")
async def get_my_survey(sid: int, db: AsyncSession = Depends(get_db), ctx=Depends(get_respondent)):
    s = await _survey(db, ctx, sid)
    d = {"id": s.id, "title": s.title, "description": s.description, "status": s.status, "closes_at": s.closes_at,
         "anonymity": s.anonymity, "allow_edit": s.allow_edit, "show_progress": s.show_progress,
         "confirm_message": s.confirm_message, "schema_version": s.schema_version, "can_submit": _is_open(s),
         "schema": respondent_view(s.schema, s.shuffle_questions, view_rng(s, f"{ctx.kind}:{_rid(ctx)}")),
         "candidates": await _candidate_names(db, s, ctx), "team": None}
    tid = team_of(s.snapshot or {}, ctx.member_id) if ctx.kind == "MEMBER" and s.team_session_id else None
    if tid:
        d["team"] = (await db.execute(select(Team.name).where(Team.id == tid))).scalar()
    if s.anonymity != "NAMED" and ctx.preview:  # 운영진 미리보기로 익명 응답자의 답을 엿보지 못하게
        d["submitted"], d["my_response"] = None, None
    elif s.anonymity == "ANON_STRICT":  # 내 답은 찾을 수 없다 — 냈는지만
        d["submitted"], d["my_response"] = await _participated(db, s, ctx), None
    else:
        r = await _my_response(db, s, ctx)
        d["submitted"] = r is not None
        d["my_response"] = None if r is None else {
            "answers": r.answers, "submitted_at": r.submitted_at, "updated_at": r.updated_at,
            "edit_count": r.edit_count}
    return JSONResponse(json.loads(json.dumps(d, default=str)))


# ── 제출 ─────────────────────────────────────────────────────────────────────

@router.put("/{sid}/response")
async def submit(sid: int, body: dict, db: AsyncSession = Depends(get_db), ctx=Depends(get_respondent)):
    s = await _survey(db, ctx, sid, lock=True)  # survey 행 잠금 → 정원·중복 제출 직렬화
    return await save_response(db, s, body, ctx)


async def save_response(db, s, body, ctx):
    """제출 저장 본체 — 기수원·운영진 라우터와 공개(계정 없음) 라우터가 함께 쓴다."""
    guest = ctx.kind == "GUEST"
    if guest and s.anonymity == "NAMED" and not (ctx.guest_name or "").strip():
        return JSONResponse({"missing": [], "invalid": {"guest_name": "이름을 입력해 주세요."}}, status_code=422)
    _need_open(s)
    if s.anonymity == "ANON_STRICT" and await _participated(db, s, ctx):
        raise HTTPException(409, "완전 익명은 수정할 수 없어요")
    # 한 사람 한 번 끔 = 계정 없는 사람은 낼 때마다 새 응답 (기기 연결 값을 안 남겨 유니크에 안 걸린다). 로그인은 그대로 1회.
    multi = guest and not s.one_per_person
    existing = None if multi else await _my_response(db, s, ctx)
    if existing is not None and not s.allow_edit:
        raise HTTPException(409, "이미 제출했어요. 수정할 수 없어요")
    full = False  # 이 제출로 선착순 N명이 차면 같은 트랜잭션(설문 행 잠금 안)에서 마감
    if existing is None and s.max_responses is not None:
        n = (await db.execute(select(func.count()).select_from(SurveyResponse)
                              .where(SurveyResponse.survey_id == s.id))).scalar()
        if n >= s.max_responses:
            raise HTTPException(409, "마감됐어요")
        full = n + 1 >= s.max_responses

    # 응답 중 운영진이 고쳤으면 (응답자가 본 버전과 다름) 못 본 질문·버려질 답을 알려 다시 확인받는다.
    # 옛 화면(버전을 안 보냄)은 그대로 받는다.
    seen_v = body.get("schema_version")
    if isinstance(seen_v, int) and seen_v != s.schema_version and isinstance(body.get("seen"), list):
        ch = unseen_changes(s.schema or {}, body.get("answers"), body["seen"])
        if ch["added"] or ch["removed"]:
            return JSONResponse({"detail": "설문 내용이 바뀌었어요. 확인하고 다시 내주세요.",
                                 "schema_changed": ch, "schema_version": s.schema_version}, status_code=409)

    cands = {qid: [c["id"] for c in v] for qid, v in (await _candidate_names(db, s, ctx)).items()}
    try:
        answers = clean_answers(s.schema or {}, body.get("answers"), ctx, cands)
    except AnswerError as e:
        return JSONResponse({"missing": e.missing, "invalid": e.invalid}, status_code=422)

    named = s.anonymity == "NAMED"
    pairs = [(qid, uuid.UUID(i)) for qid, v in answers.items() if isinstance(v, dict) for i in v.get("file_ids", [])]
    file_ids = {i for _, i in pairs}
    files = []
    if file_ids:
        owner = _akey(s, ctx)
        found = (await db.execute(select(SurveyFile).where(
            SurveyFile.id.in_(file_ids), SurveyFile.survey_id == s.id))).scalars().all()
        mine = (lambda f: f.guest_token_hash == ctx.guest_hash) if guest else (
            lambda f: (f.uploaded_by_kind, f.uploaded_by_id) == (ctx.kind, _rid(ctx)))
        files = [f for f in found if f.response_id in (None, getattr(existing, "id", None)) and (
            mine(f) if named else
            (f.guest_token_hash == owner or f.response_id is not None))]
        # ponytail: 익명 설문은 연결된 파일의 주인을 지우므로 재제출 때 기존 파일은 response_id 로만 확인
        qof = {f.id: f.question_id for f in files}
        if len(files) != len(file_ids) or len(pairs) != len(file_ids) or any(qof[i] != qid for qid, i in pairs):
            return JSONResponse({"missing": [], "invalid": {"_": "올린 파일을 찾을 수 없어요."}}, status_code=422)

    now = _now()
    if existing is not None:
        r = existing
        r.answers, r.schema_version, r.team_id = answers, s.schema_version, ctx.team_id
        r.updated_at, r.edit_count = now, (r.edit_count or 0) + 1
        if guest and named:
            r.guest_name = ctx.guest_name.strip()[:50]
    else:
        r = SurveyResponse(survey_id=s.id, respondent_kind=ctx.kind, answers=answers,
                           schema_version=s.schema_version, team_id=ctx.team_id)
        if guest and named:
            r.guest_token_hash, r.guest_name, r.ip = None if multi else ctx.guest_hash, ctx.guest_name.strip()[:50], ctx.ip
        elif named:
            r.member_id, r.user_id = ctx.member_id, ctx.user_id
        elif s.anonymity == "ANON":
            r.anon_key = None if multi else _akey(s, ctx)
        else:  # 완전 익명: 식별값·시각·수정 기록 없음, 날짜만
            r.submitted_at = kst_midnight(now)
            if not guest:
                # 날짜는 한국 날짜로 — DB 기본값 current_date 는 UTC 라 새벽 0~9시 제출이 하루 전이 된다
                db.add(SurveyParticipation(survey_id=s.id, respondent_kind=ctx.kind,
                                           member_id=ctx.member_id, user_id=ctx.user_id,
                                           submitted_date=r.submitted_at.date()))
        db.add(r)
    if full:
        s.status, s.closed_at = "CLOSED", now
    await db.flush()
    for f in files:
        f.response_id = r.id
        if s.anonymity == "ANON_STRICT":
            f.created_at = kst_midnight(now)
        if not named:
            f.guest_token_hash = f.uploaded_by_id = None  # 올린 사람 연결 제거
    await db.commit()
    if s.anonymity == "ANON_STRICT":
        blur_mtime([f.stored_name for f in files], now)
    return {"ok": True, "confirm_message": s.confirm_message}


# ── 파일 ─────────────────────────────────────────────────────────────────────

def blur_mtime(stored_names, when):
    """완전 익명 파일의 디스크 시각도 한국 날짜 0시로 — 파일 시각으로 제출 순서를 맞추지 못하게."""
    ts = kst_midnight(when).timestamp()
    for n in stored_names:
        try:
            os.utime(os.path.join(_DIR, n), (ts, ts))
        except OSError:
            pass


@router.post("/{sid}/files", status_code=201)
async def upload_file(sid: int, request: Request, question_id: str = Form(...), file: UploadFile = File(...),
                      db: AsyncSession = Depends(get_db), ctx=Depends(get_respondent)):
    s = await _survey(db, ctx, sid)
    return await store_upload(db, s, ctx, request, question_id, file)


async def store_upload(db, s, ctx, request, question_id, file):
    """파일 저장 본체 — 기수원·운영진 라우터와 공개 라우터가 함께 쓴다."""
    _need_open(s)
    check_disk()
    if (s.anonymity == "ANON_STRICT" and await _participated(db, s, ctx)) or (
            not s.allow_edit and await _my_response(db, s, ctx)):
        raise HTTPException(409, "이미 제출했어요")
    q = find_question(s.schema or {}, question_id)
    if not q or q.get("type") != "file" or q.get("hidden"):
        raise HTTPException(422, "파일을 올릴 수 없는 질문이에요")
    cfg = q.get("config") or {}
    limit = min(int(cfg.get("max_mb") or 50), 50) * 1024 * 1024
    accept = cfg.get("accept") or "ANY"
    if int(request.headers.get("content-length") or 0) > limit + 64 * 1024:
        raise HTTPException(413, f"파일은 {limit // 1024 // 1024}MB 이하만 가능해요")
    ext = os.path.splitext(file.filename or "")[1].lower()
    if len(ext) > 8 or not ext[1:].isalnum():
        ext = ""
    if ext in _BLOCKED_EXT:
        raise HTTPException(400, "올릴 수 없는 파일 형식이에요")

    fid = uuid.uuid4()
    os.makedirs(_DIR, exist_ok=True)
    path = os.path.join(_DIR, fid.hex + ext)
    size, ctype = 0, "application/octet-stream"
    try:
        with open(path, "wb") as out:
            while chunk := await file.read(1024 * 1024):
                if size == 0:
                    ctype = sniff_type(chunk) or ("application/pdf" if chunk.startswith(b"%PDF") else ctype)
                    if (accept == "IMAGE" and ctype not in _IMG) or (accept == "PDF" and ctype != "application/pdf"):
                        raise HTTPException(400, "이미지만 올릴 수 있어요" if accept == "IMAGE" else "PDF만 올릴 수 있어요")
                size += len(chunk)
                if size > limit:
                    raise HTTPException(413, f"파일은 {limit // 1024 // 1024}MB 이하만 가능해요")
                out.write(chunk)
        if size == 0:
            raise HTTPException(400, "빈 파일이에요")
    except BaseException:
        if os.path.exists(path):
            os.remove(path)
        raise
    name = (file.filename or "파일").replace("\r", " ").replace("\n", " ").strip()[:255] or "파일"
    anon = s.anonymity != "NAMED"  # 익명 설문은 올린 사람 id 대신 HMAC 키로만 소유 확인
    db.add(SurveyFile(id=fid, survey_id=s.id, question_id=question_id, stored_name=fid.hex + ext, original_name=name,
                      content_type=ctype, size=size, uploaded_by_kind=ctx.kind,
                      uploaded_by_id=None if anon or ctx.kind == "GUEST" else _rid(ctx),
                      guest_token_hash=_akey(s, ctx) if anon else (ctx.guest_hash if ctx.kind == "GUEST" else None)))
    await db.commit()
    return {"id": str(fid), "name": name, "size": size}
