import copy

import pytest

from app.services.survey_diff import apply_acks, classify


def _schema(options=None, qtype="single", extra_q=None, config=None):
    cfg = {"options": options if options is not None else [
        {"id": "o_aa", "label": "참가"}, {"id": "o_bb", "label": "불참"}]}
    cfg.update(config or {})
    qs = [{"id": "q_aa", "type": qtype, "title": "참가하나요?", "required": False, "config": cfg}]
    qs += extra_q or []
    return {"pages": [{"id": "p_aa", "title": "기본", "questions": qs}]}


def kinds(chs):
    return sorted(c.kind for c in chs)


def test_label_change_is_free():
    old = _schema()
    new = copy.deepcopy(old)
    new["pages"][0]["questions"][0]["config"]["options"][0]["label"] = "참석"
    assert classify(old, new, {}, {}) == ([], [])


def test_add_question_is_free():
    old = _schema()
    new = copy.deepcopy(old)
    new["pages"][0]["questions"].insert(0, {"id": "q_bb", "type": "short", "title": "x", "config": {}})
    assert classify(old, new, {}, {}) == ([], [])


def test_delete_option_with_answers_needs_ack_and_hides():
    old = _schema()
    new = copy.deepcopy(old)
    del new["pages"][0]["questions"][0]["config"]["options"][1]
    ack, blocked = classify(old, new, {}, {})
    assert blocked == [] and kinds(ack) == ["option_removed"]
    assert ack[0].detail["label"] == "불참"
    with pytest.raises(ValueError):
        apply_acks(old, new, [])
    out = apply_acks(old, new, [{"kind": ack[0].kind, "ref": ack[0].ref}])
    opts = out["pages"][0]["questions"][0]["config"]["options"]
    assert opts[1]["id"] == "o_bb" and opts[1]["deleted"] is True
    assert len(new["pages"][0]["questions"][0]["config"]["options"]) == 1  # 입력 불변


def test_delete_question_hides():
    old = _schema(extra_q=[{"id": "q_bb", "type": "short", "title": "이름", "config": {}}])
    new = copy.deepcopy(old)
    del new["pages"][0]["questions"][1]
    ack, _ = classify(old, new, {}, {})
    assert kinds(ack) == ["question_removed"] and ack[0].detail["title"] == "이름"
    out = apply_acks(old, new, [{"kind": ack[0].kind, "ref": ack[0].ref}])
    q = out["pages"][0]["questions"][1]
    assert q["id"] == "q_bb" and q["hidden"] is True


def test_type_change_blocked():
    old = _schema()
    new = copy.deepcopy(old)
    new["pages"][0]["questions"][0]["type"] = "multi"
    assert kinds(classify(old, new, {}, {})[1]) == ["type_changed"]


def test_made_required_and_count_reduced():
    old = _schema(qtype="multi", config={"max": 3})
    new = copy.deepcopy(old)
    q = new["pages"][0]["questions"][0]
    q["required"] = True
    q["config"]["max"] = 2
    assert kinds(classify(old, new, {}, {})[0]) == ["count_reduced", "made_required"]


def test_roster_and_team_session_blocked():
    old = _schema(qtype="people", config={"source": "COHORT", "exclude_ids": [1]})
    new = copy.deepcopy(old)
    new["pages"][0]["questions"][0]["config"]["source"] = "STAFF"
    assert kinds(classify(old, new, {"team_session_id": 1}, {"team_session_id": 2})[1]) == [
        "roster_changed", "team_session_changed"]


def test_anon_to_named_blocked():
    s = _schema()
    assert kinds(classify(s, s, {"anonymity": "ANON"}, {"anonymity": "NAMED"})[1]) == ["anonymity_weakened"]
    assert kinds(classify(s, s, {"anonymity": "ANON_STRICT"}, {"anonymity": "ANON"})[1]) == ["anonymity_weakened"]


def test_named_to_anon_needs_ack():
    s = _schema()
    for o, n in (("NAMED", "ANON"), ("NAMED", "ANON_STRICT"), ("ANON", "ANON_STRICT")):
        a, b = classify(s, s, {"anonymity": o}, {"anonymity": n})
        assert kinds(a) == ["anonymity_strengthened"] and b == [], (o, n)
    assert classify(s, s, {"anonymity": "ANON"}, {"anonymity": "ANON"}) == ([], [])


def test_closes_earlier_and_audience_reduced():
    s = _schema()
    a, _ = classify(s, s, {"closes_at": "2026-12-10T00:00:00+00:00", "audience": "MEMBERS_STAFF"},
                    {"closes_at": "2026-12-01T00:00:00+00:00", "audience": "MEMBERS"})
    assert kinds(a) == ["audience_reduced", "closes_earlier"]
    a, _ = classify(s, s, {"closes_at": "2026-12-10T00:00:00Z"}, {"closes_at": None})
    assert a == []
    a, _ = classify(s, s, {"closes_at": None}, {"closes_at": "2026-12-01T00:00:00Z"})
    assert kinds(a) == ["closes_earlier"]
    a, _ = classify(s, s, {"audience": "SELECTED", "audience_member_ids": [1, 2]},
                    {"audience": "SELECTED", "audience_member_ids": [1]})
    assert kinds(a) == ["audience_reduced"]


