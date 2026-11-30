"""설문 명단 고정(snapshot)과 응답자별 후보 계산."""
from sqlalchemy import select

from app.models import Attendance, Member, Team, TeamBuildingBoard, TeamMember, User
from app.services.survey_answers import RespondentCtx
from app.services.survey_schema import iter_questions

ATTEND_STATUSES = ("PRESENT", "LATE_UNDER10", "LATE_OVER10", "EARLY_LEAVE", "PENDING")


def _people_cfg(q):
    cfg = q.get("config") or {}
    if q.get("type") == "people":
        return cfg
    if q.get("type") == "rank":
        return cfg.get("people_source")
    return None


async def _ids(db, stmt):
    return list((await db.execute(stmt)).scalars().all())


def board_teams(data) -> dict:
    """팀빌딩 보드 배정 → snapshot teams. 팀 id 는 음수 -N (N조) — 세션 팀(teams.id, 양수)과 안 겹치게.
    운영진("u..")·대기("pool")는 뺀다 (세션 팀도 기수원만)."""
    out = {}
    for k, v in ((data or {}).get("assignment") or {}).items():
        if k.startswith("m") and k[1:].isdigit() and isinstance(v, int) and not isinstance(v, bool) and v >= 1:
            out.setdefault(str(-v), []).append(int(k[1:]))
    return {t: sorted(ms) for t, ms in sorted(out.items(), key=lambda x: -int(x[0]))}


async def team_names(db, ids) -> dict:
    """팀 id → 이름. 양수 = 세션 팀(teams 표), 음수 = 팀빌딩 보드 N조."""
    ids = {int(t) for t in ids if t is not None}
    pos = [t for t in ids if t > 0]
    names = dict((await db.execute(select(Team.id, Team.name).where(Team.id.in_(pos)))).all()) if pos else {}
    return {**names, **{t: f"{-t}조" for t in ids if t < 0}}


async def build_snapshot(db, survey) -> dict:
    cohort = survey.cohort_id
    members = lambda: select(Member.id).where(Member.cohort_id == cohort, Member.is_active.is_(True)).order_by(Member.id)
    staff = lambda: select(User.id).where(
        User.cohort_id == cohort, User.is_active.is_(True), User.role != "scoring_only").order_by(User.id)

    async def team_map(session_id):
        rows = (await db.execute(
            select(TeamMember.team_id, TeamMember.member_id)
            .join(Team, Team.id == TeamMember.team_id)
            .where(Team.session_id == session_id).order_by(TeamMember.team_id, TeamMember.member_id))).all()
        out = {}
        for t, m in rows:
            out.setdefault(str(t), []).append(m)
        return out

    cache = {}  # (source, session_id) -> ids
    teams = None
    cands = {}
    for _, q in iter_questions(survey.schema or {}):
        cfg = _people_cfg(q)
        if not cfg:
            continue
        src, sid, bid = cfg.get("source"), cfg.get("session_id"), cfg.get("board_id")
        key = (src, sid, bid)
        if key not in cache:
            if src == "COHORT":
                cache[key] = await _ids(db, members())
            elif src == "STAFF":
                cache[key] = await _ids(db, staff())
            elif src == "ATTENDEES":
                cache[key] = await _ids(db, members().where(Member.id.in_(
                    select(Attendance.member_id).where(Attendance.session_id == sid, Attendance.status.in_(ATTEND_STATUSES)))))
            elif src == "SAME_TEAM":
                if bid:  # 세션이 아직 없어도 팀빌딩 보드 배정으로 (같은 기수 보드만)
                    board = (await db.execute(select(TeamBuildingBoard.data).where(
                        TeamBuildingBoard.id == bid, TeamBuildingBoard.cohort_id == cohort))).scalar()
                    tm = board_teams(board)
                else:
                    tm = await team_map(sid)
                cache[key] = [m for ms in tm.values() for m in ms]
                if teams is None:
                    teams = tm
            else:  # PICK
                cache[key] = list(cfg.get("pick_ids") or [])
        ids = cache[key]
        if src == "PICK":
            ids = list(cfg.get("pick_ids") or [])
        ex = set(cfg.get("exclude_ids") or [])
        cands[q["id"]] = [i for i in ids if i not in ex]

    if teams is not None:
        # 명세 10장: 고를 팀원이 0명(1인 팀 등)인 사람은 대상에서 뺀다 — 운영진 경고는 _check_counts.
        # teams 에는 남긴다(경고가 그 팀을 찾고, 팀 카드도 보인다).
        team_qs = [q for _, q in iter_questions(survey.schema or {}) if (_people_cfg(q) or {}).get("source") == "SAME_TEAM"]
        aud = {"member_ids": sorted(
            m for tid, ms in teams.items() for m in ms
            if all(candidates_for({"teams": teams, "candidates": cands}, q,
                                  RespondentCtx(kind="MEMBER", member_id=m, team_id=int(tid))) for q in team_qs)),
            "user_ids": []}
    elif survey.audience == "SELECTED":
        aud = {"member_ids": list(survey.audience_member_ids or []), "user_ids": list(survey.audience_user_ids or [])}
    elif survey.audience == "ANYONE":
        aud = {"member_ids": [], "user_ids": []}
    else:
        aud = {"member_ids": await _ids(db, members()),
               "user_ids": await _ids(db, staff()) if survey.audience == "MEMBERS_STAFF" else []}
    return {"audience": aud, "teams": teams, "candidates": cands}


def team_of(snapshot, member_id):
    for tid, ms in (snapshot.get("teams") or {}).items():
        if member_id in ms:
            return int(tid)
    return None


def candidates_for(snapshot: dict, question: dict, ctx: RespondentCtx, inactive_ids=frozenset()) -> list[int]:
    cfg = _people_cfg(question) or {}
    ids = snapshot["candidates"].get(question["id"], [])
    if cfg.get("source") == "SAME_TEAM":
        mates = set((snapshot.get("teams") or {}).get(str(ctx.team_id), []))
        ids = [i for i in ids if i in mates]
    me = ctx.user_id if cfg.get("source") == "STAFF" else ctx.member_id
    return [i for i in ids if i not in inactive_ids and not (cfg.get("exclude_self") and i == me)]
