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


def test_non_dict_inputs_are_invalid_not_crash():
    s = S([Q("q_go", "single", False, options=[{"id": "o_a"}]), Q("q_g", "grid", False, rows=["r1"], cols=["c1"])])
    for bad in ([1], "x"):
        with pytest.raises(AnswerError) as e:
            clean_answers(s, bad, CTX, {})
        assert "_" in e.value.invalid
    for a in ({"q_go": "x"}, {"q_go": [1]}, {"q_go": {"option": []}}, {"q_g": {"rows": ["r1"]}}, {"q_g": {"rows": {"r1": [[1]]}}}):
        with pytest.raises(AnswerError) as e:
            clean_answers(s, a, CTX, {})
        assert e.value.invalid


def test_staff_exclude_self_uses_user_id():
    s = S([Q("q_p", "people", True, source="STAFF", exclude_self=True)])
    staff = RespondentCtx(kind="user", member_id=None, user_id=7, team_id=None)
    with pytest.raises(AnswerError) as e:
        clean_answers(s, {"q_p": {"ids": [7]}}, staff, {"q_p": [7, 8]})
    assert "q_p" in e.value.invalid
    member = RespondentCtx(kind="member", member_id=7, user_id=None, team_id=None)
    assert clean_answers(s, {"q_p": {"ids": [7]}}, member, {"q_p": [7, 8]}) == {"q_p": {"ids": [7]}}


def test_null_required_is_missing_and_number_nan():
    s = S([Q("q_x", "short", True), Q("q_n", "short", False, validate={"kind": "number"})])
    with pytest.raises(AnswerError) as e:
        clean_answers(s, {"q_x": None}, CTX, {})
    assert e.value.missing == ["q_x"] and not e.value.invalid
    for t in ("nan", "inf"):
        with pytest.raises(AnswerError) as e:
            clean_answers(s, {"q_x": {"text": "a"}, "q_n": {"text": t}}, CTX, {})
        assert "q_n" in e.value.invalid


def test_respondent_view_hides_and_shuffles():
    import random
    from app.services.survey_schema import respondent_view
    opts = [{"id": f"o_{i}aa", "label": str(i), "deleted": i == 2} for i in range(5)]
    schema = S([Q("q_aa1", "single", options=opts, shuffle=True, reward={"score": 1}),
                Q("q_bb1", "short"), {**Q("q_cc1", "short"), "hidden": True}])
    v = respondent_view(schema, True, random.Random(1))
    qs = {q["id"]: q for q in v["pages"][0]["questions"]}
    assert set(qs) == {"q_aa1", "q_bb1"}
    got = [o["id"] for o in qs["q_aa1"]["config"]["options"]]
    assert sorted(got) == ["o_0aa", "o_1aa", "o_3aa", "o_4aa"] and "reward" not in qs["q_aa1"]["config"]
    assert len(schema["pages"][0]["questions"]) == 3 and len(opts) == 5  # 원본 불변


def test_rank_people_source_ignores_hidden_options():
    # 사람 명단으로 바꿔도 기본 보기 3개가 config 에 남는다 — 전부 순위 = 후보 수(5), 보기 수(3) 아님
    opts = [{"id": f"o_{c}"} for c in "abc"]
    s = S([Q("q_r", "rank", True, options=opts, people_source={"source": "COHORT"})])
    cands = {"q_r": [2, 3, 4, 5, 6]}
    assert clean_answers(s, {"q_r": {"order": [6, 5, 4, 3, 2]}}, CTX, cands)
    with pytest.raises(AnswerError) as e:
        clean_answers(s, {"q_r": {"order": [2, 3, 4]}}, CTX, cands)
    assert e.value.invalid["q_r"] == "5개를 순위대로 골라주세요."


def test_rank_top_n_capped_at_pool():
    # 몇 위까지 3 인데 고를 팀원이 2명뿐 — 2명을 다 매기면 된다 (안 그러면 아예 낼 수 없다)
    s = S([Q("q_r", "rank", True, top_n=3, people_source={"source": "SAME_TEAM"})])
    assert clean_answers(s, {"q_r": {"order": [3, 2]}}, CTX, {"q_r": [2, 3]})


def test_date_time_only_input_shapes():
    s = S([Q("q_d", "date"), Q("q_t", "time")])
    assert clean_answers(s, {"q_d": {"date": "2026-11-30"}, "q_t": {"time": "09:05"}}, CTX, {})
    # 6자리 연도(키보드로 입력 가능), 없는 날, fromisoformat 만 받는 모양, 끝 줄바꿈
    for a in ({"q_d": {"date": "275760-12-05"}}, {"q_d": {"date": "2026-02-30"}}, {"q_d": {"date": "20261130"}},
              {"q_d": {"date": "0000-01-01"}}, {"q_t": {"time": "09:05\n"}}, {"q_t": {"time": "9:05"}}):
        with pytest.raises(AnswerError) as e:
            clean_answers(s, a, CTX, {})
        assert e.value.invalid, a


def test_unseen_changes_added_and_removed():  # G3-B2 — 응답 중 선택 질문 추가 · 질문 지움
    from app.services.survey_answers import unseen_changes
    before = ["q_a", "q_b", "q_c"]
    s = S([Q("q_a", "short"), Q("q_b", "short"), Q("q_new", "short"), Q("q_i", "info")])  # q_c 지움, q_new 추가
    ch = unseen_changes(s, {"q_a": {"text": "1"}, "q_c": {"text": "3"}}, before)
    assert ch == {"added": ["q_new"], "removed": ["q_c"]}
    hidden = S([Q("q_a", "short"), {**Q("q_b", "short"), "hidden": True}])  # 답이 있는 질문은 지우면 숨김
    assert unseen_changes(hidden, {"q_b": {"text": "x"}}, ["q_a", "q_b"]) == {"added": [], "removed": ["q_b"]}
    assert unseen_changes(S([Q("q_a", "short")]), {"q_a": {"text": "1"}}, ["q_a"]) == {"added": [], "removed": []}
