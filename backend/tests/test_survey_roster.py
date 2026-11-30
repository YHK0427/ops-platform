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


class _Rows:
    def __init__(self, rows):
        self.rows = rows

    def all(self):
        return self.rows


class _TeamDB:
    """team_map 의 (team_id, member_id) 조회만 흉내 낸다."""
    async def execute(self, _):
        return _Rows([(10, 1), (10, 2), (11, 4), (12, 5), (12, 6)])


def test_snapshot_drops_members_with_no_teammate_to_pick():
    import asyncio
    from types import SimpleNamespace
    from app.services.survey_roster import build_snapshot
    schema = {"pages": [{"id": "p1", "questions": [
        {"id": "q_team", "type": "people", "config": {"source": "SAME_TEAM", "session_id": 9, "exclude_self": True,
                                                      "exclude_ids": [6]}}]}]}
    snap = asyncio.run(build_snapshot(_TeamDB(), SimpleNamespace(cohort_id=1, schema=schema, audience="MEMBERS")))
    # 4 = 1인 팀, 5 = 팀원 6 이 빼기 목록이라 고를 사람 0명 → 대상 아님. 6 은 5 를 고를 수 있다.
    assert snap["audience"]["member_ids"] == [1, 2, 6]
    assert set(snap["teams"]) == {"10", "11", "12"}  # 운영진 경고(_check_counts)가 그 팀을 찾게 팀은 남긴다


def test_board_teams_from_assignment():
    from app.services.survey_roster import board_teams
    data = {"assignment": {"m3": 2, "m1": 1, "m2": 2, "u7": 1, "m9": "pool", "m4": 1, "x": 3}}
    assert board_teams(data) == {"-1": [1, 4], "-2": [2, 3]}
    assert board_teams({}) == {} and board_teams(None) == {}
    snap = {"teams": board_teams(data), "candidates": {"q_team": [1, 2, 3, 4]}}
    assert team_of(snap, 3) == -2
    assert candidates_for(snap, TEAM_Q, _ctx(1, -1)) == [4]
