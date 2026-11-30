from app.services.survey_results import aggregate, reward_preview


def _schema(*qs):
    return {"pages": [{"id": "p1", "questions": list(qs)}]}


def _people(qid, source="COHORT", count=2, **cfg):
    return {"id": qid, "type": "people", "title": "T" + qid, "config": {"source": source, "count": count, **cfg}}


def _resp(qid, ids, team=None):
    return {"answers": {qid: {"ids": ids}}, "team_id": team}


def test_results_include_deleted_option():
    q = {"id": "q1", "type": "single", "title": "t", "hidden": True, "config": {"options": [
        {"id": "a", "label": "A"}, {"id": "b", "label": "B", "deleted": True}]}}
    r = aggregate(_schema(q), [{"answers": {"q1": {"option": "b"}}}, {"answers": {"q1": {"option": "a"}}},
                               {"answers": {"q1": {"option": "b"}}}], "ANON")["q1"]
    assert r["counts"] == {"a": 1, "b": 2} and r["deleted"] == ["b"] and r["hidden"] is True


def test_preview_team_tie_both_checked():
    q = _people("q1", "SAME_TEAM", 1)
    snap = {"teams": {"10": [1, 2, 3], "11": [4, 5]}}
    rs = [_resp("q1", [1], 10), _resp("q1", [2], 10), _resp("q1", [3], 10), _resp("q1", [4], 11), _resp("q1", [4], 11)]
    p = reward_preview(_schema(q), rs, snap)[0]
    assert p["kind"] == "team" and p["default_score"] == 1 and p["default_reason"] == "Tq1"
    t10 = [r for r in p["rows"] if r["team_id"] == 10]
    assert len(t10) == 3 and all(r["checked"] and r["tie"] for r in t10)
    t11 = [r for r in p["rows"] if r["team_id"] == 11]
    assert t11 == [{"member_id": 4, "votes": 2, "checked": True, "tie": False, "team_id": 11}]


def test_preview_top2_boundary_tie_three_checked():
    q = _people("q1", "COHORT", 2, reward={"score": 2, "reason": "발전왕"})
    rs = [_resp("q1", [1, 2])] * 3 + [_resp("q1", [3, 4]), _resp("q1", [3, 5])]
    # votes: 1:3, 2:3, 3:2, 4:1, 5:1  → top2 = 1,2 (동점 아님)
    p = reward_preview(_schema(q), rs, {})[0]
    assert p["default_score"] == 2 and p["default_reason"] == "발전왕"
    assert [r["member_id"] for r in p["rows"] if r["checked"]] == [1, 2]
    rs = [_resp("q1", [1, 2]), _resp("q1", [1, 3]), _resp("q1", [2, 3]), _resp("q1", [4, 5])]
    # votes: 1:2, 2:2, 3:2, 4:1, 5:1 → N=2 인데 경계 동점 3명
    p = reward_preview(_schema(q), rs, {})[0]
    chk = [r for r in p["rows"] if r["checked"]]
    assert [r["member_id"] for r in chk] == [1, 2, 3] and all(r["tie"] for r in chk)
    assert not any(r["checked"] for r in p["rows"] if r["member_id"] in (4, 5))


def test_rank_aggregate_order():
    q = {"id": "q1", "type": "rank", "title": "t", "config": {"top_n": 2, "people_source": {"source": "COHORT"}}}
    rs = [{"answers": {"q1": {"order": [1, 2]}}}, {"answers": {"q1": {"order": [2, 1]}}},
          {"answers": {"q1": {"order": [2, 3]}}}]
    r = aggregate(_schema(q), rs, "NAMED")["q1"]
    assert [x["key"] for x in r["ranking"]] == [2, 1, 3]
    assert r["ranking"][0]["score"] == 5 and r["ranking"][0]["first"] == 2
    p = reward_preview(_schema(q), rs, {})[0]
    assert [x["member_id"] for x in p["rows"] if x["checked"]] == [2]


