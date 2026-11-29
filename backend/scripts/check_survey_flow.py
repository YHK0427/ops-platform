"""설문 기능 self-check (dev DB, 만든 행은 끝에 정리).

    docker exec -e PYTHONPATH=/app -w /app opsbundle-backend-1 python scripts/check_survey_flow.py

블록마다 async 함수 하나 — main() 이 순서대로 부른다. 다음 작업들이 블록을 덧붙인다.
1) 테이블 제약: 실명 응답 중복 / 상점 활성 중복 / 참여 기록 중복
2) 명단 snapshot: TEAM 세션 팀원·후보
3) 상점 서비스 리팩터: 실 HTTP 로 지급·삭제 (commit 되므로 끝에 원복)
4) 운영진 API: 만들기·저장(409)·open·휴지통 (실 HTTP, 끝에 삭제)
"""
import asyncio
import copy
import secrets
import time

import httpx
from jose import jwt

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError

from app.config import settings
from app.database import AsyncSessionLocal
from app.models import Cohort, Member, Session, Survey, Team, TeamMember, Ledger, User, SurveyParticipation, SurveyResponse, SurveyReward


async def _expect_integrity_error(db, obj, label):
    """savepoint 안에서 insert 해 IntegrityError 가 나는지 본다 (바깥 트랜잭션은 유지)."""
    try:
        async with db.begin_nested():
            db.add(obj)
            await db.flush()
    except IntegrityError:
        print(f"  OK  {label}: IntegrityError")
        return
    raise AssertionError(f"{label}: IntegrityError 가 나야 함")


async def block_tables(db, cohort_id, member_id):
    survey = Survey(cohort_id=cohort_id, title="__check_survey__", public_token=secrets.token_urlsafe(32))
    db.add(survey)
    await db.flush()
    assert survey.status == "DRAFT" and survey.audience == "MEMBERS_STAFF" and survey.anonymity == "NAMED"
    assert survey.allow_edit is True and survey.one_per_person is True
    assert survey.schema_version == 1 and survey.remind_hours == 3

    # 잘못된 enum 값은 CHECK 에서 막힌다
    await _expect_integrity_error(
        db, Survey(cohort_id=cohort_id, title="x", status="BAD", public_token=secrets.token_urlsafe(32)),
        "status CHECK")

    # 실명 응답: 같은 member 두 번째는 막힌다
    r1 = SurveyResponse(survey_id=survey.id, respondent_kind="MEMBER", member_id=member_id, answers={})
    db.add(r1)
    await db.flush()
    assert r1.id is not None and r1.submitted_at is not None
    await _expect_integrity_error(
        db, SurveyResponse(survey_id=survey.id, respondent_kind="MEMBER", member_id=member_id, answers={}),
        "같은 member 두 번째 응답")
    # NULL 인 anon_key / guest 는 서로 충돌하지 않는다 (부분 유니크)
    db.add(SurveyResponse(survey_id=survey.id, respondent_kind="GUEST", guest_token_hash="h1", answers={}))
    db.add(SurveyResponse(survey_id=survey.id, respondent_kind="GUEST", guest_token_hash="h2", answers={}))
    await db.flush()
    await _expect_integrity_error(
        db, SurveyResponse(survey_id=survey.id, respondent_kind="GUEST", guest_token_hash="h1", answers={}),
        "같은 guest 토큰 두 번째 응답")

    # 상점: 질문당 활성 1건, 취소하면 다시 가능
    rw1 = SurveyReward(survey_id=survey.id, question_id="q_a", score=1)
    db.add(rw1)
    await db.flush()
    await _expect_integrity_error(db, SurveyReward(survey_id=survey.id, question_id="q_a", score=1), "활성 상점 2개")
    rw1.cancelled_at = func.now()
    await db.flush()
    db.add(SurveyReward(survey_id=survey.id, question_id="q_a", score=1))
    await db.flush()
    print("  OK  취소 후 두 번째 상점 가능")

    # 참여 기록: member_id 만 채워도(user_id NULL) 중복이 막힌다
    db.add(SurveyParticipation(survey_id=survey.id, respondent_kind="MEMBER", member_id=member_id))
    await db.flush()
    await _expect_integrity_error(
        db, SurveyParticipation(survey_id=survey.id, respondent_kind="MEMBER", member_id=member_id),
        "참여 기록 중복")
    return survey


