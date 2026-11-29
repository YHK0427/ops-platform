"""설문 모델 정의 검사 (DB 없이). 실 DB 제약 검증은 scripts/check_survey_flow.py."""
from sqlalchemy.dialects.postgresql import UUID

from app.models import (
    Announcement, Survey, SurveyParticipation, SurveyResponse, SurveyReward,
)


def _names(model):
    return {getattr(c, "name", None) for c in model.__table_args__}


def test_survey_check_constraints():
    assert {"ck_survey_status", "ck_survey_audience", "ck_survey_anonymity"} <= _names(Survey)
    assert "ck_survey_response_kind" in _names(SurveyResponse)


def test_response_partial_unique_indexes():
    idx = {i.name: i for i in SurveyResponse.__table_args__ if hasattr(i, "unique")}
    assert set(idx) == {"uq_survey_resp_member", "uq_survey_resp_user", "uq_survey_resp_anon", "uq_survey_resp_guest"}
    assert all(i.unique and i.dialect_options["postgresql"]["where"] is not None for i in idx.values())


def test_reward_active_unique_is_partial():
    (idx,) = SurveyReward.__table_args__
    assert idx.name == "uq_survey_reward_active" and idx.unique
    assert "cancelled_at IS NULL" in str(idx.dialect_options["postgresql"]["where"])


def test_response_id_is_uuid():
    col = SurveyResponse.__table__.c.id
    assert isinstance(col.type, UUID) and col.type.as_uuid and col.default is not None


def test_participation_unique_and_announcement_fk():
    assert any(getattr(i, "name", "") == "uq_survey_participation" and i.unique
               for i in SurveyParticipation.__table_args__)
    (fk,) = Announcement.__table__.c.survey_id.foreign_keys
    assert fk.ondelete == "SET NULL"


def test_survey_bool_defaults_on():
    c = Survey.__table__.c
    assert c.allow_edit.server_default.arg == "true"
    assert c.one_per_person.server_default.arg == "true"
