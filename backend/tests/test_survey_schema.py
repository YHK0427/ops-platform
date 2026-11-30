from app.services.survey_schema import validate_schema, walk_path, find_question


def q(qid, typ="short", **config):
    return {"id": qid, "type": typ, "title": "t", "config": config}


def page(pid, qs, nxt=None):
    return {"id": pid, "title": "p", "next": nxt or {"type": "next"}, "questions": qs}


def has(errs, word):
    return any(word in e for e in errs)


def test_valid_ok():
    assert validate_schema({"pages": [page("p_aa", [q("q_aa")])]}) == []


def test_duplicate_id_rejected():
    s = {"pages": [page("p_aa", [q("q_aa"), q("q_aa")])]}
    assert has(validate_schema(s), "중복")


def test_cycle_rejected():
    s = {"pages": [page("p_aa", [], {"type": "page", "page_id": "p_bb"}),
                   page("p_bb", [], {"type": "page", "page_id": "p_aa"})]}
    assert has(validate_schema(s), "순환")


def _branch():
    opts = [{"id": "o_aa", "label": "참가", "goto": "p_bb"},
            {"id": "o_bb", "label": "불참", "goto": "submit"}]
    return {"pages": [page("p_aa", [q("q_aa", "single", options=opts)]),
                      page("p_bb", [q("q_bb")])]}


def test_walk_path_branch():
    s = _branch()
    assert validate_schema(s) == []
    assert walk_path(s, {"q_aa": {"option": "o_aa"}}) == ["p_aa", "p_bb"]
    assert walk_path(s, {"q_aa": {"option": "o_bb"}}) == ["p_aa"]
    assert walk_path(s, {}) == ["p_aa", "p_bb"]
    assert find_question(s, "q_bb")["id"] == "q_bb"


def test_walk_path_skips_deleted_option_and_hidden_question():
    s = _branch()
    s["pages"][0]["questions"][0]["config"]["options"][1]["deleted"] = True
    assert walk_path(s, {"q_aa": {"option": "o_bb"}}) == ["p_aa", "p_bb"]
    s = _branch()
    s["pages"][0]["questions"][0]["hidden"] = True
    assert walk_path(s, {"q_aa": {"option": "o_bb"}}) == ["p_aa", "p_bb"]


def test_file_max_mb_over_50_rejected():
    s = {"pages": [page("p_aa", [q("q_aa", "file", max_mb=51)])]}
    assert validate_schema(s)


def test_two_same_team_sessions_rejected():
    a = q("q_aa", "people", source="SAME_TEAM", session_id=1)
    b = q("q_bb", "people", source="SAME_TEAM", session_id=2)
    assert validate_schema({"pages": [page("p_aa", [a, b])]})
    b["config"]["session_id"] = 1
    assert validate_schema({"pages": [page("p_aa", [a, b])]}) == []


def test_misc_rejected():
    for qq in (q("q_aa", "bogus"), q("x_aa"), q("q_aa", "multi", min=3, max=1),
               q("q_aa", "scale", min=5, max=5)):
        assert validate_schema({"pages": [page("p_aa", [qq])]})
    bad = {"pages": [page("p_aa", [], {"type": "page", "page_id": "p_zz"})]}
    assert validate_schema(bad)


def _opts(*gotos, **kw):
    return [dict({"id": f"o_{i}x", "label": "l", "goto": g}, **kw) for i, g in enumerate(gotos)]


def test_deleted_option_goto_ignored():
    s = {"pages": [page("p_aa", [q("q_aa", "single", options=_opts("p_zz", "p_aa", deleted=True))]),
                   page("p_bb", [])]}
    assert validate_schema(s) == []
    assert walk_path(s, {"q_aa": {"option": "o_0x"}}) == ["p_aa", "p_bb"]


def test_hidden_question_goto_ignored():
    hq = q("q_aa", "single", options=_opts("p_zz"))
    hq["hidden"] = True
    assert validate_schema({"pages": [page("p_aa", [hq]), page("p_bb", [])]}) == []
    live = q("q_aa", "single", options=_opts("p_zz"))
    assert has(validate_schema({"pages": [page("p_aa", [live])]}), "이동 대상")


def test_malformed_input_returns_errors():
    bad = [
        {"pages": [page(["p_aa"], [])]},
        {"pages": [page("p_aa", [q(["q_aa"])])]},
        {"pages": [page("p_aa", [q("q_aa", "scale", min="1", max="5")])]},
        {"pages": [page("p_aa", [q("q_aa", "multi", min="1", max=2)])]},
        {"pages": [page("p_aa", [q("q_aa", "single", options=["x"])])]},
        {"pages": [page("p_aa", [{"id": "q_aa", "type": "short", "config": "x"}])]},
        {"pages": [page("p_aa", [q("q_aa", "file", max_mb="big")])]},
        {"pages": [page("p_aa", [], {"type": "page"})]},
        {"pages": "x"},
        {"pages": []},
    ]
    for s in bad:
        errs = validate_schema(s)
        assert errs and all(isinstance(e, str) for e in errs), s
    assert not any("None" in e for e in validate_schema(bad[8]))


def test_walk_path_empty():
    assert walk_path({"pages": []}, {}) == []


def test_scale_none_bound_does_not_raise():
    assert validate_schema({"pages": [page("p_aa", [q("q_aa", "scale", min=None, max=3)])]}) == []


