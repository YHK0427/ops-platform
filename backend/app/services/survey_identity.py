"""설문 익명 키 — 응답자와 응답을 잇지 못하게 HMAC 으로만 식별한다."""
import hashlib
import hmac

from app.config import settings


def anon_key(survey_id: int, kind: str, rid: int) -> str:
    msg = f"survey:{survey_id}:{kind}:{rid}".encode()
    return hmac.new(settings.JWT_SECRET_KEY.encode(), msg, hashlib.sha256).hexdigest()


def guest_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def kst_midnight(dt):
    """완전 익명 시각 — 한국 날짜의 0시 (UTC 로 자르면 새벽 0~9시가 하루 전 날짜로 보인다)."""
    from zoneinfo import ZoneInfo
    return dt.astimezone(ZoneInfo("Asia/Seoul")).replace(hour=0, minute=0, second=0, microsecond=0)