async def block_roster(db, cohort_id):
    from app.services.survey_answers import RespondentCtx
    from app.services.survey_roster import build_snapshot, candidates_for, team_of

    row = (await db.execute(
        select(Team.session_id, Session.cohort_id).join(Session, Session.id == Team.session_id)
        .join(TeamMember, TeamMember.team_id == Team.id).order_by(Session.id.desc()).limit(1))).first()
    if row is None:
        print("  SKIP 팀이 있는 세션 없음")
        return
    sid, cohort_id = row  # 팀이 있는 가장 최근 세션의 기수
    schema = {"pages": [{"id": "p1", "questions": [
        {"id": "q_team", "type": "people", "config": {"source": "SAME_TEAM", "session_id": sid, "exclude_self": True}},
        {"id": "q_all", "type": "people", "config": {"source": "COHORT"}},
        {"id": "q_staff", "type": "people", "config": {"source": "STAFF"}}]}]}
    survey = Survey(cohort_id=cohort_id, title="__check_survey__", public_token=secrets.token_urlsafe(32), schema=schema)
    db.add(survey)
    await db.flush()
    snap = await build_snapshot(db, survey)
    assert snap["teams"], "teams 비어 있음"
    assert all(isinstance(k, str) for k in snap["teams"]), "JSON 키는 문자열"
    assert snap["audience"]["user_ids"] == [] and snap["audience"]["member_ids"], "SAME_TEAM → 팀원 전원"
    allm = {m for ms in snap["teams"].values() for m in ms}
    assert set(snap["candidates"]["q_team"]) == allm
    assert set(snap["candidates"]["q_all"]) >= set(), snap["candidates"]["q_all"]
    for tid, ms in snap["teams"].items():
        for m in ms:
            assert team_of(snap, m) == int(tid)
            got = candidates_for(snap, schema["pages"][0]["questions"][0], RespondentCtx(kind="MEMBER", member_id=m, team_id=int(tid)))
            assert got == [x for x in ms if x != m], (m, got)
    print(f"  OK  세션 {sid}: 팀 {len(snap['teams'])}개, 팀원 {len(allm)}명, 활성 멤버 {len(snap['candidates']['q_all'])}명, staff {len(snap['candidates']['q_staff'])}명")


async def block_merit_http(db, cohort_id, member_id):
    user = (await db.execute(select(User).where(User.is_active == True, User.cohort_id == cohort_id)
                             .order_by(User.id))).scalars().first()
    token = jwt.encode({"sub": user.username, "uid": user.id, "role": "manager", "cohort_id": cohort_id,
                        "exp": int(time.time()) + 600}, settings.JWT_SECRET_KEY, algorithm=settings.JWT_ALGORITHM)
    h = {"Authorization": f"Bearer {token}"}
    api = "http://localhost:8000/api/v1/ledger"

    async def state():
        db.expire_all()
        m = await db.get(Member, member_id)
        n = (await db.execute(select(func.count()).select_from(Ledger).where(Ledger.member_id == member_id))).scalar()
        return m.total_plus_score, m.net_score, n

    before = await state()
    ledger_id = None
    try:
        r = httpx.post(f"{api}/merit", headers=h, json={"member_ids": [member_id], "reason": "__check merit", "score_delta": 1})
        assert r.status_code == 200, r.text
        ledger_id = r.json()[0]["id"]
        after = await state()
        assert after == (before[0] + 1, before[1] + 1, before[2] + 1), (before, after)
        print("  OK  POST /ledger/merit: 장부 1행·total_plus_score +1")
        r = httpx.delete(f"{api}/{ledger_id}", headers=h)
        assert r.status_code == 204, r.text
        ledger_id = None
        assert await state() == before, "DELETE 후 원복 안 됨"
        print("  OK  DELETE /ledger/{id}: 원복")
    finally:
        if ledger_id is not None:  # 중간 실패 시 정리
            httpx.delete(f"{api}/{ledger_id}", headers=h)