def test_unhashable_next_type_returns_error():
    assert validate_schema({"pages": [page("p_aa", [], {"type": ["page"]})]})


def test_page_missing_id_returns_error():
    s = {"pages": [{"id": "p_aa", "questions": []}, {"questions": []}]}
    errs = validate_schema(s)
    assert errs and all(isinstance(e, str) for e in errs)


def test_walk_path_ignores_non_str_goto():
    o = [{"id": "o_aa", "label": "l", "goto": ["p_bb"]}]
    s = {"pages": [page("p_aa", [q("q_aa", "single", options=o)]), page("p_bb", [])]}
    assert walk_path(s, {"q_aa": {"option": "o_aa"}}) == ["p_aa", "p_bb"]
    s = {"pages": [page("p_aa", [], {"type": "page", "page_id": ["x"]})]}
    assert walk_path(s, {}) == ["p_aa"]


def test_all_presets_pass_validate_schema():
    from app.services.survey_presets import PRESETS
    from app.schemas.survey import SurveySettings
    assert set(PRESETS) == {"blank", "best_cooperation", "people_pick", "schedule", "satisfaction"}
    for k, f in PRESETS.items():
        schema, settings = f()
        assert validate_schema(schema) == [], k
        SurveySettings(**settings)
    assert PRESETS["best_cooperation"]()[1]["anonymity"] == "ANON"
    assert PRESETS["blank"]()[1]["anonymity"] == "NAMED"


def test_presets_have_empty_title_and_fresh_ids():
    from app.services.survey_presets import PRESETS
    for f in PRESETS.values():
        s = f()[0]
        assert all(p["title"] == "" for p in s["pages"])
        assert all(q["title"] != "" for p in s["pages"] for q in p["questions"])
    a, b = PRESETS["satisfaction"]()[0], PRESETS["satisfaction"]()[0]
    assert a["pages"][0]["id"] != b["pages"][0]["id"]


def test_survey_settings_rejects_bad_values():
    import pytest
    from pydantic import ValidationError
    from app.schemas.survey import SurveySettings
    SurveySettings()
    for bad in ({"audience": "X"}, {"anonymity": "x"}, {"remind_hours": 0}, {"max_responses": 0}):
        with pytest.raises(ValidationError):
            SurveySettings(**bad)


def _branch_page():
    """분기 질문 2개 + 일반 질문 4개 — 섞으면 '마지막 goto 우선'이 달라질 수 있는 페이지."""
    def single(qid, oid, goto):
        return q(qid, "single", options=[{"id": oid, "label": "x", "goto": goto}])
    return page("p_aa", [single("q_g1", "o_g1", "p_cc"), q("q_a1"), q("q_a2"), q("q_a3"), q("q_a4"),
                         single("q_g2", "o_g2", "submit")])


def test_respondent_view_keeps_order_of_page_with_two_branch_questions():
    import random
    from app.services.survey_schema import respondent_view
    s = {"pages": [_branch_page(), page("p_bb", [q(f"q_b{i}") for i in range(6)])]}
    for seed in range(20):
        v = respondent_view(s, True, random.Random(seed))
        assert [x["id"] for x in v["pages"][0]["questions"]] == [x["id"] for x in s["pages"][0]["questions"]]
    orders = {tuple(x["id"] for x in respondent_view(s, True, random.Random(seed))["pages"][1]["questions"])
              for seed in range(20)}
    assert len(orders) > 1  # 분기 없는 페이지는 섞인다


def test_view_rng_same_respondent_same_order():
    from types import SimpleNamespace
    from app.services.survey_access import view_rng
    from app.services.survey_schema import respondent_view
    s = {"pages": [page("p_bb", [q(f"q_b{i}") for i in range(8)])]}
    ids = lambda who: [x["id"] for x in respondent_view(
        s, True, view_rng(SimpleNamespace(id=7, schema_version=3), who))["pages"][0]["questions"]]
    assert ids("MEMBER:5") == ids("MEMBER:5")  # 다시 불러와도 같은 순서
    assert len({tuple(ids(f"MEMBER:{m}")) for m in range(10)}) > 1  # 사람마다는 다르게


def test_scale_and_stars_capped_at_10():  # G1-B7 — 20을 치면 20칸이 되던 것
    assert has(validate_schema({"pages": [page("p_aa", [q("q_aa", "scale", min=1, max=20)])]}), "0~10")
    assert has(validate_schema({"pages": [page("p_aa", [q("q_aa", "scale", min=-3, max=5)])]}), "0~10")
    assert has(validate_schema({"pages": [page("p_aa", [q("q_aa", "stars", max=20)])]}), "2~10")
    assert validate_schema({"pages": [page("p_aa", [q("q_aa", "scale", min=0, max=10), q("q_bb", "stars", max=10)])]}) == []


def test_respondent_view_keeps_deleted_option_labels_aside():
    from app.services.survey_schema import respondent_view
    sch = {"pages": [{"id": "p_aa", "title": "", "questions": [{"id": "q_aa", "type": "single", "title": "t", "config": {
        "options": [{"id": "o_aa", "label": "살림"}, {"id": "o_bb", "label": "지움", "deleted": True}]}}]}]}
    cfg = respondent_view(sch)["pages"][0]["questions"][0]["config"]
    assert [o["id"] for o in cfg["options"]] == ["o_aa"] and cfg["gone"] == {"o_bb": "지움"}
