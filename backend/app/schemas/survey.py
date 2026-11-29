from datetime import datetime
from typing import Literal, Optional
from pydantic import BaseModel, ConfigDict, Field, field_validator


class SurveySettings(BaseModel):
    audience: Literal["MEMBERS_STAFF", "MEMBERS", "ANYONE", "SELECTED"] = "MEMBERS_STAFF"
    audience_member_ids: list[int] = []
    audience_user_ids: list[int] = []
    anonymity: Literal["NAMED", "ANON", "ANON_STRICT"] = "NAMED"
    opens_at: Optional[datetime] = None
    closes_at: Optional[datetime] = None
    max_responses: Optional[int] = Field(None, ge=1)
    remind_hours: Optional[int] = Field(3, ge=1)
    allow_edit: bool = True
    one_per_person: bool = True
    shuffle_questions: bool = False
    show_progress: bool = True
    confirm_message: str = "응답 고마워요!"
    team_session_id: Optional[int] = None


class SurveyCreate(BaseModel):
    preset_key: Optional[str] = None
    copy_from: Optional[int] = None


class SurveySave(BaseModel):
    base_version: int
    title: str
    description: str = ""
    schema_: dict = Field(alias="schema")
    settings: SurveySettings
    acks: list[dict] = []
    notify_reselect: list[str] = []  # "qid/oid" — 저장 뒤 그 선택지를 고른 사람에게 "다시 골라주세요" 알림

    model_config = ConfigDict(populate_by_name=True)


class SurveyOut(SurveySettings):
    model_config = ConfigDict(from_attributes=True, populate_by_name=True)
    id: int
    cohort_id: int
    title: str
    description: str = ""
    status: str
    schema_: dict = Field(alias="schema")
    schema_version: int
    preset_key: Optional[str] = None
    public_token: Optional[str] = None
    push_on_open: bool = True

    # ORM 행의 NULL 컬럼을 기본값으로 (audience_*_ids, confirm_message, description)
    @field_validator("audience_member_ids", "audience_user_ids", mode="before")
    @classmethod
    def _none_list(cls, v):
        return [] if v is None else v

    @field_validator("confirm_message", "description", mode="before")
    @classmethod
    def _none_str(cls, v):
        return "" if v is None else v


class ResponseIn(BaseModel):
    answers: dict
    guest_token: Optional[str] = None
    guest_name: Optional[str] = None


class RewardItem(BaseModel):
    question_id: str
    member_ids: list[int]
    score: int = Field(gt=0)
    reason: str


class RewardIn(BaseModel):
    items: list[RewardItem]
