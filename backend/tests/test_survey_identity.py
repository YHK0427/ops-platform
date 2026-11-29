from app.config import settings
from app.services import survey_identity as si


def test_anon_key_stable_and_distinct():
    a = si.anon_key(1, "MEMBER", 5)
    assert a == si.anon_key(1, "MEMBER", 5)
    assert a != si.anon_key(1, "STAFF", 5)
    assert a != si.anon_key(2, "MEMBER", 5)
    assert a != si.anon_key(1, "MEMBER", 6)
    assert len(si.guest_hash("t")) == 64


def test_anon_key_not_reversible_without_secret(monkeypatch):
    a = si.anon_key(1, "MEMBER", 5)
    monkeypatch.setattr(settings, "JWT_SECRET_KEY", "other-secret")
    assert si.anon_key(1, "MEMBER", 5) != a
