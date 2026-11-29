"""상점 지급·취소 — 장부 라우터와 설문 상점이 함께 쓴다. commit 은 호출자 몫."""
from app.models import Ledger, Member
from app.schemas.ledger import LedgerType
from app.services.ledger_utils import recalculate_deposit_after


async def apply_merit(db, member: Member, delta: int, reason: str, username: str, session_id: int | None) -> Ledger:
    member.total_plus_score += delta
    member.net_score = member.total_plus_score + member.total_minus_score
    entry = Ledger(
        member_id=member.id,
        type=LedgerType.MERIT,
        amount_krw=0,
        score_delta=delta,
        description=reason,
        deposit_after=0,  # recalculate 에서 보정
        created_by=username[:20],
        session_id=session_id,
    )
    db.add(entry)
    await db.flush()
    await recalculate_deposit_after(db, member.id)
    return entry


async def revert_ledger(db, ledger: Ledger) -> None:
    """점수 효과를 되돌리고 행을 지운다 (멤버는 ledger.member_id 로 조회)."""
    member = await db.get(Member, ledger.member_id, with_for_update=True)  # 동시 지급·취소가 점수를 덮어쓰지 않게
    if ledger.score_delta > 0:
        member.total_plus_score = max(0, member.total_plus_score - ledger.score_delta)
    elif ledger.score_delta < 0:
        member.total_minus_score = min(0, member.total_minus_score - ledger.score_delta)
    if ledger.score_delta != 0:
        member.net_score = member.total_plus_score + member.total_minus_score
    member_id = ledger.member_id
    await db.delete(ledger)
    await db.flush()
    await recalculate_deposit_after(db, member_id)
