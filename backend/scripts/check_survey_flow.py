"""설문 기능 self-check (dev DB, 만든 행은 끝에 정리).

    docker exec -e PYTHONPATH=/app -w /app opsbundle-backend-1 python scripts/check_survey_flow.py

블록마다 async 함수 하나 — main() 이 순서대로 부른다. 다음 작업들이 블록을 덧붙인다.
1) 테이블 제약: 실명 응답 중복 / 상점 활성 중복 / 참여 기록 중복
2) 명단 snapshot: TEAM 세션 팀원·후보
3) 상점 서비스 리팩터: 실 HTTP 로 지급·삭제 (commit 되므로 끝에 원복)
4) 운영진 API: 만들기·저장(409)·open·휴지통 (실 HTTP, 끝에 삭제)
5) 응답자 API 익명 저장: test_anon_responses_hide_identity (실 HTTP)
6) 공개 링크: 게스트 조회·제출·수정·업로드 방어·login_required (실 HTTP, Redis 키 정리)
8) 공지에 설문 붙이기: 기수원 상세 요약·is_target·다른 기수 400 (실 HTTP, 끝에 삭제)
9) 선택지 바뀜 "다시 골라주세요" 알림: 고른 사람만·완전 익명 제외 (FakeRedis + 실 HTTP 저장, 끝에 삭제)
10) 익명 강화(실명→익명→완전 익명): 기존 응답 변환, 중복 표 없음, 재제출 수정/거절
11) 시작된 설문 저장: 새 질문 후보·고른 대상 추가 반영, 구조 오류 422, 예약 검사, 리마인드 초기화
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
from app.models import Attendance, AuditLog, SurveyFile, GenerationAccount, Cohort, Member, Session, Survey, Team, TeamMember, Ledger, User, SurveyParticipation, SurveyResponse, SurveyReward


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
    vh = {"Authorization": "Bearer " + jwt.encode(
        {"sub": user.username, "uid": user.id, "role": "viewer", "cohort_id": cohort_id, "exp": int(time.time()) + 600},
        settings.JWT_SECRET_KEY, algorithm=settings.JWT_ALGORITHM)}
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

        # 마감이 지났거나 시작보다 앞이면 시작·예약 못 함
        sett["closes_at"] = "2000-01-01T09:00:00"
        assert put(ver, schema).status_code == 200
        ver += 1
        r = httpx.post(f"{api}/{survey_id}/open", headers=h, json={"push": False})
        assert r.status_code == 400 and "마감 시각이 이미 지났어요" in r.text, r.text
        sett["closes_at"] = "2099-01-01T09:00:00"
        assert put(ver, schema).status_code == 200
        ver += 1
        r = httpx.post(f"{api}/{survey_id}/schedule", headers=h, json={"opens_at": "2099-06-01T09:00:00", "push": False})
        assert r.status_code == 400 and "마감이 시작보다 앞이에요" in r.text, r.text
        sett["closes_at"] = None
        assert put(ver, schema).status_code == 200
        ver += 1
        print("  OK  지난 마감 open 400, 시작보다 앞선 마감 schedule 400")

        r = httpx.post(f"{api}/{survey_id}/open", headers=h, json={"push": False})
        assert r.status_code == 200, r.text
        o = r.json()
        assert o["status"] == "OPEN" and o["snapshot"]["teams"], o
        print(f"  OK  open: OPEN, 팀 {len(o['snapshot']['teams'])}개")
        aud = set(o["snapshot"]["audience"]["member_ids"])
        want = {int(t) for t, ms in o["snapshot"]["teams"].items() if aud & set(ms)}  # 대상에서 빠진 팀(1인 팀)은 카드 없음
        rt = httpx.get(f"{api}/{survey_id}/results", headers=h).json()["teams"]
        assert {t["id"] for t in rt} == want and all(t["member_count"] for t in rt), rt
        print("  OK  결과 팀 카드: 대상에 팀원이 있는 팀만")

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
        sett["closes_at"] = "2099-01-01T09:00:00"  # naive(KST) — 먼저 저장해 둔다
        r = put(ver, with_extra)
        assert r.status_code == 409 and r.json()["needs_ack"][0]["kind"] == "closes_earlier", r.text  # 마감 새로 정함
        r = put(ver, with_extra, [{"kind": "closes_earlier", "ref": "closes_at"}])
        assert r.status_code == 200, r.text
        ver += 1
        r = put(ver, with_extra)  # 응답·closes_at 있는 채로 그대로 다시 저장 → needs_ack 없이 통과
        assert r.status_code == 200, r.text
        ver += 1
        print("  OK  변경 없는 재저장(응답+closes_at) -> 200")
        r = put(ver, schema)  # extra 삭제
        assert r.status_code == 409 and r.json()["needs_ack"][0]["kind"] == "question_removed"             and r.json()["needs_ack"][0]["affected"] == 1, r.text
        r = put(ver, schema, [{"kind": "question_removed", "ref": qid}])
        assert r.status_code == 200 and r.json()["schema"]["pages"][0]["questions"][-1]["hidden"] is True, r.text
        print("  OK  응답 있을 때 needs_ack(affected=1) -> ack 로 hidden 보존")
        ver += 1  # 위 ack 저장

        # 결과 "지운 질문" 되살리기 — hidden 풀고 version+1 (열린 편집기 옛 base 저장은 409)
        assert httpx.post(f"{api}/{survey_id}/questions/{qid}/restore", headers=vh).status_code == 403
        r = httpx.post(f"{api}/{survey_id}/questions/{qid}/restore", headers=h)
        assert r.status_code == 200 and r.json()["schema_version"] == ver + 1, r.text
        assert r.json()["schema"]["pages"][0]["questions"][-1]["hidden"] is False, r.text
        assert put(ver, schema).status_code == 409  # 옛 base_version — 다시 숨기지 못함
        assert httpx.post(f"{api}/{survey_id}/questions/{qid}/restore", headers=h).status_code == 404  # 이미 살아 있음
        ver += 1
        r = put(ver, schema, [{"kind": "question_removed", "ref": qid}])  # 다시 지워 두기 (아래 흐름 그대로)
        assert r.status_code == 200, r.text
        row = next(x for x in httpx.get(api, headers=vh).json() if x["id"] == survey_id)
        assert row["anonymity"] == "ANON" and row["team_based"] is True and row["response_count"] == 1, row
        print("  OK  지운 질문 되살리기(viewer 403, version+1, 옛 저장 409), 목록에 방식·익명")

        # 멈춘 뒤 마감이 지났으면 새 마감 없이 다시 받기 못 함
        ver += 1  # 위 ack 저장
        assert httpx.post(f"{api}/{survey_id}/pause", headers=h).status_code == 200
        sett["closes_at"] = "2000-01-01T09:00:00"
        r = put(ver, schema, [{"kind": "closes_earlier", "ref": "closes_at"}])
        assert r.status_code == 200, r.text
        ver += 1
        r = httpx.post(f"{api}/{survey_id}/reopen", headers=h, json={})
        assert r.status_code == 400 and "마감 시각이 이미 지났어요" in r.text, r.text
        r = httpx.post(f"{api}/{survey_id}/reopen", headers=h, json={"closes_at": "2099-01-02T09:00:00"})
        assert r.status_code == 200 and r.json()["status"] == "OPEN", r.text
        print("  OK  지난 마감 reopen 400, 새 마감 주면 200")

        assert httpx.delete(f"{api}/{survey_id}", headers=h).status_code == 204
        assert put(ver, schema).status_code == 409  # 휴지통 설문은 저장 불가
        assert httpx.post(f"{api}/{survey_id}/heartbeat", headers=h).status_code == 409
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


async def block_anon_http(db):
    """test_anon_responses_hide_identity — ANON / ANON_STRICT 는 응답 행에서 사람을 알 수 없다."""
    from app.schemas.survey import SurveySettings

    row = (await db.execute(
        select(Team.session_id, Session.cohort_id).join(Session, Session.id == Team.session_id)
        .join(TeamMember, TeamMember.team_id == Team.id).order_by(Session.id.desc()).limit(1))).first()
    if row is None:
        print("  SKIP 팀이 있는 세션 없음")
        return
    sid, cohort_id = row
    tm = (await db.execute(select(TeamMember.team_id, TeamMember.member_id).join(Team, Team.id == TeamMember.team_id)
                           .join(GenerationAccount, GenerationAccount.member_id == TeamMember.member_id)
                           .join(Member, Member.id == TeamMember.member_id)
                           .where(Team.session_id == sid, GenerationAccount.is_active.is_(True), Member.is_active.is_(True))
                           .order_by(TeamMember.team_id, TeamMember.member_id))).all()
    by_team = {}
    for t, m in tm:
        by_team.setdefault(t, []).append(m)
    mates = next((ms for ms in by_team.values() if len(ms) >= 2), None)
    if mates is None:
        print("  SKIP 계정 있는 팀원 2명 이상인 팀 없음")
        return
    a, b = mates[:2]
    in_team = {m for ms in by_team.values() for m in ms}
    outsider = (await db.execute(select(GenerationAccount.member_id).join(Member, Member.id == GenerationAccount.member_id)
                                 .where(Member.cohort_id == cohort_id, Member.is_active.is_(True),
                                        GenerationAccount.is_active.is_(True),
                                        GenerationAccount.member_id.notin_(in_team))
                                 .limit(1))).scalar()

    def bearer(claims):
        return {"Authorization": "Bearer " + jwt.encode(
            {**claims, "cohort_id": cohort_id, "exp": int(time.time()) + 600},
            settings.JWT_SECRET_KEY, algorithm=settings.JWT_ALGORITHM)}

    uname = dict((await db.execute(select(GenerationAccount.member_id, GenerationAccount.username)
                                   .where(GenerationAccount.member_id.in_([a, b, outsider or 0])))).all())

    def member_h(mid):
        return bearer({"sub": uname[mid], "member_id": mid, "account_type": "generation"})

    ha, hb = member_h(a), member_h(b)
    hc = member_h(outsider) if outsider else None
    user = (await db.execute(select(User).where(User.is_active == True, User.cohort_id == cohort_id,
                                                User.role.in_(("admin", "manager"))).order_by(User.id))).scalars().first()
    hs = bearer({"sub": user.username, "uid": user.id, "role": "manager"})
    su, suid = user.username, user.id  # expire_all 뒤에도 쓰게
    hp = bearer({"sub": uname[a], "member_id": a, "account_type": "generation", "preview_by": user.username,
                 "preview_uid": user.id})
    await db.execute(AuditLog.__table__.delete().where(AuditLog.table_name.in_(("survey_responses", "survey_files"))))
    await db.commit()  # 예전(수정 전) 훅이 남긴 응답 감사 행 정리 (dev DB)
    mg = "http://localhost:8000/api/v1/surveys/manage"
    me = "http://localhost:8000/api/v1/surveys/me"
    ids = []
    att = (await db.execute(select(Attendance).where(Attendance.session_id == sid, Attendance.member_id == a))).scalars().first()
    old_status = att.status if att else None
    created_att = att is None
    try:
        async def make(preset, schema_fn, **over):
            r = httpx.post(mg, headers=hs, json={"preset_key": preset})
            assert r.status_code == 201, r.text
            d = r.json()
            ids.append(d["id"])
            schema = schema_fn(d["schema"])
            sett = {k: d[k] for k in SurveySettings.model_fields} | over
            r = httpx.put(f"{mg}/{d['id']}", headers=hs, json={
                "base_version": d["schema_version"], "title": "__check_survey__", "description": "",
                "schema": schema, "settings": sett, "acks": []})
            assert r.status_code == 200, r.text
            r = httpx.post(f"{mg}/{d['id']}/open", headers=hs, json={})
            assert r.status_code == 200, r.text
            return d["id"], schema["pages"][0]["questions"][0]["id"]

        def team_q(schema):
            schema["pages"][0]["questions"][0]["config"]["session_id"] = sid
            return schema

        def text_q(schema):
            schema["pages"][0]["questions"] = [{"id": "q_text01", "type": "short", "title": "한마디", "description": "",
                                                "image": None, "required": True, "hidden": False, "config": {}}]
            return schema

        # 결석 처리한 팀원 a 도 같은 팀 설문(ANON)에 제출할 수 있다
        if att is None:
            db.add(Attendance(session_id=sid, member_id=a, status="ABSENT"))
        else:
            att.status = "ABSENT"
        await db.commit()
        s1, q1 = await make("best_cooperation", team_q)
        g = httpx.get(f"{me}/{s1}", headers=ha)
        assert g.status_code == 200 and g.json()["my_response"] is None and not g.json()["submitted"], g.text
        cand_ids = [c["id"] for c in g.json()["candidates"][q1]]
        assert a not in cand_ids and b in cand_ids and set(cand_ids) <= set(by_team[next(t for t, ms in by_team.items() if a in ms)]), cand_ids
        r = httpx.put(f"{me}/{s1}/response", headers=ha, json={"answers": {q1: {"ids": [b]}}})
        assert r.status_code == 200, r.text
        print("  OK  결석 팀원도 같은 팀 설문 제출")
        assert httpx.put(f"{me}/{s1}/response", headers=hb, json={"answers": {q1: {"ids": [a]}}}).status_code == 200
        r = httpx.put(f"{me}/{s1}/response", headers=ha, json={"answers": {q1: {"ids": [a]}}})
        assert r.status_code == 422 and r.json()["invalid"] and r.json()["missing"] == [], r.text  # 본인 선택
        r = httpx.put(f"{me}/{s1}/response", headers=ha, json={"answers": {q1: {"ids": [b, a]}}})
        assert r.status_code == 422
        assert httpx.put(f"{me}/{s1}/response", headers=ha, json={"answers": {}}).json()["missing"] == [q1]
        r = httpx.put(f"{me}/{s1}/response", headers=ha, json={"answers": {q1: {"ids": [b]}}})
        assert r.status_code == 200
        db.expire_all()
        rows = (await db.execute(select(SurveyResponse).where(SurveyResponse.survey_id == s1))).scalars().all()
        assert len(rows) == 2, "재제출은 같은 행을 고친다"
        assert all(x.member_id is None and x.user_id is None and x.anon_key and x.team_id for x in rows)
        assert sorted(x.edit_count or 0 for x in rows) == [0, 1], [x.edit_count for x in rows]
        mine = httpx.get(f"{me}/{s1}", headers=ha).json()
        assert mine["submitted"] and mine["my_response"]["answers"][q1] == {"ids": [b]}, mine
        print("  OK  ANON: member_id NULL, anon_key 있음, 재제출 = 수정(edit_count 1, 행 2개)")
        lst = httpx.get(me, headers=ha).json()
        assert s1 in [i["id"] for i in lst["answered"]] and s1 not in [i["id"] for i in lst["pending"]]
        if hc:
            assert httpx.get(f"{me}/{s1}", headers=hc).status_code == 403
            assert httpx.put(f"{me}/{s1}/response", headers=hc, json={"answers": {}}).status_code == 403
            assert s1 not in [i["id"] for k in ("pending", "answered", "missed") for i in httpx.get(me, headers=hc).json()[k]]
            print("  OK  대상 아닌 기수원 403, 목록에도 안 보임")
        else:
            print("  SKIP 대상 아닌 기수원 없음")

        # 완전 익명: 식별값 없음, 참여 기록 2행, 수정 불가
        s2, _ = await make("blank", text_q, anonymity="ANON_STRICT", audience="SELECTED",
                            audience_member_ids=[a, b], audience_user_ids=[], allow_edit=True)
        for h, txt in ((ha, "hi"), (hb, "=1+1")):
            r = httpx.put(f"{me}/{s2}/response", headers=h, json={"answers": {"q_text01": {"text": txt}}})
            assert r.status_code == 200, r.text
        r = httpx.put(f"{me}/{s2}/response", headers=ha, json={"answers": {"q_text01": {"text": "again"}}})
        assert r.status_code == 409 and "수정할 수 없어요" in r.text, r.text
        g = httpx.get(f"{me}/{s2}", headers=ha).json()
        assert g["submitted"] is True and g["my_response"] is None
        db.expire_all()
        rows = (await db.execute(select(SurveyResponse).where(SurveyResponse.survey_id == s2))).scalars().all()
        assert len(rows) == 2
        for x in rows:
            assert x.member_id is None and x.user_id is None and x.anon_key is None and x.guest_token_hash is None
            assert x.updated_at is None and x.edit_count is None
            from zoneinfo import ZoneInfo
            k = x.submitted_at.astimezone(ZoneInfo("Asia/Seoul"))  # 한국 날짜의 0시 (UTC 로 자르면 새벽 답이 전날로)
            assert (k.hour, k.minute, k.second) == (0, 0, 0), x.submitted_at
        parts = (await db.execute(select(SurveyParticipation).where(SurveyParticipation.survey_id == s2))).scalars().all()
        assert sorted(p.member_id for p in parts) == sorted([a, b])
        if hc:
            assert httpx.put(f"{me}/{s2}/response", headers=hc, json={"answers": {}}).status_code == 403
        print("  OK  ANON_STRICT: 식별값 없음, 참여 2행, 두 번째 제출 409")

        r = httpx.post(f"{mg}/{s1}/remind", headers=hs)
        assert r.status_code == 200 and r.json()["count"] >= 0, r.text
        assert httpx.post(f"{mg}/{s2}/remind", headers=hs).json()["count"] == 0  # 대상 둘 다 냄
        # 운영진 미리보기 토큰: 익명 설문의 내 응답을 못 본다, 제출 불가
        g = httpx.get(f"{me}/{s1}", headers=hp)
        assert g.status_code == 200 and g.json()["my_response"] is None and g.json()["submitted"] is None, g.text
        assert httpx.put(f"{me}/{s1}/response", headers=hp, json={"answers": {q1: {"ids": [b]}}}).status_code == 403
        print("  OK  미리보기 토큰: ANON 내 응답 숨김, PUT 403")

        # 파일: 확장자·형식·크기·소유·질문 일치, 익명 연결 제거
        def file_q(qid, **cfg):
            return {"id": qid, "type": "file", "title": qid, "description": "", "image": None,
                    "required": False, "hidden": False, "config": cfg}

        def files_schema(schema):
            schema["pages"][0]["questions"] = [file_q("q_img001", accept="IMAGE", max_files=3, max_mb=1),
                                               file_q("q_any001", accept="ANY", max_files=3, max_mb=1)]
            return schema
        s3, _ = await make("blank", files_schema, anonymity="ANON_STRICT", audience="SELECTED",
                           audience_member_ids=[a, b], audience_user_ids=[], allow_edit=True)
        png = bytes.fromhex("89504e470d0a1a0a") + b"0" * 100

        def up(h, qid, name, data):
            return httpx.post(f"{me}/{s3}/files", headers=h, data={"question_id": qid}, files={"file": (name, data)})
        assert up(ha, "q_any001", "a.exe", b"MZ").status_code == 400
        assert up(ha, "q_any001", "a.LNK", b"x").status_code == 400
        assert up(ha, "q_img001", "a.png", b"hello text").status_code == 400
        assert up(ha, "q_img001", "a.png", png + b"0" * (2 * 1024 * 1024)).status_code == 413
        r = up(ha, "q_img001", "a.png", png)
        assert r.status_code == 201, r.text
        fid = r.json()["id"]
        r = up(ha, "q_any001", "doc.txt", b"hello")
        assert r.status_code == 201, r.text
        fid2 = r.json()["id"]
        # B 가 A 의 파일을 쓰면 422, 같은 파일을 다른 질문에 쓰면 422
        r = httpx.put(f"{me}/{s3}/response", headers=hb, json={"answers": {"q_img001": {"file_ids": [fid]}}})
        assert r.status_code == 422, r.text
        r = httpx.put(f"{me}/{s3}/response", headers=ha, json={"answers": {"q_any001": {"file_ids": [fid]}}})
        assert r.status_code == 422, r.text
        r = httpx.put(f"{me}/{s3}/response", headers=ha, json={"answers": {
            "q_img001": {"file_ids": [fid]}, "q_any001": {"file_ids": [fid2]}}})
        assert r.status_code == 200, r.text
        db.expire_all()
        fs = (await db.execute(select(SurveyFile).where(SurveyFile.survey_id == s3))).scalars().all()
        assert len(fs) == 2
        import os
        from zoneinfo import ZoneInfo
        for f in fs:
            assert f.response_id is not None and f.guest_token_hash is None and f.uploaded_by_id is None
            k = f.created_at.astimezone(ZoneInfo("Asia/Seoul"))
            assert (k.hour, k.minute, k.second) == (0, 0, 0), f.created_at  # 한국 날짜 0시
            assert os.stat(f"/app/files/uploads/survey/{f.stored_name}").st_mtime == k.timestamp(), "디스크 시각도 0시"
        assert up(ha, "q_any001", "late.txt", b"x").status_code == 409  # 이미 낸 완전 익명은 더 못 올린다
        print("  OK  파일: .exe/.lnk/형식/크기/소유/질문 불일치 거부, 완전 익명 연결·시각(DB·디스크 한국 0시) 정리")

        # 운영진 파일 내려받기 — 익명은 원래 이름 대신 "파일-N", 다른 기수 토큰은 404
        lst = httpx.get(f"{mg}/{s3}/responses", headers=hs).json()
        names = lst["files"]
        assert set(names) == {fid, fid2} and "doc.txt" not in str(lst) and names[fid2]["name"] == "파일-1.txt", names
        r = httpx.get(f"{mg}/{s3}/files/{fid2}", headers=hs)
        assert r.status_code == 200 and r.content == b"hello", r.text
        assert r.headers["content-disposition"].startswith("attachment;") and "doc.txt" not in r.headers["content-disposition"]
        assert r.headers["x-content-type-options"] == "nosniff" and "sandbox" in r.headers["content-security-policy"]
        other = (await db.execute(select(Cohort.id).where(Cohort.id != cohort_id).limit(1))).scalar()
        if other:
            ho = {"Authorization": "Bearer " + jwt.encode({"sub": su, "uid": suid, "role": "manager",
                  "cohort_id": other, "exp": int(time.time()) + 600}, settings.JWT_SECRET_KEY, algorithm=settings.JWT_ALGORITHM)}
            assert httpx.get(f"{mg}/{s3}/files/{fid2}", headers=ho).status_code == 404
        assert httpx.get(f"{mg}/{s3}/files/{secrets.token_hex(16)[:8]}-0000-0000-0000-000000000000", headers=hs).status_code in (404, 422)
        print("  OK  파일 내려받기: 바이트·attachment·nosniff·sandbox, 익명 이름 숨김, 다른 기수 404")

        # 감사 로그에 응답·파일 행이 없다
        rids = [str(x) for x in (await db.execute(select(SurveyResponse.id).where(
            SurveyResponse.survey_id.in_([s1, s2, s3])))).scalars()] + [str(f.id) for f in fs]
        n = (await db.execute(select(func.count()).select_from(AuditLog).where(
            AuditLog.table_name.in_(("survey_responses", "survey_files"))))).scalar()
        assert n == 0, f"audit_logs 에 응답/파일 행 {n}개"
        print("  OK  감사 로그: survey_responses·survey_files 행 없음")

        # 마감 후 409
        assert httpx.post(f"{mg}/{s1}/close", headers=hs).status_code == 200
        r = httpx.put(f"{me}/{s1}/response", headers=hb, json={"answers": {q1: {"ids": [a]}}})
        assert r.status_code == 409 and "마감됐어요" in r.text, r.text
        print("  OK  마감 후 409")

        # 결과·엑셀·상점 (task 10): s1 은 ANON + 같은 팀, a→b, b→a 로 서로 1표 = 팀 동점
        import io
        from openpyxl import load_workbook
        res = httpx.get(f"{mg}/{s1}/results", headers=hs)
        assert res.status_code == 200, res.text
        nr = {(n["kind"], n["id"]) for n in res.json()["nonrespondents"]}
        assert ("MEMBER", a) not in nr and ("MEMBER", b) not in nr and res.json()["response_count"] == 2
        for sv, nm in ((s1, "ANON"), (s2, "ANON_STRICT")):
            lst = httpx.get(f"{mg}/{sv}/responses", headers=hs).json()["items"]
            assert len(lst) == 2 and all({"member_id", "user_id", "name", "submitted_at", "kind"}.isdisjoint(i) for i in lst), lst
            assert len(lst[0]["submitted_date"]) == 10
            x = httpx.get(f"{mg}/{sv}/export.xlsx", headers=hs)
            assert x.status_code == 200, x.text
            ws = load_workbook(io.BytesIO(x.content))["응답"]
            head = [c.value for c in ws[1]]
            assert "이름" not in head and "제출 시각" not in head and "제출 날짜" in head and ws.max_row == 3, head
            cells = [c for row in ws.iter_rows() for c in row]
            assert not any(c.data_type == "f" for c in cells), "수식 셀이 있으면 안 됨"
            if sv == s2:
                assert any(c.value == "'=1+1" and c.data_type == "s" for c in cells), [c.value for c in cells]
        print("  OK  익명 결과: 미응답자에 응답자 없음, 응답 목록에 식별값 없음, 엑셀 헤더에 이름·제출 시각 없음")

        pv = httpx.get(f"{mg}/{s1}/rewards/preview", headers=hs).json()
        assert pv["can_give"] and len(pv["items"]) == 1 and pv["items"][0]["kind"] == "team"
        rows_ = pv["items"][0]["rows"]
        assert {r["member_id"] for r in rows_} == {a, b} and all(r["checked"] and r["tie"] for r in rows_), rows_
        assert pv["items"][0]["default_reason"] == "베스트협력상" and pv["items"][0]["given"] is None

        async def plus(mid):
            db.expire_all()
            return (await db.execute(select(Member.total_plus_score).where(Member.id == mid))).scalar() or 0
        before = await plus(b)
        body = {"items": [{"question_id": q1, "member_ids": [b], "score": 1, "reason": "베스트협력상"}]}
        r = httpx.post(f"{mg}/{s1}/rewards", headers=hs, json=body)
        assert r.status_code == 200, r.text
        rid_ = r.json()["given"][0]["reward_id"]
        assert await plus(b) == before + 1
        assert httpx.post(f"{mg}/{s1}/rewards", headers=hs, json=body).status_code == 409
        assert await plus(b) == before + 1
        assert httpx.get(f"{mg}/{s1}/rewards/preview", headers=hs).json()["items"][0]["given"]["reward_id"] == rid_
        assert httpx.delete(f"{mg}/{s1}/rewards/{rid_}", headers=hs).status_code == 200
        assert await plus(b) == before
        assert httpx.delete(f"{mg}/{s1}/rewards/{rid_}", headers=hs).status_code == 409
        r = httpx.post(f"{mg}/{s1}/rewards", headers=hs, json=body)  # 취소 뒤엔 다시 지급 가능
        assert r.status_code == 200, r.text
        assert httpx.delete(f"{mg}/{s1}/rewards/{r.json()['given'][0]['reward_id']}", headers=hs).status_code == 200
        assert await plus(b) == before
        print("  OK  상점: 지급 +1 → 재지급 409 → 취소 원복 → 재지급 가능")
    finally:
        await db.rollback()
        att =(await db.execute(select(Attendance).where(Attendance.session_id == sid, Attendance.member_id == a))).scalars().first()
        if att is not None:
            if created_att:
                await db.delete(att)
            else:
                att.status = old_status
        for i in ids:
            await db.execute(Survey.__table__.delete().where(Survey.id == i))
        await db.commit()


async def block_public_http(db):
    """공개 링크(계정 없음): 조회·제출·수정·다른 토큰·51MB·login_required·people+ANYONE 400."""
    import os
    import redis.asyncio as aioredis
    from app.schemas.survey import SurveySettings

    cohort_id = (await db.execute(select(Cohort.id).order_by(Cohort.id.desc()))).scalars().first()
    user = (await db.execute(select(User).where(User.is_active == True, User.cohort_id == cohort_id,
                                                User.role.in_(("admin", "manager"))).order_by(User.id))).scalars().first()
    hs = {"Authorization": "Bearer " + jwt.encode(
        {"sub": user.username, "uid": user.id, "role": "manager", "cohort_id": cohort_id,
         "exp": int(time.time()) + 600}, settings.JWT_SECRET_KEY, algorithm=settings.JWT_ALGORITHM)}
    mg = "http://localhost:8000/api/v1/surveys/manage"
    pub = "http://localhost:8000/api/v1/public/surveys"
    ip = "203.0.113.77"
    ph = {"cf-connecting-ip": ip}
    ids, stored = [], []

    def q(qid, typ, title, req, cfg=None):
        return {"id": qid, "type": typ, "title": title, "description": "", "image": None, "required": req,
                "hidden": False, "config": cfg or {}}

    async def make(preset, mutate, **over):
        r = httpx.post(mg, headers=hs, json={"preset_key": preset})
        assert r.status_code == 201, r.text
        d = r.json()
        ids.append(d["id"])
        schema = mutate(d["schema"])
        sett = {k: d[k] for k in SurveySettings.model_fields} | over
        r = httpx.put(f"{mg}/{d['id']}", headers=hs, json={
            "base_version": d["schema_version"], "title": "__check_survey__", "description": "",
            "schema": schema, "settings": sett, "acks": []})
        return d, r

    def form_schema(schema):
        schema["pages"][0]["questions"] = [q("q_text01", "short", "한마디", True),
                                           q("q_file01", "file", "첨부", False, {"max_mb": 50, "accept": "ANY"})]
        return schema

    rd = aioredis.from_url(settings.REDIS_URL)
    try:
        d, r = await make("blank", form_schema, audience="ANYONE", anonymity="NAMED")
        assert r.status_code == 200, r.text
        sid, tok = d["id"], d["public_token"]
        r = httpx.post(f"{mg}/{sid}/open", headers=hs, json={})
        assert r.status_code == 200, r.text
        g = httpx.get(f"{pub}/{tok}", headers=ph)
        assert g.status_code == 200 and g.json()["schema"]["pages"][0]["questions"] and g.json()["name_required"], g.text
        print("  OK  게스트 GET: schema")
        ta, tb = "guest-token-aaaaaaaaaaaaaaaa", "guest-token-bbbbbbbbbbbbbbbb"
        body = lambda t, txt, name="홍길동": {"guest_token": t, "guest_name": name, "answers": {"q_text01": {"text": txt}}}
        assert httpx.put(f"{pub}/{tok}/response", headers=ph, json={"answers": {}}).status_code == 422
        r = httpx.put(f"{pub}/{tok}/response", headers=ph, json=body(ta, "x", ""))
        assert r.status_code == 422 and "guest_name" in r.json()["invalid"], r.text
        r = httpx.put(f"{pub}/{tok}/response", headers=ph, json=body(ta, "첫째"))
        assert r.status_code == 200, r.text
        r = httpx.put(f"{pub}/{tok}/response", headers=ph, json=body(ta, "수정"))
        assert r.status_code == 200, r.text
        db.expire_all()
        rows = (await db.execute(select(SurveyResponse).where(SurveyResponse.survey_id == sid))).scalars().all()
        assert len(rows) == 1 and rows[0].edit_count == 1 and rows[0].respondent_kind == "GUEST"
        assert rows[0].guest_name == "홍길동" and rows[0].answers["q_text01"] == {"text": "수정"} and rows[0].ip == ip
        mine = httpx.get(f"{pub}/{tok}", headers={**ph, "x-guest-token": ta}).json()
        assert mine["submitted"] and mine["my_response"]["answers"]["q_text01"] == {"text": "수정"}
        print("  OK  같은 guest_token 재제출 = 수정 (1행, edit_count 1)")
        r = httpx.put(f"{pub}/{tok}/response", headers=ph, json=body(tb, "둘째", "김철수"))
        assert r.status_code == 200
        db.expire_all()
        assert len((await db.execute(select(SurveyResponse).where(SurveyResponse.survey_id == sid))).scalars().all()) == 2
        print("  OK  다른 토큰 = 새 응답 (2행)")

        r = httpx.post(f"{pub}/{tok}/files", headers=ph, data={"question_id": "q_file01", "guest_token": tb},
                       files={"file": ("a.txt", b"hello")})
        assert r.status_code == 201, r.text
        fid = r.json()["id"]
        r = httpx.post(f"{pub}/{tok}/files", headers=ph, data={"question_id": "q_file01", "guest_token": tb},
                       files={"file": ("a.exe", b"MZ")})
        assert r.status_code == 400, r.text
        r = httpx.post(f"{pub}/{tok}/files", headers=ph, data={"question_id": "q_file01", "guest_token": tb},
                       files={"file": ("big.bin", b"\0" * (51 * 1024 * 1024))}, timeout=120)
        assert r.status_code == 413, r.status_code
        print("  OK  게스트 업로드 201, .exe 400, 51MB 413")
        sf = (await db.execute(select(SurveyFile).where(SurveyFile.survey_id == sid))).scalars().all()
        stored += [f.stored_name for f in sf]
        assert len(sf) == 1 and sf[0].guest_token_hash and sf[0].uploaded_by_kind == "GUEST"
        r = httpx.put(f"{pub}/{tok}/response", headers=ph, json={
            "guest_token": ta, "guest_name": "홍길동", "answers": {"q_text01": {"text": "x"},
                                                                    "q_file01": {"file_ids": [fid]}}})
        assert r.status_code == 422, r.text  # 남의 파일(tb)은 못 붙인다
        r = httpx.put(f"{pub}/{tok}/response", headers=ph, json={
            "guest_token": tb, "guest_name": "김철수", "answers": {"q_text01": {"text": "x"},
                                                                    "q_file01": {"file_ids": [fid]}}})
        assert r.status_code == 200, r.text
        print("  OK  파일 소유 확인 (남의 토큰 422, 내 토큰 200)")

        # 카카오톡 인앱(크롤러 UA)이 받는 /f/ 미리보기는 탈출 스크립트를 싣는다
        pv = httpx.get("http://localhost:8000/go/__preview", params={"path": f"/f/{tok}"},
                       headers={"user-agent": "KAKAOTALK 10.0"})
        assert pv.status_code == 200 and '<script src="/go/redirect.js">' in pv.text and "__check_survey__ — 설문" in pv.text, pv.text
        # 업로드 차단 → 운영진 다시 켜기 → 카운터 초기화돼 다시 막히지 않는다
        await rd.set(f"survey_up_sn:{sid}", 300)
        r = httpx.post(f"{pub}/{tok}/files", headers=ph, data={"question_id": "q_file01", "guest_token": tb},
                       files={"file": ("b.txt", b"hi")})
        assert r.status_code == 403, r.text
        assert httpx.post(f"{mg}/{sid}/guest-uploads", headers=hs).status_code == 200
        r = httpx.post(f"{pub}/{tok}/files", headers=ph, data={"question_id": "q_file01", "guest_token": "guest-token-cccccccccccccccc"},
                       files={"file": ("b.txt", b"hi")})
        assert r.status_code == 201, r.text
        stored.append((await db.execute(select(SurveyFile.stored_name).where(
            SurveyFile.id == __import__("uuid").UUID(r.json()["id"])))).scalar())
        print("  OK  /f/ 인앱 탈출 스크립트, 업로드 차단 → 다시 켜기 → 업로드 성공")

        # MEMBERS 설문: 게스트는 제목만
        d2, r = await make("blank", form_schema, audience="MEMBERS")
        assert r.status_code == 200, r.text
        assert httpx.post(f"{mg}/{d2['id']}/open", headers=hs, json={}).status_code == 200
        g = httpx.get(f"{pub}/{d2['public_token']}", headers=ph)
        assert g.json() == {"login_required": True, "id": d2["id"], "title": "__check_survey__"}, g.text
        r = httpx.put(f"{pub}/{d2['public_token']}/response", headers=ph, json=body(ta, "x"))
        assert r.status_code == 403
        print("  OK  MEMBERS 설문: login_required, 제출 403")

        # 사람 고르기 + ANYONE 저장 400, 초안은 404
        d3, r = await make("people_pick", lambda s: s, audience="ANYONE")
        assert r.status_code == 400 and "기수원 이름이 밖에 보여서" in r.text, r.text
        assert httpx.get(f"{pub}/{d3['public_token']}", headers=ph).status_code == 404
        print("  OK  people + ANYONE 저장 400, 초안 공개 조회 404")
    finally:
        for i in ids:
            await db.execute(Survey.__table__.delete().where(Survey.id.in_([i])))
        await db.commit()
        for n in stored:
            try:
                os.remove(os.path.join("/app/files/uploads/survey", n))
            except FileNotFoundError:
                pass
        keys = [f"survey_rate:{ip}", f"survey_up_n:{ip}", f"survey_up_b:{ip}", f"survey_ban:{ip}"]
        for i in ids:
            keys += [f"survey_up_sn:{i}", f"survey_up_sb:{i}"]
        await rd.delete(*keys)
        await rd.aclose()


async def block_tick(db, cohort_id):
    """7) cron task_survey_tick 직접 호출 — 예약 열기·마감·리마인드·고아 파일·휴지통 (commit 되므로 끝에 삭제)"""
    import os
    from datetime import datetime, timedelta, timezone
    from app.worker import task_survey_tick, _hours_left
    now = datetime.now(timezone.utc)
    assert _hours_left(now + timedelta(minutes=1), now) == 1 and _hours_left(now + timedelta(minutes=61), now) == 2
    q = {"id": "q_text01", "type": "short", "title": "한마디", "description": "", "image": None,
         "required": True, "hidden": False, "config": {}}
    schema = {"pages": [{"id": "p_page01", "title": "", "description": "", "questions": [q]}]}

    def mk(**kw):
        return Survey(cohort_id=cohort_id, title="__check_survey__", public_token=secrets.token_urlsafe(32),
                      schema=schema, **kw)
    from app.models import PushSubscription
    m1, m2 = (await db.execute(select(Member.id).where(Member.is_active.is_(True))
                               .order_by(Member.id).limit(2))).scalars().all()

    class FakeRedis:
        def __init__(self):
            self.jobs = []

        async def enqueue_job(self, name, **kw):
            self.jobs.append((name, kw))
    sch = mk(status="SCHEDULED", opens_at=now - timedelta(minutes=1), push_on_open=False)
    sch_p = mk(status="SCHEDULED", opens_at=now - timedelta(minutes=1), push_on_open=True,
                audience="SELECTED", audience_member_ids=[m1])
    bad = mk(status="SCHEDULED", opens_at=now - timedelta(minutes=1), audience="SELECTED")  # 대상 없음 → 검증 실패
    exp = mk(status="OPEN", closes_at=now - timedelta(minutes=1))
    exp_p = mk(status="PAUSED", closes_at=now - timedelta(minutes=1))  # 멈춘 채 마감이 지나도 마감
    rem = mk(status="OPEN", closes_at=now + timedelta(hours=1), remind_hours=3,
             snapshot={"audience": {"member_ids": [m1, m2], "user_ids": []}})
    far = mk(status="OPEN", closes_at=now + timedelta(hours=10), remind_hours=3)
    old = mk(deleted_at=now - timedelta(days=31))
    db.add_all([sch, sch_p, bad, exp, exp_p, rem, far, old])
    await db.flush()
    db.add(SurveyResponse(survey_id=rem.id, respondent_kind="MEMBER", member_id=m1, answers={}))
    sub1 = PushSubscription(member_id=m1, endpoint="https://x/__chk1", p256dh="a", auth="b")
    sub2 = PushSubscription(member_id=m2, endpoint="https://x/__chk2", p256dh="a", auth="b")
    db.add_all([sub1, sub2])
    await db.flush()
    keep = mk(status="DRAFT")
    db.add(keep)
    await db.flush()
    os.makedirs("/app/files/uploads/survey", exist_ok=True)
    fnames = ["__chk_orphan.bin", "__chk_fresh.bin", "__chk_trash.bin"]
    for n in fnames:
        open(f"/app/files/uploads/survey/{n}", "wb").write(b"x")
    db.add_all([
        SurveyFile(survey_id=keep.id, question_id="q", stored_name=fnames[0], original_name="a", content_type="x", size=1,
                   uploaded_by_kind="GUEST", created_at=now - timedelta(hours=25)),
        SurveyFile(survey_id=keep.id, question_id="q", stored_name=fnames[1], original_name="b", content_type="x", size=1,
                   uploaded_by_kind="GUEST"),
        SurveyFile(survey_id=old.id, question_id="q", stored_name=fnames[2], original_name="c", content_type="x", size=1,
                   uploaded_by_kind="GUEST")])
    ids = [x.id for x in (sch, sch_p, bad, exp, rem, far, old, keep, exp_p)]
    I = dict(zip("sch sch_p bad exp rem far old keep exp_p".split(), ids))
    sub2_id = sub2.id
    title_rem = rem.title
    await db.commit()
    try:
        rd = FakeRedis()
        r = await task_survey_tick({"redis": rd})
        print("  tick:", r)
        db.expire_all()
        g = {i: await db.get(Survey, i) for i in ids}
        assert g[I['sch']].status == "OPEN" and g[I['sch']].snapshot is not None, "예약 → OPEN"
        assert g[I['sch_p']].status == "OPEN"
        opens = [j for j in rd.jobs if j[1]["payload"]["tag"] in (f"survey-{I['sch']}", f"survey-{I['sch_p']}")]
        assert [j[1]["payload"]["tag"] for j in opens] == [f"survey-{I['sch_p']}"], "push=false 예약은 열기 알림 없음"
        rj = [j for j in rd.jobs if j[1]["payload"]["tag"] == f"survey-{I['rem']}"]
        assert len(rj) == 1 and rj[0][0] == "task_send_push", rj
        pl = rj[0][1]["payload"]
        assert pl["title"] == f"마감 임박 — {title_rem}" and pl["body"] == "1시간 남았어요"             and pl["url"] == f"/member/surveys/{I['rem']}", pl
        assert rj[0][1]["subscription_ids"] == [sub2_id], "미응답자 구독만"
        assert g[I['bad']].status == "DRAFT" and g[I['bad']].opens_at is None, "검증 실패 → DRAFT"
        ev = (await db.execute(select(AuditLog).where(AuditLog.operation == "SURVEY_SCHED_FAIL",
                                                      AuditLog.row_id == str(I['bad'])))).scalars().all()
        assert ev, "검증 실패 감사 기록"
        assert g[I['exp']].status == "CLOSED" and g[I['exp']].closed_at is not None, "마감"
        assert g[I['exp_p']].status == "CLOSED", "멈춤 + 마감 지남 → 마감"
        assert g[I['rem']].status == "OPEN" and g[I['rem']].reminded_at is not None, "리마인드"
        assert g[I['far']].reminded_at is None, "아직 리마인드 시각 전"
        assert g[I['old']] is None, "휴지통 30일 → 삭제"
        left = (await db.execute(select(SurveyFile.stored_name).where(SurveyFile.stored_name.in_(fnames)))).scalars().all()
        assert left == [fnames[1]], f"고아·휴지통 파일 행 삭제: {left}"
        assert [os.path.exists(f"/app/files/uploads/survey/{n}") for n in fnames] == [False, True, False], "디스크 파일"
        rd2 = FakeRedis()
        await task_survey_tick({"redis": rd2})  # 두 번째는 재발송 없음
        assert not [j for j in rd2.jobs if j[1]["payload"]["tag"] == f"survey-{I['rem']}"], "리마인드 재발송"
        db.expire_all()
        assert (await db.get(Survey, I['rem'])).reminded_at is not None
        print("  OK  예약·마감·리마인드·파일·휴지통")
    finally:
        await db.rollback()
        for i in ids:
            sv = await db.get(Survey, i)
            if sv:
                await db.delete(sv)
        await db.execute(PushSubscription.__table__.delete().where(PushSubscription.endpoint.like("https://x/__chk%")))
        await db.execute(AuditLog.__table__.delete().where(AuditLog.operation == "SURVEY_SCHED_FAIL"))
        await db.commit()
        for n in fnames:
            try:
                os.remove(f"/app/files/uploads/survey/{n}")
            except FileNotFoundError:
                pass


async def block_announcement_http(db):
    """공지에 설문 붙이기: 기수원 상세에 설문 요약(is_target) · 다른 기수 설문 400 · 수정 때 안 보내면 유지."""
    from app.models import Announcement
    from app.schemas.survey import SurveySettings

    cohort_id = (await db.execute(select(Cohort.id).order_by(Cohort.id.desc()))).scalars().first()
    user = (await db.execute(select(User).where(User.is_active == True, User.cohort_id == cohort_id,
                                                User.role.in_(("admin", "manager"))).order_by(User.id))).scalars().first()
    acc = (await db.execute(select(GenerationAccount.member_id, GenerationAccount.username)
                            .join(Member, Member.id == GenerationAccount.member_id)
                            .where(Member.cohort_id == cohort_id, Member.is_active.is_(True),
                                   GenerationAccount.is_active.is_(True)).limit(1))).first()
    if acc is None:
        print("  SKIP 계정 있는 기수원 없음")
        return

    def bearer(claims):
        return {"Authorization": "Bearer " + jwt.encode(
            {**claims, "cohort_id": cohort_id, "exp": int(time.time()) + 600},
            settings.JWT_SECRET_KEY, algorithm=settings.JWT_ALGORITHM)}

    hs = bearer({"sub": user.username, "uid": user.id, "role": "manager"})
    hm = bearer({"sub": acc.username, "member_id": acc.member_id, "account_type": "generation"})
    base = "http://localhost:8000/api/v1"
    mg, an = f"{base}/surveys/manage", f"{base}/notifications/manage/announcements"
    sids, aids, other = [], [], None
    try:
        r = httpx.post(mg, headers=hs, json={"preset_key": "schedule"})
        assert r.status_code == 201, r.text
        d = r.json()
        sids.append(d["id"])
        sett = {k: d[k] for k in SurveySettings.model_fields} | {"audience": "MEMBERS"}
        r = httpx.put(f"{mg}/{d['id']}", headers=hs, json={
            "base_version": d["schema_version"], "title": "__check_survey__", "description": "",
            "schema": d["schema"], "settings": sett, "acks": []})
        assert r.status_code == 200, r.text
        ann = {"title": "__check_ann__", "content": "<p>x</p>", "target": "members", "push": False}
        r = httpx.post(an, headers=hs, json={**ann, "survey_id": d["id"]})
        assert r.status_code == 201, r.text
        aid = r.json()["id"]
        aids.append(aid)
        g = httpx.get(f"{base}/notifications/announcements/{aid}", headers=hm).json()
        sv = g["survey"]
        assert sv["id"] == d["id"] and sv["question_count"] == 1, g
        assert sv["is_target"] is False and sv["status"] == "DRAFT", sv  # 응답 받기 전 = 대상 아님
        assert sv["single_question"] is None, "작성 중 설문의 질문 내용은 안 보낸다"
        assert httpx.post(f"{mg}/{d['id']}/open", headers=hs, json={}).status_code == 200
        sv = httpx.get(f"{base}/notifications/announcements/{aid}", headers=hm).json()["survey"]
        assert sv["is_target"] is True and sv["status"] == "OPEN", sv
        assert sv["single_question"]["type"] == "multi", sv
        st = next(a for a in httpx.get(an, headers=hs).json() if a["id"] == aid)
        assert st["survey"]["id"] == d["id"] and st["survey"]["is_target"] is False, st  # MEMBERS 설문 → 운영진 대상 아님
        assert st["survey"]["single_question"] is None, st  # 대상 아니면 질문 내용 없음
        print("  OK  설문 붙인 공지: 기수원 상세 요약(질문 1개·OPEN 뒤 is_target), 운영진 목록 요약")

        r = httpx.patch(f"{an}/{aid}", headers=hs, json={**ann, "title": "__check_ann__"})
        assert r.status_code == 200 and r.json()["survey_id"] == d["id"], r.text
        oc = (await db.execute(select(Cohort.id).where(Cohort.id != cohort_id).limit(1))).scalar()
        if oc is not None:
            other = Survey(cohort_id=oc, title="__check_survey__", public_token=secrets.token_urlsafe(32))
            db.add(other)
            await db.commit()
            r = httpx.post(an, headers=hs, json={**ann, "survey_id": other.id})
            assert r.status_code == 400, r.text
            r = httpx.patch(f"{an}/{aid}", headers=hs, json={**ann, "survey_id": other.id})
            assert r.status_code == 400, r.text
        assert httpx.post(an, headers=hs, json={**ann, "survey_id": 0}).status_code == 400
        r = httpx.patch(f"{an}/{aid}", headers=hs, json={**ann, "survey_id": None})
        assert r.status_code == 200 and r.json()["survey_id"] is None, r.text
        print("  OK  다른 기수·없는 설문 400, 수정 때 안 보내면 유지·null 이면 떼기")
    finally:
        await db.rollback()
        if aids:
            await db.execute(Announcement.__table__.delete().where(Announcement.id.in_(aids)))
        await db.execute(Announcement.__table__.delete().where(Announcement.title == "__check_ann__"))
        ids = sids + ([other.id] if other is not None and other.id else [])
        if ids:
            await db.execute(Survey.__table__.delete().where(Survey.id.in_(ids)))
        await db.commit()


async def block_reselect(db, cohort_id):
    """9) 선택지 지운 뒤 "다시 골라주세요" — 고른 사람의 구독에만 (실명·익명), 완전 익명·수정 불가는 안 보냄 + 저장 HTTP 가 받는다"""
    from app.models import PushSubscription
    from app.routers.surveys_manage import push_reselect
    from app.services.survey_identity import anon_key

    class FakeRedis:
        def __init__(self):
            self.jobs = []

        async def enqueue_job(self, name, **kw):
            self.jobs.append((name, kw))
    m1, m2, m3 = (await db.execute(select(Member.id).where(Member.is_active.is_(True))
                                   .order_by(Member.id).limit(3))).scalars().all()
    q = {"id": "q_pick0001", "type": "single", "title": "날짜", "description": "", "image": None, "required": True,
         "hidden": False, "config": {"options": [{"id": "o_a0000001", "label": "A"}, {"id": "o_b0000001", "label": "B"}]}}
    schema = {"pages": [{"id": "p_page01", "title": "", "description": "", "questions": [q]}]}
    snap = {"audience": {"member_ids": [m1, m2, m3], "user_ids": []}}
    svs = {a: Survey(cohort_id=cohort_id, title="__check_survey__", public_token=secrets.token_urlsafe(32), status="OPEN",
                     schema=schema, snapshot=snap, anonymity=a) for a in ("NAMED", "ANON", "ANON_STRICT")}
    noedit = Survey(cohort_id=cohort_id, title="__check_survey__", public_token=secrets.token_urlsafe(32), status="OPEN",
                    schema=schema, snapshot=snap, allow_edit=False)
    db.add_all([*svs.values(), noedit])
    await db.flush()
    for a, sv in [*svs.items(), ("NAMED", noedit)]:
        for m, o in ((m1, "o_a0000001"), (m2, "o_b0000001")):
            ident = {"member_id": m} if a == "NAMED" else {"anon_key": anon_key(sv.id, "MEMBER", m)} if a == "ANON" else {}
            db.add(SurveyResponse(survey_id=sv.id, respondent_kind="MEMBER", answers={"q_pick0001": {"option": o}}, **ident))
    subs = [PushSubscription(member_id=m, endpoint=f"https://x/__chk_rs{m}", p256dh="a", auth="b") for m in (m1, m2, m3)]
    db.add_all(subs)
    await db.flush()
    sub1 = subs[0].id
    ids = [x.id for x in (*svs.values(), noedit)]
    await db.commit()
    try:
        for a, sv in svs.items():
            rd = FakeRedis()
            n = await push_reselect(db, sv, ["q_pick0001/o_a0000001"], rd)
            if a == "ANON_STRICT":
                assert n == 0 and not rd.jobs, "완전 익명은 사람을 못 찾는다"
                continue
            assert len(rd.jobs) == 1 and rd.jobs[0][0] == "task_send_push", (a, rd.jobs)
            kw = rd.jobs[0][1]
            assert kw["subscription_ids"] == [sub1], (a, kw)  # A 고른 m1 만
            assert kw["payload"] == {"title": "설문 선택지가 바뀌었어요 — __check_survey__", "body": "다시 확인해 주세요",
                                     "url": f"/member/surveys/{sv.id}", "tag": f"survey-{sv.id}-reselect"}, kw
        rd = FakeRedis()
        assert await push_reselect(db, noedit, ["q_pick0001/o_a0000001"], rd) == 0 and not rd.jobs, "수정 불가 설문"
        print("  OK  다시 골라주세요: 실명·익명은 고른 사람만, 완전 익명·수정 불가는 안 보냄")
        user = (await db.execute(select(User).where(User.is_active == True, User.cohort_id == cohort_id,
                                                    User.role.in_(("admin", "manager"))).order_by(User.id))).scalars().first()
        hs = {"Authorization": "Bearer " + jwt.encode(
            {"sub": user.username, "uid": user.id, "role": "manager", "cohort_id": cohort_id, "exp": int(time.time()) + 600},
            settings.JWT_SECRET_KEY, algorithm=settings.JWT_ALGORITHM)}
        mg = "http://localhost:8000/api/v1/surveys/manage"
        sid = svs["ANON_STRICT"].id  # 구독이 있어도 큐에 안 들어가는 쪽으로 HTTP 저장 확인
        d = httpx.get(f"{mg}/{sid}", headers=hs).json()
        from app.schemas.survey import SurveySettings
        sett = {k: d[k] for k in SurveySettings.model_fields}
        r = httpx.put(f"{mg}/{sid}", headers=hs, json={"base_version": d["schema_version"], "title": d["title"],
                      "description": "", "schema": d["schema"], "settings": sett, "acks": [],
                      "notify_reselect": ["q_pick0001/o_a0000001"]})
        assert r.status_code == 200, r.text
        print("  OK  저장 HTTP 가 notify_reselect 를 받는다")
    finally:
        await db.rollback()
        await db.execute(SurveyResponse.__table__.delete().where(SurveyResponse.survey_id.in_(ids)))
        await db.execute(Survey.__table__.delete().where(Survey.id.in_(ids)))
        await db.execute(PushSubscription.__table__.delete().where(PushSubscription.endpoint.like("https://x/__chk_rs%")))
        await db.commit()



async def _final_ctx(db, cohort_id, n=3):
    """최종 점검 블록 공용 — 계정 있는 기수원 n명 토큰 + 운영진 토큰 (그런 기수를 찾아서)."""
    staffed = select(User.cohort_id).where(User.is_active == True, User.role.in_(("admin", "manager")))
    cohort_id = (await db.execute(select(Member.cohort_id).join(GenerationAccount, GenerationAccount.member_id == Member.id)
                                  .where(Member.is_active.is_(True), GenerationAccount.is_active.is_(True),
                                         Member.cohort_id.in_(staffed))
                                  .group_by(Member.cohort_id).having(func.count() >= n)
                                  .order_by(Member.cohort_id.desc()).limit(1))).scalar() or cohort_id
    rows = (await db.execute(select(GenerationAccount.member_id, GenerationAccount.username)
                             .join(Member, Member.id == GenerationAccount.member_id)
                             .where(Member.cohort_id == cohort_id, Member.is_active.is_(True), GenerationAccount.is_active.is_(True))
                             .order_by(Member.id).limit(n))).all()
    user = (await db.execute(select(User).where(User.is_active == True, User.cohort_id == cohort_id,
                                                User.role.in_(("admin", "manager"))).order_by(User.id))).scalars().first()
    if len(rows) < n or user is None:
        return None

    def tok(claims):
        return {"Authorization": "Bearer " + jwt.encode({**claims, "cohort_id": cohort_id, "exp": int(time.time()) + 600},
                                                        settings.JWT_SECRET_KEY, algorithm=settings.JWT_ALGORITHM)}
    mem = [(m, tok({"sub": u, "member_id": m, "account_type": "generation"})) for m, u in rows]
    return mem, tok({"sub": user.username, "uid": user.id, "role": "manager"})


_MG = "http://localhost:8000/api/v1/surveys/manage"
_ME = "http://localhost:8000/api/v1/surveys/me"


def _text_q(qid="q_text01", required=True):
    return {"id": qid, "type": "short", "title": "한마디", "description": "", "image": None, "required": required,
            "hidden": False, "config": {}}


def _mk(hs, ids, questions, **over):
    """만들기 → 저장 → (open=False 가 아니면) 시작. 최신 설문 dict 반환."""
    from app.schemas.survey import SurveySettings
    do_open = over.pop("open", True)
    r = httpx.post(_MG, headers=hs, json={"preset_key": "blank"})
    assert r.status_code == 201, r.text
    d = r.json()
    ids.append(d["id"])
    schema = {"pages": [{"id": "p_page01", "title": "", "description": "", "questions": questions}]}
    sett = {k: d[k] for k in SurveySettings.model_fields} | over
    r = httpx.put(f"{_MG}/{d['id']}", headers=hs, json={"base_version": d["schema_version"], "title": "__check_survey__",
                                                        "description": "", "schema": schema, "settings": sett, "acks": []})
    assert r.status_code == 200, r.text
    if do_open:
        r = httpx.post(f"{_MG}/{d['id']}/open", headers=hs, json={})
        assert r.status_code == 200, r.text
    return httpx.get(f"{_MG}/{d['id']}", headers=hs).json()


def _save(hs, d, *, schema=None, acks=(), title=None, **over):
    from app.schemas.survey import SurveySettings
    sett = {k: d[k] for k in SurveySettings.model_fields} | over
    return httpx.put(f"{_MG}/{d['id']}", headers=hs, json={
        "base_version": d["schema_version"], "title": d["title"] if title is None else title,
        "description": d.get("description") or "", "schema": schema or d["schema"], "settings": sett, "acks": list(acks)})


async def _cleanup(db, ids):
    import os
    await db.rollback()
    names = (await db.execute(select(SurveyFile.stored_name).where(SurveyFile.survey_id.in_(ids)))).scalars().all() if ids else []
    for i in ids:
        await db.execute(Survey.__table__.delete().where(Survey.id == i))
    await db.commit()
    for n in names:
        try:
            os.remove(f"/app/files/uploads/survey/{n}")
        except OSError:
            pass


async def block_strengthen(db, cohort_id):
    """10) 응답이 있는데 익명 강화 — 기존 응답도 변환: 중복 표 없음, 완전 익명이면 식별값 전부 지움"""
    import os
    from zoneinfo import ZoneInfo
    c = await _final_ctx(db, cohort_id, 2)
    if c is None:
        print("  SKIP 계정 있는 기수원 2명/운영진 없음")
        return
    ((a, ha), (b, hb)), hs = c
    ids = []
    try:
        fq = {"id": "q_file001", "type": "file", "title": "파일", "description": "", "image": None, "required": False,
              "hidden": False, "config": {"accept": "ANY", "max_mb": 5}}
        d = _mk(hs, ids, [_text_q(), fq])
        sid = d["id"]
        up = httpx.post(f"{_ME}/{sid}/files", headers=ha, data={"question_id": "q_file001"},
                        files={"file": ("내이름_보고서.txt", b"hi", "text/plain")})
        assert up.status_code == 201, up.text
        fid = up.json()["id"]
        assert httpx.put(f"{_ME}/{sid}/response", headers=ha, json={"answers": {
            "q_text01": {"text": "a1"}, "q_file001": {"file_ids": [fid]}}}).status_code == 200
        assert httpx.put(f"{_ME}/{sid}/response", headers=hb, json={"answers": {"q_text01": {"text": "b1"}}}).status_code == 200
        r = _save(hs, d, anonymity="ANON")
        assert r.status_code == 409 and [x["kind"] for x in r.json()["needs_ack"]] == ["anonymity_strengthened"], r.text
        r = _save(hs, d, anonymity="ANON", acks=[{"kind": "anonymity_strengthened", "ref": "anonymity:ANON_STRICT"}])
        assert r.status_code == 409, "다른 단계로 한 확인은 무효"
        r = _save(hs, d, anonymity="ANON", acks=[{"kind": "anonymity_strengthened", "ref": "anonymity:ANON"}])
        assert r.status_code == 200, r.text
        db.expire_all()
        rows = (await db.execute(select(SurveyResponse).where(SurveyResponse.survey_id == sid))).scalars().all()
        assert len(rows) == 2 and all(x.anon_key and x.member_id is None and x.user_id is None for x in rows), rows
        g = httpx.get(f"{_ME}/{sid}", headers=ha).json()
        assert g["submitted"] and g["my_response"]["answers"]["q_text01"] == {"text": "a1"}, g
        lst = httpx.get(f"{_MG}/{sid}/responses", headers=hs).json()
        assert "내이름" not in str(lst) and "name" not in lst["items"][0], lst
        from email.utils import formatdate
        dl = httpx.get(f"{_MG}/{sid}/files/{fid}", headers=hs)
        stored = (await db.execute(select(SurveyFile.stored_name).where(SurveyFile.id == fid))).scalar()
        st = os.stat(f"/app/files/uploads/survey/{stored}")
        assert dl.status_code == 200 and dl.headers["last-modified"] != formatdate(st.st_mtime, usegmt=True), dl.headers
        assert "15:00:00 GMT" in dl.headers["last-modified"], dl.headers  # 한국 0시 = 전날 15시 GMT
        assert httpx.put(f"{_ME}/{sid}/response", headers=ha, json={"answers": {
            "q_text01": {"text": "a2"}, "q_file001": {"file_ids": [fid]}}}).status_code == 200
        db.expire_all()
        assert (await db.execute(select(func.count()).select_from(SurveyResponse)
                                 .where(SurveyResponse.survey_id == sid))).scalar() == 2, "재제출 = 수정 (행 2개)"
        print("  OK  실명→익명(확인): anon_key 로 바뀌어 내 응답 보임, 재제출은 수정(행 2개), 파일 이름 숨김")

        d = httpx.get(f"{_MG}/{sid}", headers=hs).json()
        r = _save(hs, d, anonymity="ANON_STRICT", acks=[{"kind": "anonymity_strengthened", "ref": "anonymity:ANON_STRICT"}])
        assert r.status_code == 200, r.text
        db.expire_all()
        rows = (await db.execute(select(SurveyResponse).where(SurveyResponse.survey_id == sid))).scalars().all()
        kst = ZoneInfo("Asia/Seoul")
        assert len(rows) == 2 and all(x.anon_key is None and x.member_id is None and x.user_id is None and x.updated_at is None
                                      and x.edit_count is None and x.submitted_at.astimezone(kst).hour == 0
                                      and x.submitted_at.astimezone(kst).minute == 0 for x in rows), rows
        ps = (await db.execute(select(SurveyParticipation.member_id).where(SurveyParticipation.survey_id == sid))).scalars().all()
        assert sorted(ps) == sorted([a, b]), ps
        f = (await db.execute(select(SurveyFile).where(SurveyFile.survey_id == sid))).scalars().one()
        k = f.created_at.astimezone(kst)
        assert f.uploaded_by_id is None and f.guest_token_hash is None and (k.hour, k.minute) == (0, 0), f.created_at
        assert os.stat(f"/app/files/uploads/survey/{f.stored_name}").st_mtime == k.timestamp()
        g = httpx.get(f"{_ME}/{sid}", headers=ha).json()
        assert g["submitted"] and g["my_response"] is None, g
        r = httpx.put(f"{_ME}/{sid}/response", headers=ha, json={"answers": {"q_text01": {"text": "a3"}}})
        assert r.status_code == 409, r.text
        r = _save(hs, httpx.get(f"{_MG}/{sid}", headers=hs).json(), anonymity="ANON")
        assert r.status_code == 422 and r.json()["blocked"][0]["kind"] == "anonymity_weakened", r.text
        print("  OK  익명→완전 익명(확인): 참여 기록 2행, 식별값·수정 기록 없음, 시각 한국 0시, 재제출 409, 약화는 막힘")
    finally:
        await _cleanup(db, ids)


async def block_live_save(db, cohort_id):
    """11) 시작된 설문 저장 — 명단 갱신(새 질문 후보·고른 대상 추가), 구조 검사 422, 예약 검사, 마감 바뀌면 리마인드 초기화"""
    from datetime import datetime, timedelta, timezone
    from app.routers.surveys_manage import _picked
    c = await _final_ctx(db, cohort_id, 3)
    if c is None:
        print("  SKIP 계정 있는 기수원 3명/운영진 없음")
        return
    ((a, ha), (b, hb), (x, hx)), hs = c
    ids = []
    try:
        d = _mk(hs, ids, [_text_q()])
        sid = d["id"]
        assert httpx.put(f"{_ME}/{sid}/response", headers=ha, json={"answers": {"q_text01": {"text": "a"}}}).status_code == 200
        pq = {"id": "q_ppl0001", "type": "people", "title": "한 명", "description": "", "image": None, "required": True,
              "hidden": False, "config": {"source": "COHORT", "session_id": None, "count_mode": "EXACT", "count": 1,
                                          "exclude_self": True}}
        schema = copy.deepcopy(d["schema"])
        schema["pages"][0]["questions"].append(pq)
        r = _save(hs, d, schema=schema)
        assert r.status_code == 200, r.text
        g = httpx.get(f"{_ME}/{sid}", headers=hb).json()
        cids = [c_["id"] for c_ in g["candidates"].get("q_ppl0001", [])]
        assert a in cids and b not in cids, g["candidates"]
        r = httpx.put(f"{_ME}/{sid}/response", headers=hb, json={"answers": {"q_text01": {"text": "b"}, "q_ppl0001": {"ids": [a]}}})
        assert r.status_code == 200, r.text
        print("  OK  시작 뒤 사람 질문 추가(응답 있음) → 후보 생김, 제출 됨")

        d = httpx.get(f"{_MG}/{sid}", headers=hs).json()
        bad = copy.deepcopy(d["schema"])
        bad["pages"][0]["questions"].append(_text_q())  # ID 중복
        r = _save(hs, d, schema=bad)
        assert r.status_code == 422 and any("중복" in e for e in r.json()["errors"]), r.text
        await db.execute(Survey.__table__.update().where(Survey.id == sid).values(reminded_at=func.now()))
        await db.commit()
        later = (datetime.now(timezone.utc) + timedelta(days=3)).isoformat()
        r = _save(hs, d, closes_at=later, acks=[{"kind": "closes_earlier", "ref": "closes_at"}])  # 마감 없음 → 생김 = 앞당김
        assert r.status_code == 200, r.text
        db.expire_all()
        assert (await db.execute(select(Survey.reminded_at).where(Survey.id == sid))).scalar() is None
        print("  OK  시작된 설문 구조 오류 저장 422 {errors}, 마감 바꾸면 reminded_at 초기화")

        # 시작 뒤 고른 사람이 비활성돼도 기존 질문 때문에 저장이 막히지 않는다 (새 질문만 검사)
        pick = {"id": "q_pick0001", "type": "people", "title": "골라", "description": "", "image": None, "required": False,
                "hidden": False, "config": {"source": "PICK", "pick_ids": [a, b, x], "count_mode": "EXACT", "count": 1}}
        d = _mk(hs, ids, [_text_q(), pick])
        assert httpx.put(f"{_ME}/{d['id']}/response", headers=ha, json={"answers": {"q_text01": {"text": "a"}}}).status_code == 200
        await db.execute(Member.__table__.update().where(Member.id == x).values(is_active=False))
        await db.commit()
        try:
            r = _save(hs, d, title="__check_survey__ (고침)")
            assert r.status_code == 200, r.text
        finally:
            await db.execute(Member.__table__.update().where(Member.id == x).values(is_active=True))
            await db.commit()
        print("  OK  고른 사람이 시작 뒤 비활성돼도 제목 고치기 저장 200")

        d = _mk(hs, ids, [_text_q()], audience="SELECTED", audience_member_ids=[a])
        sid2 = d["id"]
        assert httpx.get(f"{_ME}/{sid2}", headers=hx).status_code == 403
        assert httpx.put(f"{_ME}/{sid2}/response", headers=ha, json={"answers": {"q_text01": {"text": "a"}}}).status_code == 200
        r = _save(hs, d, audience="SELECTED", audience_member_ids=[a, x])
        assert r.status_code == 200, r.text
        assert httpx.get(f"{_ME}/{sid2}", headers=hx).status_code == 200
        r = httpx.put(f"{_ME}/{sid2}/response", headers=hx, json={"answers": {"q_text01": {"text": "x"}}})
        assert r.status_code == 200, r.text
        r = httpx.post(f"{_MG}/{sid2}/refresh-snapshot", headers=hs)  # 응답 있어도 명단 다시 불러오기 = 병합
        assert r.status_code == 200 and x in r.json()["snapshot"]["audience"]["member_ids"], r.text
        print("  OK  고른 대상에 시작 뒤 추가 → 그 사람 응답 가능, 명단 다시 불러오기(응답 있음) 200")

        d = _mk(hs, ids, [_text_q()], open=False)
        assert _save(hs, d, title="").status_code == 200  # 작성 중은 빈 제목도 저장
        r = httpx.post(f"{_MG}/{d['id']}/schedule", headers=hs,
                       json={"opens_at": (datetime.now(timezone.utc) + timedelta(hours=1)).isoformat()})
        assert r.status_code == 400 and "제목" in r.text, r.text
        print("  OK  예약도 시작 검사 (빈 제목 400)")

        d = _mk(hs, ids, [_text_q()], audience="ANYONE", one_per_person=False)
        pub = f"http://localhost:8000/api/v1/public/surveys/{d['public_token']}/response"
        gt = secrets.token_urlsafe(24)
        for t in ("첫째", "둘째"):
            r = httpx.put(pub, json={"guest_token": gt, "guest_name": "손님", "answers": {"q_text01": {"text": t}}})
            assert r.status_code == 200, r.text
        db.expire_all()
        assert (await db.execute(select(func.count()).select_from(SurveyResponse)
                                 .where(SurveyResponse.survey_id == d["id"]))).scalar() == 2, "한 사람 한 번 끔 → 새 응답"
        print("  OK  한 사람 한 번 끔: 계정 없는 사람은 같은 기기로 두 번 내면 응답 2개")

        ans = {"q": {"option": "o_ab"}, "m": {"options": ["o_x"]}, "r": {"order": ["o_y", "o_z"]}}
        assert not _picked(ans, "q/o_a") and _picked(ans, "q/o_ab") and _picked(ans, "m/o_x") and _picked(ans, "r/o_z")
        assert not _picked({"t": {"text": "o_ab 좋아요"}}, "t/o_ab"), "글자 답에 ID 가 들어 있어도 고른 게 아니다"
        print("  OK  다시 골라주세요 대상: 선택지 ID 정확히 일치만")
    finally:
        await _cleanup(db, ids)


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
            print("[5] 응답자 API 익명 (HTTP)")
            await db.rollback()
            await block_anon_http(db)
            print("[6] 공개 링크 (HTTP)")
            await db.rollback()
            await block_public_http(db)
            print("[7] cron task_survey_tick")
            await db.rollback()
            await block_tick(db, cohort_id)
            print("[8] 공지에 설문 붙이기 (HTTP)")
            await db.rollback()
            await block_announcement_http(db)
            print("[9] 선택지 바뀜 알림")
            await db.rollback()
            await block_reselect(db, cohort_id)
            print("[10] 익명 강화 — 기존 응답 변환")
            await db.rollback()
            await block_strengthen(db, cohort_id)
            print("[11] 시작된 설문 저장 — 명단 갱신·검사")
            await db.rollback()
            await block_live_save(db, cohort_id)
        finally:
            await db.rollback()  # 위 블록이 만든 행은 전부 버린다
        # rollback 으로 안 지워지는 것 방지: 남은 흔적 확인
        left = (await db.execute(select(Survey.id).where(Survey.title == "__check_survey__"))).scalars().all()
        assert not left, f"정리 실패: {left}"
    print("ALL OK")


if __name__ == "__main__":
    asyncio.run(main())
