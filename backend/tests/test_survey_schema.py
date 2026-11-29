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
