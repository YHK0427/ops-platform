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


def test_access_log_hides_who_on_survey_respondent_paths():
    from types import SimpleNamespace
    from app.access_log import _row

    def req(path):
        return SimpleNamespace(url=SimpleNamespace(path=path), method="PUT", query_params={}, client=None,
                               headers={"user-agent": "UA", "cf-connecting-ip": "1.2.3.4"},
                               scope={"actor": {"member_id": 3, "username": "송하린", "cohort_id": 1}})

    for p in ("/api/v1/surveys/me/12/response", "/api/v1/surveys/me/12/files", "/api/v1/surveys/me",
              "/api/v1/public/surveys/tok/response"):
        r = _row(req(p), 200, 0.0, None)
        assert (r["actor_kind"], r["actor_username"], r["actor_label"], r["ip"], r["user_agent"]) == \
            ("anon", None, None, None, None), p
    r = _row(req("/api/v1/surveys/manage/12"), 200, 0.0, None)  # 운영진 화면·다른 경로는 그대로
    assert r["actor_username"] == "송하린" and r["ip"] == "1.2.3.4"


def test_strict_participation_date_is_korean_date(monkeypatch):
    """완전 익명 '냈다' 기록 날짜 — 한국 새벽 1시 반(UTC 전날 16:30) 제출은 한국 날짜(12/1)."""
    import asyncio
    from datetime import date, datetime, timezone
    from types import SimpleNamespace
    from app.models import SurveyParticipation
    from app.routers import surveys_me as me
    from app.services.survey_answers import RespondentCtx

    async def no(*_a, **_k):
        return False

    async def none(*_a, **_k):
        return {}

    monkeypatch.setattr(me, "_now", lambda: datetime(2026, 11, 30, 16, 30, tzinfo=timezone.utc))
    monkeypatch.setattr(me, "_participated", no)
    monkeypatch.setattr(me, "_candidate_names", none)
    added = []

    class DB:
        def add(self, o):
            added.append(o)

        async def flush(self):
            pass

        async def commit(self):
            pass

    s = SimpleNamespace(id=1, status="OPEN", closes_at=None, anonymity="ANON_STRICT", one_per_person=True,
                        allow_edit=False, max_responses=None, schema={"pages": []}, schema_version=1, confirm_message=None)
    ctx = RespondentCtx(kind="MEMBER", member_id=3, cohort_id=1)
    assert asyncio.run(me.save_response(DB(), s, {"answers": {}}, ctx))["ok"]
    part = next(o for o in added if isinstance(o, SurveyParticipation))
    assert part.submitted_date == date(2026, 12, 1)
