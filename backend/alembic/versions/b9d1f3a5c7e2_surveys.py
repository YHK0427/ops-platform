"""surveys: 앱 안 설문 테이블 5개 + announcements.survey_id

Revision ID: b9d1f3a5c7e2
Revises: c8d2e3f4a5b6
Create Date: 2026-11-30

설문(surveys)·응답(survey_responses, uuid PK)·완전 익명 참여 기록(survey_participations)·
업로드 파일(survey_files)·상점 지급(survey_rewards). 공지에서 설문으로 잇는 FK 추가.
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql as pg

revision: str = 'b9d1f3a5c7e2'
down_revision: Union[str, None] = 'c8d2e3f4a5b6'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

TS = sa.TIMESTAMP(timezone=True)


def upgrade() -> None:
    op.create_table(
        'surveys',
        sa.Column('id', sa.Integer(), primary_key=True),
        sa.Column('cohort_id', sa.Integer(), sa.ForeignKey('cohorts.id', ondelete='CASCADE'), nullable=False),
        sa.Column('title', sa.String(200), nullable=False),
        sa.Column('description', sa.Text(), nullable=True),
        sa.Column('status', sa.String(12), nullable=False, server_default='DRAFT'),
        sa.Column('opens_at', TS, nullable=True),
        sa.Column('schema', pg.JSONB(), nullable=False, server_default=sa.text("""'{"pages": []}'::jsonb""")),
        sa.Column('schema_version', sa.Integer(), nullable=False, server_default='1'),
        sa.Column('audience', sa.String(16), nullable=False, server_default='MEMBERS_STAFF'),
        sa.Column('audience_member_ids', pg.ARRAY(sa.Integer()), nullable=True),
        sa.Column('audience_user_ids', pg.ARRAY(sa.Integer()), nullable=True),
        sa.Column('anonymity', sa.String(12), nullable=False, server_default='NAMED'),
        sa.Column('closes_at', TS, nullable=True),
        sa.Column('max_responses', sa.Integer(), nullable=True),
        sa.Column('remind_hours', sa.Integer(), nullable=True, server_default='3'),
        sa.Column('allow_edit', sa.Boolean(), nullable=False, server_default='false'),
        sa.Column('one_per_person', sa.Boolean(), nullable=False, server_default='true'),
        sa.Column('shuffle_questions', sa.Boolean(), nullable=False, server_default='false'),
        sa.Column('show_progress', sa.Boolean(), nullable=False, server_default='true'),
        sa.Column('confirm_message', sa.Text(), nullable=True),
        sa.Column('team_session_id', sa.Integer(), sa.ForeignKey('sessions.id', ondelete='SET NULL'), nullable=True),
        sa.Column('public_token', sa.String(64), nullable=False, unique=True),
        sa.Column('snapshot', pg.JSONB(), nullable=True),
        sa.Column('preset_key', sa.String(50), nullable=True),
        sa.Column('opened_at', TS, nullable=True),
        sa.Column('closed_at', TS, nullable=True),
        sa.Column('reminded_at', TS, nullable=True),
        sa.Column('guest_uploads_blocked', sa.Boolean(), nullable=False, server_default='false'),
        sa.Column('deleted_at', TS, nullable=True),
        sa.Column('created_by_user_id', sa.Integer(), sa.ForeignKey('users.id', ondelete='SET NULL'), nullable=True),
        sa.Column('created_at', TS, server_default=sa.func.now()),
        sa.Column('updated_at', TS, server_default=sa.func.now()),
        sa.CheckConstraint("status IN ('DRAFT','SCHEDULED','OPEN','PAUSED','CLOSED')", name='ck_survey_status'),
        sa.CheckConstraint("audience IN ('MEMBERS_STAFF','MEMBERS','ANYONE','SELECTED')", name='ck_survey_audience'),
        sa.CheckConstraint("anonymity IN ('NAMED','ANON','ANON_STRICT')", name='ck_survey_anonymity'),
    )
    op.create_index('ix_surveys_cohort_id', 'surveys', ['cohort_id'])

    op.create_table(
        'survey_responses',
        sa.Column('id', pg.UUID(as_uuid=True), primary_key=True),
        sa.Column('survey_id', sa.Integer(), sa.ForeignKey('surveys.id', ondelete='CASCADE'), nullable=False),
        sa.Column('respondent_kind', sa.String(8), nullable=False),
        sa.Column('member_id', sa.Integer(), sa.ForeignKey('members.id', ondelete='CASCADE'), nullable=True),
        sa.Column('user_id', sa.Integer(), sa.ForeignKey('users.id', ondelete='CASCADE'), nullable=True),
        sa.Column('anon_key', sa.String(64), nullable=True),
        sa.Column('guest_token_hash', sa.String(64), nullable=True),
        sa.Column('guest_name', sa.String(50), nullable=True),
        sa.Column('team_id', sa.Integer(), nullable=True),
        sa.Column('answers', pg.JSONB(), nullable=False, server_default=sa.text("'{}'::jsonb")),
        sa.Column('schema_version', sa.Integer(), nullable=False, server_default='1'),
        sa.Column('submitted_at', TS, server_default=sa.func.now()),
        sa.Column('updated_at', TS, nullable=True),
        sa.Column('edit_count', sa.Integer(), nullable=True),
        sa.Column('ip', sa.String(45), nullable=True),
        sa.CheckConstraint("respondent_kind IN ('MEMBER','USER','GUEST')", name='ck_survey_response_kind'),
    )
    op.create_index('ix_survey_responses_survey_id', 'survey_responses', ['survey_id'])
    for name, col in (('uq_survey_resp_member', 'member_id'), ('uq_survey_resp_user', 'user_id'),
                      ('uq_survey_resp_anon', 'anon_key'), ('uq_survey_resp_guest', 'guest_token_hash')):
        op.create_index(name, 'survey_responses', ['survey_id', col], unique=True,
                        postgresql_where=sa.text(f'{col} IS NOT NULL'))

    op.create_table(
        'survey_participations',
        sa.Column('id', sa.Integer(), primary_key=True),
        sa.Column('survey_id', sa.Integer(), sa.ForeignKey('surveys.id', ondelete='CASCADE'), nullable=False),
        sa.Column('respondent_kind', sa.String(8), nullable=False),
        sa.Column('member_id', sa.Integer(), sa.ForeignKey('members.id', ondelete='CASCADE'), nullable=True),
        sa.Column('user_id', sa.Integer(), sa.ForeignKey('users.id', ondelete='CASCADE'), nullable=True),
        sa.Column('submitted_date', sa.Date(), nullable=False, server_default=sa.func.current_date()),
        sa.CheckConstraint("respondent_kind IN ('MEMBER','USER','GUEST')", name='ck_survey_part_kind'),
    )
    # NULL 은 서로 다른 값 취급이라 COALESCE 로 감싸야 중복이 막힌다
    op.create_index('uq_survey_participation', 'survey_participations',
                    ['survey_id', 'respondent_kind', sa.text('COALESCE(member_id, 0)'),
                     sa.text('COALESCE(user_id, 0)')], unique=True)

    op.create_table(
        'survey_files',
        sa.Column('id', pg.UUID(as_uuid=True), primary_key=True),
        sa.Column('survey_id', sa.Integer(), sa.ForeignKey('surveys.id', ondelete='CASCADE'), nullable=False),
        sa.Column('response_id', pg.UUID(as_uuid=True), sa.ForeignKey('survey_responses.id', ondelete='SET NULL'), nullable=True),
        sa.Column('question_id', sa.String(40), nullable=False),
        sa.Column('stored_name', sa.String(64), nullable=False),
        sa.Column('original_name', sa.String(255), nullable=False),
        sa.Column('content_type', sa.String(100), nullable=False),
        sa.Column('size', sa.Integer(), nullable=False),
        sa.Column('uploaded_by_kind', sa.String(8), nullable=False),
        sa.Column('uploaded_by_id', sa.Integer(), nullable=True),
        sa.Column('guest_token_hash', sa.String(64), nullable=True),
        sa.Column('created_at', TS, server_default=sa.func.now()),
    )
    op.create_index('ix_survey_files_survey_id', 'survey_files', ['survey_id'])

    op.create_table(
        'survey_rewards',
        sa.Column('id', sa.Integer(), primary_key=True),
        sa.Column('survey_id', sa.Integer(), sa.ForeignKey('surveys.id', ondelete='CASCADE'), nullable=False),
        sa.Column('question_id', sa.String(40), nullable=False),
        sa.Column('ledger_ids', pg.ARRAY(sa.Integer()), nullable=False, server_default=sa.text("'{}'")),
        sa.Column('member_ids', pg.ARRAY(sa.Integer()), nullable=False, server_default=sa.text("'{}'")),
        sa.Column('score', sa.Integer(), nullable=False),
        sa.Column('reason', sa.String(200), nullable=True),
        sa.Column('given_by_user_id', sa.Integer(), sa.ForeignKey('users.id', ondelete='SET NULL'), nullable=True),
        sa.Column('given_at', TS, server_default=sa.func.now()),
        sa.Column('cancelled_at', TS, nullable=True),
    )
    op.create_index('uq_survey_reward_active', 'survey_rewards', ['survey_id', 'question_id'], unique=True,
                    postgresql_where=sa.text('cancelled_at IS NULL'))

    op.add_column('announcements', sa.Column('survey_id', sa.Integer(),
                                             sa.ForeignKey('surveys.id', ondelete='SET NULL'), nullable=True))


def downgrade() -> None:
    op.drop_column('announcements', 'survey_id')
    op.drop_table('survey_rewards')
    op.drop_table('survey_files')
    op.drop_table('survey_participations')
    op.drop_table('survey_responses')
    op.drop_table('surveys')
