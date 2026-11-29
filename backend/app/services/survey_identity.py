"""설문 익명 키 — 응답자와 응답을 잇지 못하게 HMAC 으로만 식별한다."""
import hashlib
import hmac

from app.config import settings


def anon_key(survey_id: int, kind: str, rid: int) -> str:
    msg = f"survey:{survey_id}:{kind}:{rid}".encode()
    return hmac.new(settings.JWT_SECRET_KEY.encode(), msg, hashlib.sha256).hexdigest()


def guest_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()
