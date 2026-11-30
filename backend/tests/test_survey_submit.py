"""제출·시작 검사 — 가짜 DB (QA 2라운드 G3-B1·B3·B7, G1-B1, G3-B10)."""
import asyncio
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from app.audit_hook import _entity_label
from app.routers import surveys_me as me
from app.routers.surveys_manage import _check_counts, _validate_open
from app.services.survey_answers import RespondentCtx


class _Res:
    def __init__(self, n):
        self.n = n

    def scalar_one_or_none(self):
        return None

    def scalar(self):
        return self.n


class FakeDb:
    def __init__(self, n=0):
        self.n, self.added = n, []

    async def execute(self, q):
        return _Res(self.n)

    def add(self, x):
        self.added.append(x)

    async def flush(self):
        pass

    async def commit(self):
        pass


def survey(**kw):
    base = dict(id=1, status="OPEN", closes_at=None, anonymity="NAMED", allow_edit=True, one_per_person=True,
                max_responses=None, schema_version=3, confirm_message="ok", snapshot={},
                schema={"pages": [{"id": "p_aa", "questions": [{"id": "q_aa", "type": "short", "config": {}}]}]})
    return SimpleNamespace(**{**base, **kw})


CTX = RespondentCtx(kind="MEMBER", member_id=7, cohort_id=1)
BODY = {"answers": {"q_aa": {"text": "hi"}}}


def run(c):
    return asyncio.run(c)


def test_cap_reached_closes_survey():  # G3-B3 — N명째 제출이 설문을 마감
    s = survey(max_responses=2)
    assert run(me.save_response(FakeDb(n=1), s, BODY, CTX))["ok"]
    assert s.status == "CLOSED" and s.closed_at is not None


def test_over_cap_says_closed():
    with pytest.raises(HTTPException) as e:
        run(me.save_response(FakeDb(n=2), survey(max_responses=2), BODY, CTX))
    assert e.value.status_code == 409 and e.value.detail == "마감됐어요"


def test_below_cap_stays_open():
    s = survey(max_responses=3)
    run(me.save_response(FakeDb(n=1), s, BODY, CTX))
    assert s.status == "OPEN"


def test_paused_submit_message():  # G3-B7
    with pytest.raises(HTTPException) as e:
        run(me.save_response(FakeDb(), survey(status="PAUSED"), BODY, CTX))
    assert "잠시 멈춘" in e.value.detail


def test_changed_while_answering_409():  # G3-B2 — 본 버전과 다르고 못 본 질문이 있으면
    s = survey(schema={"pages": [{"id": "p_aa", "questions": [
        {"id": "q_aa", "type": "short", "config": {}}, {"id": "q_bb", "type": "short", "config": {}}]}]})
    r = run(me.save_response(FakeDb(), s, {**BODY, "schema_version": 2, "seen": ["q_aa"]}, CTX))
    assert r.status_code == 409 and b'"added":["q_bb"]' in r.body
    # 같은 버전 · 버전 안 보냄(옛 화면) · 바뀌었어도 본 것과 같으면 그대로 저장
    assert run(me.save_response(FakeDb(), survey(), {**BODY, "schema_version": 2, "seen": ["q_aa"]}, CTX))["ok"]
    assert run(me.save_response(FakeDb(), s, BODY, CTX))["ok"]


def test_open_needs_a_question():  # G3-B1 — 안내 글만 있으면 시작 막음
    s = SimpleNamespace(title="t", audience="MEMBERS", cohort_id=1, schema={"pages": [{"id": "p_aa", "questions": [
        {"id": "q_aa", "type": "info", "config": {}}]}]})
    assert any("질문이 없어요" in e for e in run(_validate_open(None, s)))
    assert not any("질문이 없어요" in e for e in run(_validate_open(None, s, title=False)))  # 시작된 설문 저장은 막지 않음
    s.schema["pages"][0]["questions"].append({"id": "q_bb", "type": "short", "config": {}})
    assert run(_validate_open(None, s)) == []


def test_candidate_shortage_mentions_self():  # G3-B10
    s = SimpleNamespace(schema={"pages": [{"id": "p_aa", "questions": [{"id": "q_aa", "type": "people", "title": "두 명", "config": {
        "source": "PICK", "count": 2, "exclude_self": True}}]}]})
    _, errs = run(_check_counts(None, s, {"candidates": {"q_aa": [1, 2]}}))
    assert errs == ["'두 명': 후보가 2명이라 본인을 빼면 1명뿐이에요. 2명을 고를 수 없어요."]


def test_audit_label_fits_column():  # G1-B1 — 200자 제목 + "(설문)" 이 varchar(200) 을 넘어 저장이 500
    label = _entity_label("surveys", {"title": "가" * 200})
    assert len(label) <= 200 and label.endswith("…(설문)")
    assert _entity_label("surveys", {"title": "짧은 제목"}) == "짧은 제목(설문)"