def test_hidden_items_missing_from_new_are_restored_without_ack():
    old = _schema(extra_q=[{"id": "q_bb", "type": "short", "title": "숨김", "hidden": True, "config": {}}])
    old["pages"][0]["questions"][0]["config"]["options"][1]["deleted"] = True
    new = copy.deepcopy(old)
    del new["pages"][0]["questions"][1]
    del new["pages"][0]["questions"][0]["config"]["options"][1]
    assert classify(old, new, {}, {}) == ([], [])
    out = apply_acks(old, new, [])
    qs = out["pages"][0]["questions"]
    assert qs[1]["id"] == "q_bb" and qs[1]["hidden"] is True
    assert qs[0]["config"]["options"][1]["deleted"] is True


def test_apply_acks_with_zero_pages():
    old = _schema()
    out = apply_acks(old, {"pages": []}, [{"kind": "question_removed", "ref": "q_aa"}])
    assert out["pages"][0]["questions"][0]["hidden"] is True


def _cnt(qtype, **cfg):
    return _schema(qtype=qtype, config=cfg)


def _reduced(old, new):
    return kinds(classify(old, new, {}, {})[0]) == ["count_reduced"]


def test_count_boundaries():
    assert _reduced(_cnt("multi"), _cnt("multi", max=2))            # 무제한 -> 제한
    assert _reduced(_cnt("multi", min=1), _cnt("multi", min=2))
    assert _reduced(_cnt("people", count_mode="EXACT", count=2), _cnt("people", count_mode="EXACT", count=3))
    assert _reduced(_cnt("people", count_mode="MAX", count=2), _cnt("people", count_mode="EXACT", count=2))
    assert _reduced(_cnt("rank", top_n=3), _cnt("rank", top_n=2))
    assert not _reduced(_cnt("multi", max=2), _cnt("multi", max=3))  # 완화는 자유
    assert not _reduced(_cnt("multi", min=2), _cnt("multi", min=1))
    assert not _reduced(_cnt("people", count_mode="EXACT", count=2), _cnt("people", count_mode="MAX", count=3))


def test_unanswered_question_is_free():
    """응답이 있어도 아무도 답하지 않은 질문(응답 뒤 새로 넣은 질문 등)은 종류·선택지·필수를 바로 바꿀 수 있다."""
    old = _schema(extra_q=[{"id": "q_new", "type": "short", "title": "새 질문", "required": False, "config": {}}])
    new = copy.deepcopy(old)
    q = new["pages"][0]["questions"][1]
    q.update(type="single", required=True, config={"options": [{"id": "o_x", "label": "x"}]})
    assert classify(old, new, {}, {}, answered={"q_aa"}) == ([], [])
    assert kinds(classify(old, new, {}, {})[1]) == ["type_changed"]  # answered 모르면 예전처럼 막음
    # 답 있는 질문은 그대로 막힘
    new["pages"][0]["questions"][0]["type"] = "multi"
    assert kinds(classify(old, new, {}, {}, answered={"q_aa"})[1]) == ["type_changed"]
    # 안 답한 질문의 선택지를 지워도 확인 없이 저장된다
    old2 = _schema()
    new2 = _schema(options=[{"id": "o_aa", "label": "참가"}])
    assert classify(old2, new2, {}, {}, answered=set()) == ([], [])
    out = apply_acks(old2, new2, [], answered=set())
    assert [o["id"] for o in out["pages"][0]["questions"][0]["config"]["options"]] == ["o_aa"]


def test_hiding_live_question_or_option_needs_ack():
    """빼지 않고 hidden/deleted 만 켜서 보내도 지우기 확인을 받는다 (되살린 질문을 낡은 편집기가 덮어쓰는 경우)."""
    old = _schema()
    new = copy.deepcopy(old)
    new["pages"][0]["questions"][0]["hidden"] = True
    assert kinds(classify(old, new, {}, {})[0]) == ["question_removed"]
    new = copy.deepcopy(old)
    new["pages"][0]["questions"][0]["config"]["options"][1]["deleted"] = True
    assert kinds(classify(old, new, {}, {})[0]) == ["option_removed"]
    # 이미 숨긴 것은 그대로 보내도 아무것도 안 묻는다
    old["pages"][0]["questions"][0]["hidden"] = True
    assert classify(old, copy.deepcopy(old), {}, {}) == ([], [])
