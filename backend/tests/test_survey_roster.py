from app.services.survey_answers import RespondentCtx
from app.services.survey_roster import candidates_for, team_of

SNAP = {
    "audience": {"member_ids": [1, 2, 3, 4, 5], "user_ids": []},
    "teams": {"10": [1, 2, 3], "11": [4], "12": [5, 6]},
    "candidates": {"q_team": [1, 2, 3, 4, 5, 6], "q_all": [1, 2, 3, 4, 5], "q_staff": [100, 101]},
}
TEAM_Q = {"id": "q_team", "type": "people", "config": {"source": "SAME_TEAM", "exclude_self": True}}


def _ctx(m, team):
    return RespondentCtx(kind="MEMBER", member_id=m, team_id=team)


def test_team_of():
    assert team_of(SNAP, 2) == 10 and team_of(SNAP, 99) is None
    assert team_of({"teams": None}, 2) is None


def test_same_team_excludes_self_and_other_teams():
    assert candidates_for(SNAP, TEAM_Q, _ctx(1, 10)) == [2, 3]


def test_absent_teammate_still_candidate():
    # 6 은 결석했어도 snapshot 팀원이므로 후보
    assert candidates_for(SNAP, TEAM_Q, _ctx(5, 12)) == [6]


def test_inactive_removed_from_candidates():
    assert candidates_for(SNAP, TEAM_Q, _ctx(1, 10), inactive_ids={3}) == [2]


def test_one_person_team_has_no_candidates():
    assert candidates_for(SNAP, TEAM_Q, _ctx(4, 11)) == []


def test_exclude_self_per_kind_and_rank_config():
    q = {"id": "q_all", "type": "rank", "config": {"people_source": {"source": "COHORT", "exclude_self": True}}}
    assert candidates_for(SNAP, q, _ctx(2, 10)) == [1, 3, 4, 5]
    s = {"id": "q_staff", "type": "people", "config": {"source": "STAFF", "exclude_self": True}}
    assert candidates_for(SNAP, s, RespondentCtx(kind="STAFF", user_id=100)) == [101]
    assert candidates_for(SNAP, s, _ctx(100, None)) == [100, 101]  # 멤버 id 100 은 staff 와 무관