def _rank_q(src="COHORT"):
    return {"id": "q1", "type": "rank", "title": "t", "config": {"top_n": 2, "people_source": {"source": src}}}


def _ro(*orders, team=None):
    return [{"answers": {"q1": {"order": o}}, "team_id": team} for o in orders]


# 점수 A=B=4, B 가 1위 2번·A 는 1번
_TIE_BY_FIRST = [[1, 7], [8, 1], [9, 1], [2, 10], [2, 11]]


def test_rank_preview_score_tie_broken_by_first():
    p = reward_preview(_schema(_rank_q()), _ro(*_TIE_BY_FIRST), {})[0]
    assert [(r["member_id"], r["checked"], r["tie"]) for r in p["rows"][:2]] == [(2, True, False), (1, False, False)]


def test_rank_preview_full_tie_both_checked():
    p = reward_preview(_schema(_rank_q()), _ro([1, 2], [2, 1]), {})[0]
    assert [(r["member_id"], r["checked"], r["tie"]) for r in p["rows"]] == [(1, True, True), (2, True, True)]


def test_rank_preview_same_team():
    rs = _ro(*_TIE_BY_FIRST, team=10) + _ro([4, 5], [5, 4], team=11)
    p = reward_preview(_schema(_rank_q("SAME_TEAM")), rs, {"teams": {"10": [1, 2], "11": [4, 5]}})[0]
    t10 = [(r["member_id"], r["tie"]) for r in p["rows"] if r["team_id"] == 10 and r["checked"]]
    t11 = [(r["member_id"], r["tie"]) for r in p["rows"] if r["team_id"] == 11 and r["checked"]]
    assert t10 == [(2, False)] and t11 == [(4, True), (5, True)]


def test_safe_cell_keeps_text_strips_control_chars():
    """수식 막기는 엑셀 칸 종류로 (test_survey_export) — 글자는 그대로 둔다."""
    from app.services.survey_results import safe_cell
    assert safe_cell("=1+1") == "=1+1" and safe_cell("벨\x07") == "벨"
    assert safe_cell("hello") == "hello" and safe_cell(3) == 3 and safe_cell("") == ""


def test_seen_counts_only_responses_that_reached_the_page():
    """건너뜀 = seen - n. 분기로 그 페이지에 안 간 응답은 seen 에 안 들어간다."""
    schema = {"pages": [
        {"id": "p_1aa", "next": {"type": "next"}, "questions": [
            {"id": "q_go", "type": "single", "config": {"options": [{"id": "o_a", "goto": "p_2aa"}, {"id": "o_b", "goto": "submit"}]}},
            {"id": "q_opt", "type": "short", "config": {}}]},
        {"id": "p_2aa", "next": {"type": "next"}, "questions": [{"id": "q_x", "type": "short", "config": {}}]},
    ]}
    rs = [{"answers": {"q_go": {"option": "o_a"}, "q_x": {"text": "hi"}}},
          {"answers": {"q_go": {"option": "o_a"}}},
          {"answers": {"q_go": {"option": "o_b"}, "q_opt": {"text": "x"}}}]
    out = aggregate(schema, rs, "NAMED")
    assert (out["q_go"]["seen"], out["q_go"]["n"]) == (3, 3)
    assert (out["q_opt"]["seen"], out["q_opt"]["n"]) == (3, 1)
    assert (out["q_x"]["seen"], out["q_x"]["n"]) == (2, 1)


def test_rank_top_n_capped_by_longest_order():
    # 몇 위까지 3 인데 팀원이 2명이라 2개씩만 매김 — 점수는 1위 2점·2위 1점
    q = {"id": "q1", "type": "rank", "title": "t", "config": {"top_n": 3, "people_source": {"source": "SAME_TEAM"}}}
    r = aggregate(_schema(q), [{"answers": {"q1": {"order": [1, 2]}}}], "NAMED")["q1"]
    assert r["top_n"] == 2 and r["ranking"][0]["score"] == 2