async def block_manage_http(db, cohort_id):
    from app.schemas.survey import SurveyOut, SurveySettings

    row = (await db.execute(
        select(Team.session_id, Session.cohort_id).join(Session, Session.id == Team.session_id)
        .join(TeamMember, TeamMember.team_id == Team.id).order_by(Session.id.desc()).limit(1))).first()
    if row is None:
        print("  SKIP 팀이 있는 세션 없음")
        return
    sid, cohort_id = row
    user = (await db.execute(select(User).where(User.is_active == True, User.cohort_id == cohort_id)
                             .order_by(User.id))).scalars().first()
    token = jwt.encode({"sub": user.username, "uid": user.id, "role": "manager", "cohort_id": cohort_id,
                        "exp": int(time.time()) + 600}, settings.JWT_SECRET_KEY, algorithm=settings.JWT_ALGORITHM)
    h = {"Authorization": f"Bearer {token}"}
    api = "http://localhost:8000/api/v1/surveys/manage"
    survey_id = null_id = None
    try:
        # NULL 컬럼 행도 SurveyOut 이 받는다
        nul = Survey(cohort_id=cohort_id, title="__check_survey__", public_token=secrets.token_urlsafe(32),
                     audience_member_ids=None, audience_user_ids=None, confirm_message=None, remind_hours=None)
        db.add(nul)
        await db.flush()
        null_id = nul.id
        out = SurveyOut.model_validate(nul)
        assert out.audience_member_ids == [] and out.audience_user_ids == [] and out.confirm_message == "" and out.description == ""
        print("  OK  SurveyOut: NULL 컬럼 허용")
        await db.rollback()
        null_id = None

        r = httpx.post(api, headers=h, json={"preset_key": "best_cooperation"})
        assert r.status_code == 201, r.text
        d = r.json()
        survey_id = d["id"]
        assert d["title"] == "" and d["schema"]["pages"][0]["description"] == "" and d["preset_key"] == "best_cooperation"
        full = httpx.get(f"{api}/{survey_id}", headers=h).json()
        assert "베스트협력상" in full["description"] and full["editors"] == [] and full["response_count"] == 0
        print("  OK  만들기: 제목 빈칸, 설명 이동")

        r = httpx.post(f"{api}/{survey_id}/open", headers=h, json={})
        assert r.status_code == 400 and "제목" in r.text, r.text
        print("  OK  제목 없이 open → 400")

        schema = d["schema"]
        schema["pages"][0]["questions"][0]["config"]["session_id"] = sid
        sett = {k: d[k] for k in SurveySettings.model_fields}

        def put(base, schema_, acks=()):
            return httpx.put(f"{api}/{survey_id}", headers=h, json={
                "base_version": base, "title": "__check_survey__", "description": full["description"],
                "schema": schema_, "settings": sett, "acks": list(acks)})
        r = put(d["schema_version"], schema)
        assert r.status_code == 200, r.text
        assert r.json()["schema_version"] == d["schema_version"] + 1 and r.json()["title"] == "__check_survey__"
        assert httpx.get(f"{api}/{survey_id}", headers=h).json()["team_session_id"] == sid
        r = put(d["schema_version"], schema)  # test_save_stale_version_409
        assert r.status_code == 409 and r.json()["version"] == d["schema_version"] + 1, r.text
        print("  OK  저장 version+1, 옛 base_version → 409")
        ver = d["schema_version"] + 1

        r = httpx.post(f"{api}/{survey_id}/open", headers=h, json={"push": False})
        assert r.status_code == 200, r.text
        o = r.json()
        assert o["status"] == "OPEN" and o["snapshot"]["teams"], o
        print(f"  OK  open: OPEN, 팀 {len(o['snapshot']['teams'])}개")

        # 응답이 있으면: 질문 삭제 → needs_ack + affected, 삭제는 휴지통
        qid = "q_extra01"
        extra = {"id": qid, "type": "short", "title": "한마디", "description": "", "image": None,
                 "required": False, "hidden": False, "config": {}}
        with_extra = copy.deepcopy(schema)
        with_extra["pages"][0]["questions"].append(extra)
        r = put(ver, with_extra)
        assert r.status_code == 200, r.text
        ver += 1
        db.add(SurveyResponse(survey_id=survey_id, respondent_kind="MEMBER", member_id=(
            await db.execute(select(Member.id).where(Member.cohort_id == cohort_id))).scalars().first(),
            answers={qid: "hi"}))
        await db.commit()
        r = put(ver, schema)  # extra 삭제
        assert r.status_code == 409 and r.json()["needs_ack"][0]["kind"] == "question_removed"             and r.json()["needs_ack"][0]["affected"] == 1, r.text
        r = put(ver, schema, [{"kind": "question_removed", "ref": qid}])
        assert r.status_code == 200 and r.json()["schema"]["pages"][0]["questions"][-1]["hidden"] is True, r.text
        print("  OK  응답 있을 때 needs_ack(affected=1) -> ack 로 hidden 보존")

        assert httpx.delete(f"{api}/{survey_id}", headers=h).status_code == 204
        assert survey_id in [x["id"] for x in httpx.get(f"{api}?status=TRASH", headers=h).json()]
        assert survey_id not in [x["id"] for x in httpx.get(api, headers=h).json()]
        assert httpx.post(f"{api}/{survey_id}/restore", headers=h).status_code == 200
        assert survey_id in [x["id"] for x in httpx.get(api, headers=h).json()]
        print("  OK  휴지통 → 복원")
    finally:
        await db.rollback()
        for i in (survey_id, null_id):
            if i:
                await db.execute(Survey.__table__.delete().where(Survey.id == i))
        await db.commit()


async def main():
    async with AsyncSessionLocal() as db:
        cohort_id = (await db.execute(select(Cohort.id).order_by(Cohort.id.desc()))).scalars().first()
        member_id = (await db.execute(select(Member.id).where(Member.cohort_id == cohort_id))).scalars().first()
        assert cohort_id and member_id, "dev DB 에 기수·멤버가 있어야 함"
        try:
            print("[1] 테이블 제약")
            await block_tables(db, cohort_id, member_id)
            print("[2] 명단 snapshot")
            await block_roster(db, cohort_id)
            await db.rollback()  # 서버가 같은 행을 잠그지 않게 앞 블록 트랜잭션 종료
            print("[3] 상점 서비스 (HTTP)")
            await block_merit_http(db, cohort_id, member_id)
            print("[4] 운영진 API (HTTP)")
            await block_manage_http(db, cohort_id)
        finally:
            await db.rollback()  # 위 블록이 만든 행은 전부 버린다
        # rollback 으로 안 지워지는 것 방지: 남은 흔적 확인
        left = (await db.execute(select(Survey.id).where(Survey.title == "__check_survey__"))).scalars().all()
        assert not left, f"정리 실패: {left}"
    print("ALL OK")


if __name__ == "__main__":
    asyncio.run(main())
