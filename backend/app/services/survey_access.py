"""설문 응답 대상 규칙 — 응답 API(surveys_me·surveys_public)와 공지에 붙은 설문 요약(notifications)이 같이 쓴다."""
import random

VISIBLE = ("OPEN", "PAUSED", "CLOSED")  # 응답자에게 보이는 상태 (시작 전·작성 중은 안 보임)


def rid(ctx):
    """응답자 식별값 — 계정 없는 사람은 브라우저 토큰 해시."""
    if ctx.kind == "GUEST":
        return ctx.guest_hash
    return ctx.member_id if ctx.kind == "MEMBER" else ctx.user_id


def in_audience(s, ctx) -> bool:
    if s.audience == "ANYONE":
        return True
    aud = (s.snapshot or {}).get("audience") or {}
    return rid(ctx) in aud.get("member_ids" if ctx.kind == "MEMBER" else "user_ids", [])


def can_answer(s, ctx) -> bool:
    """/surveys/me/{id} 가 이 사람에게 열리는가 (_survey 조회 조건 + 대상)."""
    return (s.cohort_id == ctx.cohort_id and s.deleted_at is None and s.status in VISIBLE
            and s.snapshot is not None and in_audience(s, ctx))


def view_rng(s, who) -> random.Random:
    """섞기 순서를 응답자마다 고정 — 다시 불러와도 같은 순서. 설문을 고치면(schema_version) 새로 섞는다."""
    return random.Random(f"{s.id}:{s.schema_version}:{who}")
