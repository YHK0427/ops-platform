import pytest
from app.services.survey_answers import AnswerError, RespondentCtx, clean_answers, rank_scores

CTX = RespondentCtx(kind="member", member_id=1, user_id=None, team_id=None)


def Q(qid, type_, required=False, **config):
    return {"id": qid, "type": type_, "title": qid, "required": required, "config": config}


def S(*pages):
    return {"pages": [{"id": f"p_{i}aa", "next": {"type": "next"}, "questions": qs} for i, qs in enumerate(pages)]}


def test_skipped_page_required_ignored():
    opts = [{"id": "o_yes", "goto": "p_1aa"}, {"id": "o_no", "goto": "submit"}]
    s = S([Q("q_go", "single", True, options=opts)], [Q("q_x", "short", True)])
    out = clean_answers(s, {"q_go": {"option": "o_no"}, "q_x": {"text": "hi"}}, CTX, {})
    assert out == {"q_go": {"option": "o_no"}}
    with pytest.raises(AnswerError) as e:
        clean_answers(s, {"q_go": {"option": "o_yes"}}, CTX, {})
    assert e.value.missing == ["q_x"]


def test_missing_required_lists_qids():
    s = S([Q("q_x", "short", True), Q("q_y", "short"), Q("q_info", "info", True)])
    with pytest.raises(AnswerError) as e:
        clean_answers(s, {"q_x": {"text": "  "}}, CTX, {})
    assert e.value.missing == ["q_x"]


def test_people_exact_count_and_not_self():
    s = S([Q("q_p", "people", True, count_mode="EXACT", count=2, exclude_self=True)])
    cand = {"q_p": [1, 2, 3, 4]}

    def run(ids):
        return clean_answers(s, {"q_p": {"ids": ids}}, CTX, cand)

    assert run([2, 3]) == {"q_p": {"ids": [2, 3]}}
    for bad in ([2], [1, 2], [2, 99]):
        with pytest.raises(AnswerError) as e:
            run(bad)
        assert "q_p" in e.value.invalid


def test_rank_no_duplicates_and_top_n():
    s = S([Q("q_r", "rank", True, options=[{"id": f"o_{c}"} for c in "abcd"], top_n=3)])

    def run(order):
        return clean_answers(s, {"q_r": {"order": order}}, CTX, {})

    assert run(["o_a", "o_b", "o_c"])
    for bad in (["o_a", "o_a", "o_b"], ["o_a", "o_b"], ["o_a", "o_b", "o_zz"]):
        with pytest.raises(AnswerError) as e:
            run(bad)
        assert "q_r" in e.value.invalid


def test_deleted_option_rejected_for_new_answer():
    s = S([Q("q_s", "single", True, options=[{"id": "o_a"}, {"id": "o_old", "deleted": True}])])
    with pytest.raises(AnswerError) as e:
        clean_answers(s, {"q_s": {"option": "o_old"}}, CTX, {})
    assert "q_s" in e.value.invalid


def test_validate_short_phone_and_length():
    s = S([Q("q_t", "short", False, validate={"kind": "phone"}), Q("q_n", "short", False, validate={"min": 2, "max": 4})])
    assert clean_answers(s, {"q_t": {"text": "010-1234-5678"}, "q_n": {"text": "abc"}}, CTX, {})
    for a in ({"q_t": {"text": "12345"}}, {"q_n": {"text": "a"}}, {"q_n": {"text": "abcde"}}):
        with pytest.raises(AnswerError) as e:
            clean_answers(s, a, CTX, {})
        assert e.value.invalid


def test_rank_scores_tiebreak_by_first():
    r = rank_scores([["a", "b"], ["b", "a"], ["b", "c"]], 2)
    assert r["b"] == {"score": 5, "first": 2, "avg": pytest.approx(4 / 3)}
    assert r["a"]["score"] == 3 and r["a"]["first"] == 1
    r = rank_scores([["a", "b"], ["b", "a"]], 2)
    assert r["a"]["score"] == r["b"]["score"] == 3 and r["a"]["first"] == r["b"]["first"] == 1
