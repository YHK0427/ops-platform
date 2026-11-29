"""설문 기능 self-check (dev DB, 만든 행은 끝에 정리).

    docker exec -e PYTHONPATH=/app -w /app opsbundle-backend-1 python scripts/check_survey_flow.py

블록마다 async 함수 하나 — main() 이 순서대로 부른다. 다음 작업들이 블록을 덧붙인다.
1) 테이블 제약: 실명 응답 중복 / 상점 활성 중복 / 참여 기록 중복
"""
import asyncio
import secrets

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError

from app.database import AsyncSessionLocal
from app.models import Cohort, Member, Survey, SurveyParticipation, SurveyResponse, SurveyReward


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


async def main():
    async with AsyncSessionLocal() as db:
        cohort_id = (await db.execute(select(Cohort.id).order_by(Cohort.id.desc()))).scalars().first()
        member_id = (await db.execute(select(Member.id).where(Member.cohort_id == cohort_id))).scalars().first()
        assert cohort_id and member_id, "dev DB 에 기수·멤버가 있어야 함"
        try:
            print("[1] 테이블 제약")
            await block_tables(db, cohort_id, member_id)
        finally:
            await db.rollback()  # 위 블록이 만든 행은 전부 버린다
        # rollback 으로 안 지워지는 것 방지: 남은 흔적 확인
        left = (await db.execute(select(Survey.id).where(Survey.title == "__check_survey__"))).scalars().all()
        assert not left, f"정리 실패: {left}"
    print("ALL OK")


if __name__ == "__main__":
    asyncio.run(main())
