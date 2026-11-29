from sqlalchemy import (
    Boolean, CheckConstraint, Column, Date, ForeignKey, Index,
    Integer, Numeric, String, Text, UniqueConstraint, func, text,
    TIMESTAMP,
)
import uuid

from sqlalchemy.dialects.postgresql import ARRAY, JSONB, UUID
from sqlalchemy.orm import relationship

from app.database import Base


class Cohort(Base):
    """기수 공간 (33기, 34기 …). 멀티테넌시 루트 — 운영진/기수/세션/평가/장부가 기수별로 격리된다."""
    __tablename__ = "cohorts"

    id = Column(Integer, primary_key=True)
    number = Column(Integer, unique=True, nullable=False)  # 33, 34
    name = Column(String(50), nullable=False)              # "33기"
    # 발표 성장 리포트 표지 슬로건(기수별). NULL이면 프론트 기본 문구("당신의 가능성을 꽃피우기 위해")로 대체.
    slogan = Column(String(200), nullable=True)
    # 벌점·상점 규칙(services/penalty_rules.py). NULL·빠진 키 = 기본값.
    penalty_rules = Column(JSONB(none_as_null=True), nullable=True)
    is_current = Column(Boolean, server_default="false", nullable=False)  # 신규 계정 시딩·기본값 기준
    is_active = Column(Boolean, server_default="true", nullable=False)
    created_at = Column(TIMESTAMP(timezone=True), server_default=func.now())
    archived_at = Column(TIMESTAMP(timezone=True), nullable=True)


class User(Base):
    __tablename__ = "users"

    id = Column(Integer, primary_key=True)
    # NULL = 슈퍼관리자(전 기수 총괄). 그 외 운영진은 소속 기수로 스코프.
    cohort_id = Column(Integer, ForeignKey("cohorts.id", ondelete="RESTRICT"), nullable=True)
    # 기수별 스코프 unique(아래 __table_args__) — 전역 unique 아님. 다른 기수끼리는 동일 아이디 허용.
    username = Column(String(50), nullable=False)
    password_hash = Column(String(200), nullable=False)
    display_name = Column(String(50), nullable=False)
    role = Column(String(20), nullable=False, server_default="viewer")
    department = Column(String(30), nullable=True)  # 운영진 부서: 회장단, 인홍부, 학술부, 기획부, 총무부
    totp_secret = Column(String(100), nullable=True)
    is_active = Column(Boolean, default=True, server_default="true", nullable=False)
    created_at = Column(TIMESTAMP(timezone=True), server_default=func.now())
    # 패치노트를 어디까지 봤는지. 모달을 닫을 때만 갱신한다(접속 시각 아님).
    patch_seen_at = Column(TIMESTAMP(timezone=True), nullable=True)

    __table_args__ = (
        CheckConstraint(
            "role IN ('admin','manager','viewer','scoring_only')",
            name="ck_users_role",
        ),
        UniqueConstraint("cohort_id", "username", name="uq_users_cohort_username"),
    )


class GenerationAccount(Base):
    """기수 멤버 전용 계정 (ops 시스템과 무관)"""
    __tablename__ = "generation_accounts"

    id = Column(Integer, primary_key=True)
    member_id = Column(Integer, ForeignKey("members.id", ondelete="CASCADE"), nullable=False, index=True)
    # members.cohort_id 비정규화 — 기수별 unique(아래 __table_args__) 걸려면 이 테이블에 컬럼이 있어야 함.
    cohort_id = Column(Integer, ForeignKey("cohorts.id", ondelete="RESTRICT"), nullable=False)
    username = Column(String(50), nullable=False)
    password_hash = Column(String(200), nullable=False)
    is_active = Column(Boolean, default=True, server_default="true", nullable=False)
    created_at = Column(TIMESTAMP(timezone=True), server_default=func.now())
    patch_seen_at = Column(TIMESTAMP(timezone=True), nullable=True)

    __table_args__ = (
        UniqueConstraint("cohort_id", "username", name="uq_generation_accounts_cohort_username"),
    )

    member = relationship("Member", backref="generation_account")


class Member(Base):
    __tablename__ = "members"

    id = Column(Integer, primary_key=True)
    cohort_id = Column(Integer, ForeignKey("cohorts.id", ondelete="RESTRICT"), nullable=False)
    name = Column(String(50), nullable=False)
    name_initial = Column(String(10))
    email = Column(String(200))
    tags = Column(ARRAY(String), server_default=text("'{}'"))
    current_deposit = Column(Integer, default=20000)
    total_plus_score = Column(Integer, default=0)   # 항상 ≥ 0
    total_minus_score = Column(Integer, default=0)  # 항상 ≤ 0 (음수 저장)
    net_score = Column(Integer, default=0)           # DB 트리거 자동 갱신
    is_active = Column(Boolean, default=True)
    created_at = Column(TIMESTAMP(timezone=True), server_default=func.now())
    deactivated_at = Column(TIMESTAMP(timezone=True))
    # 비활성 사유 — WITHDRAWN(이탈)/GRADUATED(수료). 과거 세션 열람 시 이름 옆에 표시용.
    deactivation_reason = Column(String(20), nullable=True)

    __table_args__ = (
        CheckConstraint(
            "deactivation_reason IN ('WITHDRAWN','GRADUATED') OR deactivation_reason IS NULL",
            name="ck_members_deactivation_reason",
        ),
    )

    # Relationships
    attendances = relationship("Attendance", back_populates="member")
    assignments = relationship("Assignment", back_populates="member")
    ledger_entries = relationship("Ledger", back_populates="member")
    team_memberships = relationship("TeamMember", back_populates="member")


class NaverSession(Base):
    __tablename__ = "naver_sessions"

    id = Column(Integer, primary_key=True)
    storage_json = Column(JSONB, nullable=False)
    is_valid = Column(Boolean, default=True)
    created_at = Column(TIMESTAMP(timezone=True), server_default=func.now())
    validated_at = Column(TIMESTAMP(timezone=True), server_default=func.now())
    expires_hint = Column(TIMESTAMP(timezone=True))


class Session(Base):
    __tablename__ = "sessions"

    id = Column(Integer, primary_key=True)
    cohort_id = Column(Integer, ForeignKey("cohorts.id", ondelete="RESTRICT"), nullable=False)
    week_num = Column(Integer, nullable=False)  # 기수 내 유일 (uq_sessions_cohort_week)
    title = Column(String(100), nullable=False)
    date = Column(Date, nullable=False)
    type = Column(String(20), nullable=False)
    config = Column(
        JSONB,
        server_default=text(
            '\'{"has_ppt_email":true,"has_ppt":true,"has_review":true,"has_feedback":true,"is_holiday":false}\''
        ),
    )
    status = Column(String(20), server_default="SETUP")
    finalized_at = Column(TIMESTAMP(timezone=True))
    created_at = Column(TIMESTAMP(timezone=True), server_default=func.now())

    __table_args__ = (
        CheckConstraint("type IN ('INDIVIDUAL','TEAM')", name="ck_sessions_type"),
        CheckConstraint(
            "status IN ('SETUP','PREP','OPS','POST','SETTLEMENT','FINALIZED')",
            name="ck_sessions_status",
        ),
        UniqueConstraint("cohort_id", "week_num", name="uq_sessions_cohort_week"),
    )

    # Relationships
    teams = relationship("Team", back_populates="session", cascade="all, delete-orphan")
    attendances = relationship("Attendance", back_populates="session", cascade="all, delete-orphan")
    assignments = relationship("Assignment", back_populates="session", cascade="all, delete-orphan")
    ledger_entries = relationship("Ledger", back_populates="session")
    team_histories = relationship("TeamHistory", back_populates="session")


class Team(Base):
    __tablename__ = "teams"

    id = Column(Integer, primary_key=True)
    session_id = Column(Integer, ForeignKey("sessions.id", ondelete="CASCADE"))
    name = Column(String(50), nullable=False)
    presenter_order = Column(Integer)  # 발표 순서 (NULL = 미지정)
    created_at = Column(TIMESTAMP(timezone=True), server_default=func.now())

    # Relationships
    session = relationship("Session", back_populates="teams")
    # id 순 고정 — 팀 영상은 첫 멤버 id 로 저장되므로 순서가 흔들리면 영상이 엉뚱한 슬롯에 붙는다
    members = relationship("TeamMember", back_populates="team", cascade="all, delete-orphan", order_by="TeamMember.id")
    assignments = relationship("Assignment", back_populates="team")


class TeamMember(Base):
    __tablename__ = "team_members"

    id = Column(Integer, primary_key=True)
    team_id = Column(Integer, ForeignKey("teams.id", ondelete="CASCADE"))
    member_id = Column(Integer, ForeignKey("members.id"), index=True)

    __table_args__ = (
        UniqueConstraint("team_id", "member_id", name="uq_team_members"),
    )

    # Relationships
    team = relationship("Team", back_populates="members")
    member = relationship("Member", back_populates="team_memberships")


class TeamHistory(Base):
    __tablename__ = "team_history"

    id = Column(Integer, primary_key=True)
    session_id = Column(Integer, ForeignKey("sessions.id"))
    member_a_id = Column(Integer, ForeignKey("members.id"))
    member_b_id = Column(Integer, ForeignKey("members.id"))

    __table_args__ = (
        CheckConstraint("member_a_id < member_b_id", name="ck_team_history_order"),
        UniqueConstraint("session_id", "member_a_id", "member_b_id", name="uq_team_history"),
    )

    # Relationships
    session = relationship("Session", back_populates="team_histories")


class TeamBuildingBoard(Base):
    """팀 빌딩 도우미 보드 — 기수당 여러 개(예: 리슨업 팀빌딩, BP 팀빌딩). 진행 상태 저장."""
    __tablename__ = "team_building_boards"

    id = Column(Integer, primary_key=True)
    cohort_id = Column(Integer, ForeignKey("cohorts.id", ondelete="CASCADE"), nullable=False)
    name = Column(String(100), nullable=False)
    # 이 보드로 만든(또는 수동 연결한) 세션. 연결되면 다른 보드의 겹침 기준에선 세션으로 대체.
    session_id = Column(Integer, ForeignKey("sessions.id", ondelete="SET NULL"), nullable=True)
    # {selected_session_ids:[...], selected_board_ids:[...], num_teams:int, assignment:{"m12"|"u3": teamIndex|"pool"}, ...}
    data = Column(JSONB, nullable=False, server_default=text("'{}'"))
    # 누가 만들었는지 — 감사 로그와 별개로 보드 자체에 남겨 목록에서 바로 보이게 한다
    created_by = Column(String(100), nullable=True)       # 표기용 "이름(아이디)"
    created_by_username = Column(String(50), nullable=True)
    created_at = Column(TIMESTAMP(timezone=True), server_default=func.now())
    updated_at = Column(TIMESTAMP(timezone=True), server_default=func.now(), onupdate=func.now())


class Assignment(Base):
    __tablename__ = "assignments"

    id = Column(Integer, primary_key=True)
    session_id = Column(Integer, ForeignKey("sessions.id", ondelete="CASCADE"))
    member_id = Column(Integer, ForeignKey("members.id"), index=True)
    team_id = Column(Integer, ForeignKey("teams.id"))  # TEAM 세션 PPT용, 나머지 NULL
    type = Column(String(20), nullable=False)
    target_count = Column(Integer, default=1)
    current_count = Column(Integer, default=0)
    status = Column(String(20), server_default="PENDING")
    scanned_at = Column(TIMESTAMP(timezone=True))
    raw_data = Column(JSONB, server_default=text("'{}'"))
    target_member_ids = Column(ARRAY(Integer), nullable=True)
    # 피드백 대상 member_id 목록. 기본 1명, 결석 시 2명. FEEDBACK 타입에서 사용.

    __table_args__ = (
        CheckConstraint(
            "type IN ('PPT','PPT_EMAIL','REVIEW','FEEDBACK','HOMEWORK')",
            name="ck_assignments_type",
        ),
        CheckConstraint(
            "status IN ('PENDING','PASS','LATE','MISSING','EXEMPT')",
            name="ck_assignments_status",
        ),
        UniqueConstraint("session_id", "member_id", "type", name="uq_assignments"),
    )

    # Relationships
    session = relationship("Session", back_populates="assignments")
    member = relationship("Member", back_populates="assignments")
    team = relationship("Team", back_populates="assignments")


class Attendance(Base):
    __tablename__ = "attendance"

    id = Column(Integer, primary_key=True)
    session_id = Column(Integer, ForeignKey("sessions.id", ondelete="CASCADE"))
    member_id = Column(Integer, ForeignKey("members.id"), index=True)
    status = Column(String(20), server_default="PENDING")
    excuse_type = Column(String(10))
    excuse_text = Column(Text)
    note = Column(Text)  # 자유 메모 (예: 도착 시간)
    group_num = Column(Integer)  # 분반: 1 or 2, NULL = 분반 없음
    presenter_order = Column(Integer)  # 분반 내 발표 순서 (NULL = 미지정)
    # 인정사유 승인된 지각·조퇴 — 출결은 그대로, 벌점만 면제 (결석 인정사유는 EXCUSED)
    is_recognized = Column(Boolean, nullable=False, server_default="false")
    updated_at = Column(TIMESTAMP(timezone=True), server_default=func.now(), onupdate=func.now())

    __table_args__ = (
        CheckConstraint(
            "status IN ('PENDING','PRESENT','LATE_UNDER10','LATE_OVER10','EARLY_LEAVE','ABSENT','EXCUSED')",
            name="ck_attendance_status",
        ),
        CheckConstraint(
            "excuse_type IN ('PRE','POST') OR excuse_type IS NULL",
            name="ck_attendance_excuse_type",
        ),
        CheckConstraint(
            "group_num IN (1, 2) OR group_num IS NULL",
            name="ck_attendance_group_num",
        ),
        UniqueConstraint("session_id", "member_id", name="uq_attendance"),
    )

    # Relationships
    session = relationship("Session", back_populates="attendances")
    member = relationship("Member", back_populates="attendances")


class ExcuseSubmission(Base):
    """기수 포털에서 낸 사유서. 세션이 없어도 날짜 기준으로 받아 두고, 세션이 생기면 연결한다."""
    __tablename__ = "excuse_submissions"

    id = Column(Integer, primary_key=True)
    cohort_id = Column(Integer, ForeignKey("cohorts.id"), nullable=False, index=True)
    member_id = Column(Integer, ForeignKey("members.id"), nullable=False, index=True)
    target_date = Column(Date, nullable=False)
    excuse_type = Column(String(10), nullable=False)
    category = Column(String(20), nullable=False)
    reason_kind = Column(String(20), nullable=False)
    reason = Column(Text, nullable=False)
    review = Column(String(20))
    reviewed_by = Column(String(100))
    reviewed_at = Column(TIMESTAMP(timezone=True))
    session_id = Column(Integer, ForeignKey("sessions.id", ondelete="SET NULL"), index=True)
    # 이 사유서가 출결에 실제로 써넣은 상태. 운영진 값과 구분하는 유일한 근거.
    applied_status = Column(String(20))
    created_at = Column(TIMESTAMP(timezone=True), server_default=func.now(), nullable=False)
    updated_at = Column(TIMESTAMP(timezone=True), server_default=func.now(), onupdate=func.now())

    __table_args__ = (
        UniqueConstraint("member_id", "target_date", name="uq_excuse_member_date"),
        CheckConstraint("excuse_type IN ('PRE','POST')", name="ck_excuse_sub_type"),
        CheckConstraint("category IN ('ABSENT','LATE','EARLY_LEAVE')", name="ck_excuse_sub_category"),
        CheckConstraint("reason_kind IN ('NORMAL','RECOGNIZED')", name="ck_excuse_sub_reason_kind"),
        CheckConstraint("review IN ('PENDING','APPROVED','REJECTED') OR review IS NULL", name="ck_excuse_sub_review"),
    )

    member = relationship("Member")


class Ledger(Base):
    __tablename__ = "ledger"

    id = Column(Integer, primary_key=True)
    session_id = Column(Integer, ForeignKey("sessions.id"), index=True)  # NULL 허용 (세션 외 수동 처리)
    member_id = Column(Integer, ForeignKey("members.id"), index=True)
    type = Column(String(30), nullable=False)
    amount_krw = Column(Integer, default=0)   # 양수=입금, 음수=차감
    score_delta = Column(Integer, default=0)  # 양수=상점, 음수=벌점
    description = Column(Text, nullable=False)
    created_by = Column(String(20), server_default="system")
    created_at = Column(TIMESTAMP(timezone=True), server_default=func.now())
    deposit_after = Column(Integer, nullable=False)  # 처리 후 디파짓 잔액 스냅샷
    is_paid = Column(Boolean, nullable=True)  # MILESTONE_FINE 납부 여부

    __table_args__ = (
        CheckConstraint(
            "type IN ('FINE','MILESTONE_FINE','DEPOSIT_RECHARGE','DEPOSIT_ADJUST',"
            "'DEPOSIT_REFUND','DEPOSIT_FORFEIT','MERIT','ADJUSTMENT')",
            name="ck_ledger_type",
        ),
    )

    # Relationships
    session = relationship("Session", back_populates="ledger_entries")
    member = relationship("Member", back_populates="ledger_entries")


class TreasuryExpense(Base):
    """금고 지출 기록"""
    __tablename__ = "treasury_expenses"

    id = Column(Integer, primary_key=True)
    cohort_id = Column(Integer, ForeignKey("cohorts.id", ondelete="RESTRICT"), nullable=False)
    amount_krw = Column(Integer, nullable=False)
    description = Column(String(500), nullable=False)
    created_by = Column(String(50))
    created_at = Column(TIMESTAMP(timezone=True), server_default=func.now())


class CafePost(Base):
    """네이버 카페 게시판 미러 캐시 (cron 동기화)"""
    __tablename__ = "cafe_posts"

    id = Column(Integer, primary_key=True)
    cohort_id = Column(Integer, ForeignKey("cohorts.id", ondelete="RESTRICT"), nullable=False)
    article_id = Column(Integer, nullable=False)  # 기수 내 유일 (uq_cafe_posts_cohort_article)
    board_type = Column(String(20), nullable=False)
    title = Column(String(500))
    author_nick = Column(String(100))
    member_id = Column(Integer, ForeignKey("members.id"), nullable=True, index=True)
    week_num = Column(Integer, nullable=True)
    posted_at = Column(TIMESTAMP(timezone=True), nullable=True)
    is_deleted = Column(Boolean, default=False)
    first_seen_at = Column(TIMESTAMP(timezone=True), server_default=func.now())
    last_synced_at = Column(TIMESTAMP(timezone=True), server_default=func.now())

    __table_args__ = (
        CheckConstraint(
            "board_type IN ('REVIEW','PPT','VIDEO')",
            name="ck_cafe_posts_board_type",
        ),
        UniqueConstraint("cohort_id", "article_id", name="uq_cafe_posts_cohort_article"),
    )


# ── 발표 성장 리포트 ──────────────────────────────────────────────────────────

class EvalRound(Base):
    """평가 라운드 (초기/후기)"""
    __tablename__ = "eval_rounds"

    id = Column(Integer, primary_key=True)
    cohort_id = Column(Integer, ForeignKey("cohorts.id", ondelete="RESTRICT"), nullable=False)
    session_id = Column(Integer, ForeignKey("sessions.id"), nullable=True)
    round_type = Column(String(20), nullable=False)
    title = Column(String(100), nullable=False)
    is_open = Column(Boolean, default=False, server_default="false", nullable=False)
    results_open = Column(Boolean, default=False, server_default="false", nullable=False)
    created_at = Column(TIMESTAMP(timezone=True), server_default=func.now())
    closed_at = Column(TIMESTAMP(timezone=True), nullable=True)
    # 후기(FINAL) 라운드가 비교 대상으로 삼는 초기(INITIAL) 라운드. NULL이면 단일 리포트.
    compare_to_round_id = Column(
        Integer, ForeignKey("eval_rounds.id", ondelete="SET NULL"), nullable=True
    )
    # 결과 공개 시에도 결과를 숨길 멤버 id 목록(예: 당일 결석자). NULL/빈배열이면 전원 공개.
    hidden_member_ids = Column(ARRAY(Integer), nullable=True)

    __table_args__ = (
        CheckConstraint("round_type IN ('INITIAL','FINAL','COMBINED')", name="ck_eval_rounds_type"),
    )

    session = relationship("Session")
    assignments = relationship("EvalAssignment", back_populates="round", cascade="all, delete-orphan")


class EvalAssignment(Base):
    """평가 배정 (자기평가/청중평가)"""
    __tablename__ = "eval_assignments"

    id = Column(Integer, primary_key=True)
    round_id = Column(Integer, ForeignKey("eval_rounds.id", ondelete="CASCADE"), nullable=False)
    evaluator_user_id = Column(Integer, ForeignKey("users.id"), nullable=True, index=True)
    presenter_member_id = Column(Integer, ForeignKey("members.id"), nullable=False)
    eval_type = Column(String(20), nullable=False)
    submitted_at = Column(TIMESTAMP(timezone=True), nullable=True)
    # FINAL 라운드 SELF 평가에서 입력하는 성장 회고 서술형 (그 외에는 NULL)
    growth_reflection = Column(Text, nullable=True)

    __table_args__ = (
        CheckConstraint("eval_type IN ('SELF','AUDIENCE')", name="ck_eval_assign_type"),
        UniqueConstraint(
            "round_id", "evaluator_user_id", "presenter_member_id", "eval_type",
            name="uq_eval_assignment",
        ),
    )

    round = relationship("EvalRound", back_populates="assignments")
    evaluator = relationship("User")
    presenter = relationship("Member")
    responses = relationship("EvalResponse", back_populates="assignment", cascade="all, delete-orphan")


class EvalResponse(Base):
    """평가 응답 (문항별 점수)"""
    __tablename__ = "eval_responses"

    id = Column(Integer, primary_key=True)
    assignment_id = Column(Integer, ForeignKey("eval_assignments.id", ondelete="CASCADE"), nullable=False)
    question_key = Column(String(30), nullable=False)
    score = Column(Integer, nullable=False)

    __table_args__ = (
        CheckConstraint("score >= 1 AND score <= 5", name="ck_eval_response_score"),
        UniqueConstraint("assignment_id", "question_key", name="uq_eval_response_question"),
    )

    assignment = relationship("EvalAssignment", back_populates="responses")


# ── 실시간 익명 상호 피드백 (Padlet 스타일) ────────────────────────────────────
# 주의: 기존 Assignment.type='FEEDBACK'(세션 후 네이버 카페 댓글 과제)와 완전히 별개.

class LiveFeedbackBoard(Base):
    """세션별 실시간 피드백 보드 (개인/분반·팀 세션). EvalRound 라이프사이클 미러링."""
    __tablename__ = "live_feedback_boards"

    id = Column(Integer, primary_key=True)
    session_id = Column(Integer, ForeignKey("sessions.id", ondelete="CASCADE"), nullable=False, unique=True)
    title = Column(String(100), nullable=False)
    is_open = Column(Boolean, default=False, server_default="false", nullable=False)  # 공개/비공개
    # 발표자에 포함할 조퇴자(EARLY_LEAVE) member_id 목록 (개별 선택). 결석/공결은 항상 제외.
    early_leave_member_ids = Column(ARRAY(Integer), server_default=text("'{}'"), nullable=False)  # 미사용(조퇴는 항상 포함)
    # 운영진이 손으로 조정한 발표자 명단 — 출결로 계산한 명단에서 빼고/더한다.
    # 결석자라도 넣을 수 있고 출석자라도 뺄 수 있다. [{member_id, group_num}]
    added_presenters = Column(JSONB, nullable=False, server_default=text("'[]'"))
    # target_mode=TEAM 이면 여기 든 번호는 team_id 다(발표자 번호 = 팀 id).
    removed_member_ids = Column(ARRAY(Integer), server_default=text("'{}'"), nullable=False)
    # 피드백 대상: MEMBER=사람마다(개인 세션은 항상), TEAM=팀 전체(팀 세션에서만). 만들 때 정하고 안 바꾼다.
    target_mode = Column(String(6), nullable=False, server_default="MEMBER")
    # 보드별 피드백 카테고리 [{key,label,color}] — 기본 칭찬/발전
    categories = Column(
        JSONB,
        nullable=False,
        server_default=text(
            '\'[{"key":"praise","label":"칭찬","color":"emerald"},'
            '{"key":"improve","label":"발전","color":"amber"}]\''
        ),
    )
    created_at = Column(TIMESTAMP(timezone=True), server_default=func.now())
    closed_at = Column(TIMESTAMP(timezone=True), nullable=True)

    __table_args__ = (
        CheckConstraint("target_mode IN ('MEMBER', 'TEAM')", name="ck_live_feedback_board_target_mode"),
    )

    session = relationship("Session")
    posts = relationship("LiveFeedbackPost", back_populates="board", cascade="all, delete-orphan")
    aliases = relationship("LiveFeedbackAnonAlias", back_populates="board", cascade="all, delete-orphan")
    guests = relationship("LiveFeedbackGuest", back_populates="board", cascade="all, delete-orphan")


class LiveFeedbackGuest(Base):
    """기수원이 아닌 외부 발표자(이벤트성). 이 보드 안에만 존재 — 멤버·장부와 섞이지 않는다.
    API 에서는 발표자 번호를 -id(음수)로 내보내 기수원 member_id 와 구분한다."""
    __tablename__ = "live_feedback_guests"

    id = Column(Integer, primary_key=True)
    board_id = Column(Integer, ForeignKey("live_feedback_boards.id", ondelete="CASCADE"), nullable=False, index=True)
    name = Column(String(50), nullable=False)
    group_num = Column(Integer)
    created_at = Column(TIMESTAMP(timezone=True), server_default=func.now())

    board = relationship("LiveFeedbackBoard", back_populates="guests")


class LiveFeedbackPost(Base):
    """피드백 글 — 작성자(author)는 항상 저장(운영진 실명용), is_anonymous로 멤버 노출만 제어."""
    __tablename__ = "live_feedback_posts"

    id = Column(Integer, primary_key=True)
    board_id = Column(Integer, ForeignKey("live_feedback_boards.id", ondelete="CASCADE"), nullable=False)
    # 작성자: 기수원(author_member_id) 또는 운영진(author_user_id) 중 하나
    author_member_id = Column(Integer, ForeignKey("members.id"), nullable=True)
    author_user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=True)
    # 발표자: 기수원(presenter_member_id) 또는 외부 발표자(presenter_guest_id) 중 하나
    presenter_member_id = Column(Integer, ForeignKey("members.id"), nullable=True)
    presenter_guest_id = Column(Integer, ForeignKey("live_feedback_guests.id", ondelete="CASCADE"), nullable=True, index=True)
    # 팀 전체 대상(target_mode=TEAM). 팀이 지워지면 그 팀에 달린 글도 같이 지워진다.
    presenter_team_id = Column(Integer, ForeignKey("teams.id", ondelete="CASCADE"), nullable=True, index=True)
    # 카테고리별 내용 {categoryKey: text} — 최소 1개 필수 (보드 categories 키 기준)
    contents = Column(JSONB, nullable=False)
    is_anonymous = Column(Boolean, default=True, server_default="true", nullable=False)
    is_hidden = Column(Boolean, default=False, server_default="false", nullable=False)  # 운영진 소프트 가림
    created_at = Column(TIMESTAMP(timezone=True), server_default=func.now())

    __table_args__ = (
        CheckConstraint("contents <> '{}'::jsonb", name="ck_live_feedback_post_has_content"),
        CheckConstraint("num_nonnulls(presenter_member_id, presenter_guest_id, presenter_team_id) = 1",
                        name="ck_live_feedback_post_one_presenter"),
    )

    board = relationship("LiveFeedbackBoard", back_populates="posts")
    author = relationship("Member", foreign_keys=[author_member_id])
    author_user = relationship("User", foreign_keys=[author_user_id])
    presenter = relationship("Member", foreign_keys=[presenter_member_id])
    presenter_guest = relationship("LiveFeedbackGuest")
    presenter_team = relationship("Team")
    reactions = relationship("LiveFeedbackReaction", back_populates="post", cascade="all, delete-orphan")
    comments = relationship(
        "LiveFeedbackComment", back_populates="post", cascade="all, delete-orphan",
        order_by="LiveFeedbackComment.created_at",
    )


class LiveFeedbackReaction(Base):
    """피드백 글에 대한 이모지 반응 (멤버 1인당 글당 이모지당 1개)."""
    __tablename__ = "live_feedback_reactions"

    id = Column(Integer, primary_key=True)
    post_id = Column(Integer, ForeignKey("live_feedback_posts.id", ondelete="CASCADE"), nullable=False)
    # 반응 주체: 기수원(member_id) 또는 운영진(user_id) 중 하나
    member_id = Column(Integer, ForeignKey("members.id"), nullable=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=True)
    emoji = Column(String(16), nullable=False)
    created_at = Column(TIMESTAMP(timezone=True), server_default=func.now())

    __table_args__ = (
        Index("uq_lf_reaction_member", "post_id", "member_id", "emoji",
              unique=True, postgresql_where=text("member_id IS NOT NULL")),
        Index("uq_lf_reaction_user", "post_id", "user_id", "emoji",
              unique=True, postgresql_where=text("user_id IS NOT NULL")),
    )

    post = relationship("LiveFeedbackPost", back_populates="reactions")


class LiveFeedbackComment(Base):
    """피드백 글에 대한 댓글 (패들렛 스타일). 익명 방화벽은 post와 동일 규칙."""
    __tablename__ = "live_feedback_comments"

    id = Column(Integer, primary_key=True)
    post_id = Column(Integer, ForeignKey("live_feedback_posts.id", ondelete="CASCADE"), nullable=False, index=True)
    # 작성자: 기수원(author_member_id) 또는 운영진(author_user_id) 중 하나
    author_member_id = Column(Integer, ForeignKey("members.id"), nullable=True)
    author_user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=True)
    content = Column(Text, nullable=False)
    is_anonymous = Column(Boolean, default=True, server_default="true", nullable=False)
    created_at = Column(TIMESTAMP(timezone=True), server_default=func.now())

    post = relationship("LiveFeedbackPost", back_populates="comments")
    author = relationship("Member", foreign_keys=[author_member_id])
    author_user = relationship("User", foreign_keys=[author_user_id])


class LiveFeedbackAnonAlias(Base):
    """보드 내 멤버별 익명 닉네임 매핑 (같은 보드에서 같은 작성자는 같은 닉네임, 역추적 불가)."""
    __tablename__ = "live_feedback_anon_aliases"

    id = Column(Integer, primary_key=True)
    board_id = Column(Integer, ForeignKey("live_feedback_boards.id", ondelete="CASCADE"), nullable=False)
    # 익명 작성자: 기수원(member_id) 또는 운영진(user_id) 중 하나
    member_id = Column(Integer, ForeignKey("members.id"), nullable=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=True)
    alias = Column(String(40), nullable=False)
    created_at = Column(TIMESTAMP(timezone=True), server_default=func.now())

    __table_args__ = (
        Index("uq_lf_alias_member", "board_id", "member_id", unique=True,
              postgresql_where=text("member_id IS NOT NULL")),
        Index("uq_lf_alias_user", "board_id", "user_id", unique=True,
              postgresql_where=text("user_id IS NOT NULL")),
        UniqueConstraint("board_id", "alias", name="uq_live_feedback_alias_unique"),
    )

    board = relationship("LiveFeedbackBoard", back_populates="aliases")


# ── 웹 푸시 알림 + 공지 ────────────────────────────────────────────────────────

class PushSubscription(Base):
    """웹 푸시 구독 — 운영진(User) 또는 기수원(Member) 한 명의 기기에 묶임. 로그아웃 시 삭제."""
    __tablename__ = "push_subscriptions"

    id = Column(Integer, primary_key=True)
    cohort_id = Column(Integer, ForeignKey("cohorts.id", ondelete="CASCADE"), nullable=True)  # 슈퍼관리자=NULL
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=True)
    member_id = Column(Integer, ForeignKey("members.id", ondelete="CASCADE"), nullable=True)
    endpoint = Column(Text, nullable=False, unique=True)
    p256dh = Column(String(200), nullable=False)
    auth = Column(String(100), nullable=False)
    ua = Column(String(300), nullable=True)
    created_at = Column(TIMESTAMP(timezone=True), server_default=func.now())

    __table_args__ = (
        CheckConstraint("user_id IS NOT NULL OR member_id IS NOT NULL", name="ck_push_sub_user_or_member"),
    )


class Announcement(Base):
    """기수 공지/자료실 — 운영진 작성, 게시판형 리치 HTML 본문. 작성 시 대상에 푸시 발송.
    kind 로 '공지(notice)'와 '자료실(resource)'을 한 테이블에서 나눈다 — 댓글·반응·열람
    집계가 완전히 같아서 테이블을 쪼개면 그 로직을 전부 두 벌로 만들어야 한다."""
    __tablename__ = "announcements"

    id = Column(Integer, primary_key=True)
    cohort_id = Column(Integer, ForeignKey("cohorts.id", ondelete="CASCADE"), nullable=False)
    kind = Column(String(10), nullable=False, server_default="notice", index=True)  # notice|resource
    title = Column(String(200), nullable=False)
    content = Column(Text, nullable=False)  # DOMPurify로 정제된 HTML
    target = Column(String(20), nullable=False, server_default="members")  # members|staff|all|select
    target_member_ids = Column(ARRAY(Integer), nullable=True)  # target=select 시 대상 멤버
    tags = Column(ARRAY(String), nullable=True)  # 해시태그
    created_by = Column(String(50), nullable=True)  # 표기용 "이름 · 부서"
    author_username = Column(String(50), nullable=True)  # 알림 대상(작성 운영진)
    pushed = Column(Boolean, default=False, server_default="false", nullable=False)
    created_at = Column(TIMESTAMP(timezone=True), server_default=func.now())
    updated_at = Column(TIMESTAMP(timezone=True), server_default=func.now(), onupdate=func.now())
    # 순수 조회수 — 상세를 연 횟수. 같은 사람이 여러 번 열면 그만큼 올라간다.
    # '몇 명이 읽었나'(announcement_reads)와는 다른 숫자다. 게시판 조회수와 같은 의미.
    view_count = Column(Integer, nullable=False, server_default="0")
    # 제목/본문이 실제로 바뀐 시각. 대상 변경이나 태그 수정으로는 안 움직인다 —
    # 이 값보다 이전에 읽은 사람은 '안 읽음'으로 되돌려 다시 읽게 한다.
    content_updated_at = Column(TIMESTAMP(timezone=True), server_default=func.now(), nullable=True)
    survey_id = Column(Integer, ForeignKey("surveys.id", ondelete="SET NULL"), nullable=True)

    reaction_rows = relationship("AnnouncementReaction", back_populates="announcement", cascade="all, delete-orphan")

    __table_args__ = (
        CheckConstraint("target IN ('members','staff','all','select')", name="ck_announcement_target"),
        CheckConstraint("kind IN ('notice','resource')", name="ck_announcement_kind"),
    )


class Survey(Base):
    """앱 안 설문. schema(JSONB)에 페이지·질문 정의를 통째로 담는다 (설계 2장)."""
    __tablename__ = "surveys"

    id = Column(Integer, primary_key=True)
    cohort_id = Column(Integer, ForeignKey("cohorts.id", ondelete="CASCADE"), nullable=False, index=True)
    title = Column(String(200), nullable=False)
    description = Column(Text, nullable=True)
    status = Column(String(12), nullable=False, server_default="DRAFT")
    opens_at = Column(TIMESTAMP(timezone=True), nullable=True)
    schema = Column(JSONB, nullable=False, server_default=text("""'{"pages": []}'::jsonb"""))
    schema_version = Column(Integer, nullable=False, server_default="1")  # 저장마다 +1 (낙관적 잠금)
    audience = Column(String(16), nullable=False, server_default="MEMBERS_STAFF")
    audience_member_ids = Column(ARRAY(Integer), nullable=True)
    audience_user_ids = Column(ARRAY(Integer), nullable=True)
    anonymity = Column(String(12), nullable=False, server_default="NAMED")
    closes_at = Column(TIMESTAMP(timezone=True), nullable=True)
    max_responses = Column(Integer, nullable=True)
    remind_hours = Column(Integer, nullable=True, server_default="3")
    allow_edit = Column(Boolean, nullable=False, server_default="true")
    one_per_person = Column(Boolean, nullable=False, server_default="true")
    shuffle_questions = Column(Boolean, nullable=False, server_default="false")
    show_progress = Column(Boolean, nullable=False, server_default="true")
    confirm_message = Column(Text, nullable=True)
    team_session_id = Column(Integer, ForeignKey("sessions.id", ondelete="SET NULL"), nullable=True)
    public_token = Column(String(64), nullable=False, unique=True)
    snapshot = Column(JSONB, nullable=True)  # 시작 시 고정: 대상 명단·팀 구성·후보 명단
    preset_key = Column(String(50), nullable=True)
    opened_at = Column(TIMESTAMP(timezone=True), nullable=True)
    closed_at = Column(TIMESTAMP(timezone=True), nullable=True)
    reminded_at = Column(TIMESTAMP(timezone=True), nullable=True)
    guest_uploads_blocked = Column(Boolean, nullable=False, server_default="false")
    push_on_open = Column(Boolean, nullable=False, server_default="true")  # 예약 열기 때 알림
    deleted_at = Column(TIMESTAMP(timezone=True), nullable=True)  # 휴지통
    created_by_user_id = Column(Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    created_at = Column(TIMESTAMP(timezone=True), server_default=func.now())
    updated_at = Column(TIMESTAMP(timezone=True), server_default=func.now(), onupdate=func.now())

    __table_args__ = (
        CheckConstraint("status IN ('DRAFT','SCHEDULED','OPEN','PAUSED','CLOSED')", name="ck_survey_status"),
        CheckConstraint("audience IN ('MEMBERS_STAFF','MEMBERS','ANYONE','SELECTED')", name="ck_survey_audience"),
        CheckConstraint("anonymity IN ('NAMED','ANON','ANON_STRICT')", name="ck_survey_anonymity"),
    )


class SurveyResponse(Base):
    """설문 응답 1건. id 는 uuid — 완전 익명에서 순번으로 순서를 추정하지 못하게."""
    __tablename__ = "survey_responses"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    survey_id = Column(Integer, ForeignKey("surveys.id", ondelete="CASCADE"), nullable=False, index=True)
    respondent_kind = Column(String(8), nullable=False)
    member_id = Column(Integer, ForeignKey("members.id", ondelete="CASCADE"), nullable=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=True)
    anon_key = Column(String(64), nullable=True)  # HMAC(서버키, "{survey_id}:{kind}:{id}")
    guest_token_hash = Column(String(64), nullable=True)
    guest_name = Column(String(50), nullable=True)
    team_id = Column(Integer, nullable=True)  # snapshot 기준 팀 (FK 없음 — 익명 연결 고리 최소화)
    answers = Column(JSONB, nullable=False, server_default=text("'{}'::jsonb"))
    schema_version = Column(Integer, nullable=False, server_default="1")
    submitted_at = Column(TIMESTAMP(timezone=True), server_default=func.now())  # 완전 익명은 날짜만
    updated_at = Column(TIMESTAMP(timezone=True), nullable=True)  # 완전 익명은 저장 안 함
    edit_count = Column(Integer, nullable=True)  # 완전 익명은 저장 안 함
    ip = Column(String(45), nullable=True)  # 계정 없음만

    __table_args__ = (
        CheckConstraint("respondent_kind IN ('MEMBER','USER','GUEST')", name="ck_survey_response_kind"),
        Index("uq_survey_resp_member", "survey_id", "member_id", unique=True, postgresql_where=text("member_id IS NOT NULL")),
        Index("uq_survey_resp_user", "survey_id", "user_id", unique=True, postgresql_where=text("user_id IS NOT NULL")),
        Index("uq_survey_resp_anon", "survey_id", "anon_key", unique=True, postgresql_where=text("anon_key IS NOT NULL")),
        Index("uq_survey_resp_guest", "survey_id", "guest_token_hash", unique=True,
              postgresql_where=text("guest_token_hash IS NOT NULL")),
    )


class SurveyParticipation(Base):
    """완전 익명 설문의 '냈다' 기록 — 응답 행과 잇는 값이 없다. 날짜만."""
    __tablename__ = "survey_participations"

    id = Column(Integer, primary_key=True)
    survey_id = Column(Integer, ForeignKey("surveys.id", ondelete="CASCADE"), nullable=False)
    respondent_kind = Column(String(8), nullable=False)
    member_id = Column(Integer, ForeignKey("members.id", ondelete="CASCADE"), nullable=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=True)
    submitted_date = Column(Date, nullable=False, server_default=func.current_date())

    __table_args__ = (
        CheckConstraint("respondent_kind IN ('MEMBER','USER','GUEST')", name="ck_survey_part_kind"),
        # NULL 은 서로 다른 값으로 취급돼 평범한 유니크로는 중복을 못 막으므로 COALESCE 로 감싼다.
        Index("uq_survey_participation", "survey_id", "respondent_kind",
              text("COALESCE(member_id, 0)"), text("COALESCE(user_id, 0)"), unique=True),
    )


class SurveyFile(Base):
    """설문 파일 질문 업로드. 제출 전엔 response_id 가 비어 있고, 24시간 넘게 비면 cron 이 정리."""
    __tablename__ = "survey_files"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    survey_id = Column(Integer, ForeignKey("surveys.id", ondelete="CASCADE"), nullable=False, index=True)
    response_id = Column(UUID(as_uuid=True), ForeignKey("survey_responses.id", ondelete="SET NULL"), nullable=True)
    question_id = Column(String(40), nullable=False)
    stored_name = Column(String(64), nullable=False)
    original_name = Column(String(255), nullable=False)
    content_type = Column(String(100), nullable=False)
    size = Column(Integer, nullable=False)
    uploaded_by_kind = Column(String(8), nullable=False)
    uploaded_by_id = Column(Integer, nullable=True)
    guest_token_hash = Column(String(64), nullable=True)
    created_at = Column(TIMESTAMP(timezone=True), server_default=func.now())


class SurveyReward(Base):
    """설문 질문별 상점 지급 기록. 질문당 활성 지급은 1건 — 두 번 지급 불가."""
    __tablename__ = "survey_rewards"

    id = Column(Integer, primary_key=True)
    survey_id = Column(Integer, ForeignKey("surveys.id", ondelete="CASCADE"), nullable=False)
    question_id = Column(String(40), nullable=False)
    ledger_ids = Column(ARRAY(Integer), nullable=False, server_default=text("'{}'"))
    member_ids = Column(ARRAY(Integer), nullable=False, server_default=text("'{}'"))
    score = Column(Integer, nullable=False)
    reason = Column(String(200), nullable=True)
    given_by_user_id = Column(Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    given_at = Column(TIMESTAMP(timezone=True), server_default=func.now())
    cancelled_at = Column(TIMESTAMP(timezone=True), nullable=True)

    __table_args__ = (
        Index("uq_survey_reward_active", "survey_id", "question_id", unique=True,
              postgresql_where=text("cancelled_at IS NULL")),
    )


class AnnouncementReaction(Base):
    """공지에 대한 기수원의 이모지 반응 (멤버 1인당 공지당 이모지당 1개)."""
    __tablename__ = "announcement_reactions"

    id = Column(Integer, primary_key=True)
    announcement_id = Column(Integer, ForeignKey("announcements.id", ondelete="CASCADE"), nullable=False)
    # 반응 주체: 기수원(member_id) 또는 운영진(user_id) 중 하나만 채워짐
    member_id = Column(Integer, ForeignKey("members.id", ondelete="CASCADE"), nullable=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=True)
    emoji = Column(String(16), nullable=False)
    created_at = Column(TIMESTAMP(timezone=True), server_default=func.now())

    announcement = relationship("Announcement", back_populates="reaction_rows")

    __table_args__ = (
        Index("uq_ann_reaction_member", "announcement_id", "member_id", "emoji",
              unique=True, postgresql_where=text("member_id IS NOT NULL")),
        Index("uq_ann_reaction_user", "announcement_id", "user_id", "emoji",
              unique=True, postgresql_where=text("user_id IS NOT NULL")),
    )


class AnnouncementRead(Base):
    """공지 열람 기록 — 상세 화면을 연 사람당 1행.
    read_at=처음 연 시각(보존), last_read_at=마지막으로 연 시각(재열람마다 갱신).
    글이 수정되면 행을 지우지 않고 last_read_at 과 content_updated_at 을 비교해 판정한다."""
    __tablename__ = "announcement_reads"

    id = Column(Integer, primary_key=True)
    announcement_id = Column(Integer, ForeignKey("announcements.id", ondelete="CASCADE"), nullable=False)
    # 열람 주체: 기수원(member_id) 또는 운영진(user_id) 중 하나만 채워짐
    member_id = Column(Integer, ForeignKey("members.id", ondelete="CASCADE"), nullable=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=True)
    read_at = Column(TIMESTAMP(timezone=True), server_default=func.now())
    last_read_at = Column(TIMESTAMP(timezone=True), server_default=func.now())

    __table_args__ = (
        Index("uq_ann_read_member", "announcement_id", "member_id",
              unique=True, postgresql_where=text("member_id IS NOT NULL")),
        Index("uq_ann_read_user", "announcement_id", "user_id",
              unique=True, postgresql_where=text("user_id IS NOT NULL")),
    )


class AnnouncementComment(Base):
    """공지에 대한 기수원 댓글."""
    __tablename__ = "announcement_comments"

    id = Column(Integer, primary_key=True)
    announcement_id = Column(Integer, ForeignKey("announcements.id", ondelete="CASCADE"), nullable=False)
    # 댓글 주체: 기수원(member_id) 또는 운영진(user_id) 중 하나만 채워짐
    member_id = Column(Integer, ForeignKey("members.id", ondelete="CASCADE"), nullable=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=True)
    content = Column(String(1000), nullable=False)
    created_at = Column(TIMESTAMP(timezone=True), server_default=func.now())


# ── 심사·점수 집계 (공개 링크 채점) ────────────────────────────────────────────
# 주의: 여기서 "score"는 심사 점수다. 상벌점(Member.net_score)·평가 리커트
# 점수(EvalResponse.score)와는 완전히 별개 도메인.

class ScoringRound(Base):
    """심사 라운드 — 공개 링크로 배포되는 채점 폼 1개. 세션 연동 또는 독립 이벤트."""
    __tablename__ = "scoring_rounds"

    id = Column(Integer, primary_key=True)
    cohort_id = Column(Integer, ForeignKey("cohorts.id", ondelete="RESTRICT"), nullable=False)
    # NULL = 세션과 무관한 독립 심사 이벤트 (대상 팀을 직접 입력)
    session_id = Column(Integer, ForeignKey("sessions.id", ondelete="SET NULL"), nullable=True)
    name = Column(String(100), nullable=False)
    intro = Column(Text, nullable=True)  # 참가자에게 보여줄 안내문 (수정 방법 안내 포함)

    public_token = Column(String(64), nullable=False, unique=True)  # secrets.token_urlsafe(32)
    is_open = Column(Boolean, default=False, server_default="false", nullable=False)
    opened_at = Column(TIMESTAMP(timezone=True), nullable=True)
    closed_at = Column(TIMESTAMP(timezone=True), nullable=True)

    # 그룹 총점(비중) — 제출 인원과 무관하게 고정. 실제 제출자 수로 자동 정규화된다.
    judge_weight = Column(Numeric(6, 2), nullable=False, server_default="80")
    observer_weight = Column(Numeric(6, 2), nullable=False, server_default="20")

    observer_mode = Column(String(20), nullable=False, server_default="RANK")  # SCORE|RANK
    # observer_mode='RANK' 일 때 등수 가중치 — **퍼센트**로 표기한다 (합 100).
    # 엔진이 합계로 나눠 정규화하므로 실제로는 상대 비율로만 작동한다.
    # 주의: 콜론 뒤에 공백 필수 — sa.text()는 ':1' 을 바인드 파라미터로 오인해 NULL로 렌더링한다.
    rank_points = Column(
        JSONB,
        nullable=False,
        server_default=text(
            '\'[{"rank": 1, "points": 50}, {"rank": 2, "points": 30}, {"rank": 3, "points": 20}]\''
        ),
    )
    exclude_own_team = Column(Boolean, default=False, server_default="false", nullable=False)
    # 청중(RANK 모드) 전용 — 켜면 팀별 피드백을 모두 채워야 제출된다. 심사위원 총평엔 적용 안 함.
    require_feedback = Column(Boolean, default=False, server_default="false", nullable=False)
    # RANK 모드 + 부가 있을 때 — 켜면 청중이 부마다 따로 등수를 고르고, 청중 점수도 부 안에서 배분한다.
    rank_per_part = Column(Boolean, default=False, server_default="false", nullable=False)

    # 청중 소그룹 라벨. 집계에는 영향을 주지 않고 제출현황·결과를 그룹별로 나눠 보기 위한
    # 분류일 뿐이다. 빈 배열이면 그룹을 묻지 않는다. (운영자가 자유롭게 편집 — 아래는 기본값)
    observer_groups = Column(
        JSONB, nullable=False,
        server_default=text('\'["기수", "운영진", "참관위원", "일반청중(OB·기타)"]\''),
    )

    # 청중 피드백 폼에 지금 노출할 부 — NULL이면 부 배정과 무관하게 전체 팀이 보인다(기본/구버전 호환).
    # 부가 삭제되면 DB가 자동으로 NULL로 되돌린다(ondelete=SET NULL).
    active_part_id = Column(Integer, ForeignKey("scoring_parts.id", ondelete="SET NULL"), nullable=True)

    # 순위/피드백 투표폼(sheet 화면) 상단에 보여줄 안내문. intro와 달리 역할 선택 뒤에도 계속 보인다.
    rank_form_notice = Column(Text, nullable=True)
    feedback_form_notice = Column(Text, nullable=True)

    # 이 라운드를 열람할 수 없는 부서 목록(운영진 관리 화면 한정, 공개 링크는 무관). 예: ["회장단"]
    restricted_departments = Column(JSONB, nullable=True)
    # restricted_departments에 걸려도 예외로 열람 허용할 계정(username) 목록
    restricted_exception_usernames = Column(JSONB, nullable=True)

    # 다동아리 연합 이벤트 전용 — 청중 소그룹(observer_groups)을 그대로 "동아리" 축으로 재사용한다.
    # "부"(ScoringPart)와는 무관 — 그건 순수 타임라인 페이징이고 이 필드들은 절대 건드리지 않는다.
    multi_club_mode = Column(Boolean, nullable=False, server_default="false")
    # observer_groups 중 "외부 청중"으로 분류된 라벨들(복수 가능, 계산 시 전부 합쳐 단일 풀로 취급).
    # 여기 없는 라벨은 전부 "내부"로 취급.
    external_group_labels = Column(JSONB, nullable=True)
    # 소그룹 라벨 → 그 소그룹이 투표할 수 없는 target_id 목록. 예: {"유니브피티": [13,14,15]}
    # = 그 팀들이 유니브피티 소속이라는 뜻을 데이터로 표현하는 것 — 팀에 별도 "동아리" 필드는 없다.
    group_blocked_targets = Column(JSONB, nullable=True)
    # 청중상(내부+외부 청중 100%) 산정 시 내부/외부 비중 — 합 100 기준(권장, 강제 아님)
    internal_audience_weight = Column(Numeric(6, 2), nullable=False, server_default="50")
    external_audience_weight = Column(Numeric(6, 2), nullable=False, server_default="50")

    created_at = Column(TIMESTAMP(timezone=True), server_default=func.now())
    updated_at = Column(TIMESTAMP(timezone=True), server_default=func.now(), onupdate=func.now())

    __table_args__ = (
        CheckConstraint("observer_mode IN ('SCORE','RANK')", name="ck_scoring_round_observer_mode"),
        Index("ix_scoring_rounds_cohort", "cohort_id"),
    )

    areas = relationship(
        "ScoringArea", back_populates="round",
        cascade="all, delete-orphan", order_by="ScoringArea.order_num",
    )
    criteria = relationship(
        "ScoringCriterion", back_populates="round",
        cascade="all, delete-orphan", order_by="ScoringCriterion.order_num",
    )
    targets = relationship(
        "ScoringTarget", back_populates="round",
        cascade="all, delete-orphan", order_by="ScoringTarget.order_num",
    )
    parts = relationship(
        "ScoringPart", back_populates="round", foreign_keys="ScoringPart.round_id",
        cascade="all, delete-orphan", order_by="ScoringPart.order_num",
    )
    # order_by 없으면 추가·삭제할 때마다 조회 순서가 흔들릴 수 있다 — id(생성 순서)로 고정.
    roster = relationship(
        "ScoringRosterEntry", back_populates="round", cascade="all, delete-orphan",
        order_by="ScoringRosterEntry.id",
    )
    participants = relationship("ScoringParticipant", back_populates="round", cascade="all, delete-orphan")
    deduction_rules = relationship(
        "ScoringDeductionRule", back_populates="round",
        cascade="all, delete-orphan", order_by="ScoringDeductionRule.order_num",
    )
    deductions = relationship("ScoringDeduction", back_populates="round", cascade="all, delete-orphan")


class ScoringArea(Base):
    """심사 영역 — 세부항목(ScoringCriterion)의 상위 그룹. 영역 만점 = 세부항목 배점 합.

    영역에 세부항목이 없으면 영역 자체를 하나의 채점 단위로 쓴다(max_score로 통째 채점).
    """
    __tablename__ = "scoring_areas"

    id = Column(Integer, primary_key=True)
    round_id = Column(Integer, ForeignKey("scoring_rounds.id", ondelete="CASCADE"), nullable=False)
    label = Column(String(100), nullable=False)
    description = Column(Text, nullable=True)
    max_score = Column(Numeric(6, 2), nullable=False)  # 세부항목 있으면 그 합과 일치해야 함
    order_num = Column(Integer, nullable=False, server_default="0")

    __table_args__ = (
        CheckConstraint("max_score > 0", name="ck_scoring_area_max_score"),
        Index("ix_scoring_areas_round", "round_id"),
    )

    round = relationship("ScoringRound", back_populates="areas")
    criteria = relationship(
        "ScoringCriterion", back_populates="area",
        cascade="all, delete-orphan", order_by="ScoringCriterion.order_num",
    )


class ScoringCriterion(Base):
    """심사 세부항목 — 영역(area) 아래의 채점 라인. area_id=NULL이면 미분류(평면) 기준."""
    __tablename__ = "scoring_criteria"

    id = Column(Integer, primary_key=True)
    round_id = Column(Integer, ForeignKey("scoring_rounds.id", ondelete="CASCADE"), nullable=False)
    # NULL = 미분류(구버전 평면 기준). 값 있으면 해당 영역의 세부항목.
    area_id = Column(Integer, ForeignKey("scoring_areas.id", ondelete="CASCADE"), nullable=True)
    label = Column(String(100), nullable=False)
    description = Column(Text, nullable=True)
    max_score = Column(Numeric(6, 2), nullable=False)
    order_num = Column(Integer, nullable=False, server_default="0")

    __table_args__ = (
        CheckConstraint("max_score > 0", name="ck_scoring_criterion_max_score"),
        Index("ix_scoring_criteria_round", "round_id"),
        Index("ix_scoring_criteria_area", "area_id"),
    )

    round = relationship("ScoringRound", back_populates="criteria")
    area = relationship("ScoringArea", back_populates="criteria")


class ScoringPart(Base):
    """심사 라운드의 '부' 나누기 — 팀을 파트별로 묶어 공개 청중 피드백 폼 노출을 제어한다.

    순수 표시/노출 개념이다. 채점·순위·감점·집계 로직에는 절대 영향을 주지 않는다.
    """
    __tablename__ = "scoring_parts"

    id = Column(Integer, primary_key=True)
    round_id = Column(Integer, ForeignKey("scoring_rounds.id", ondelete="CASCADE"), nullable=False)
    label = Column(String(50), nullable=False)
    order_num = Column(Integer, nullable=False, server_default="0")

    __table_args__ = (
        Index("ix_scoring_parts_round", "round_id"),
    )

    round = relationship("ScoringRound", back_populates="parts", foreign_keys="ScoringPart.round_id")


class ScoringTarget(Base):
    """심사 대상 = 팀. 세션 연동 시 Team에서 임포트, 독립 모드에선 이름만 직접 입력."""
    __tablename__ = "scoring_targets"

    id = Column(Integer, primary_key=True)
    round_id = Column(Integer, ForeignKey("scoring_rounds.id", ondelete="CASCADE"), nullable=False)
    team_id = Column(Integer, ForeignKey("teams.id", ondelete="SET NULL"), nullable=True)
    name = Column(String(100), nullable=False)  # 원본/식별용 (세션 팀 이름: "1조")
    # 평가 폼·결과에 실제로 보이는 이름. 비어 있으면 name을 쓴다.
    # 세션을 다시 임포트해도 team_id가 같으면 이 값은 보존된다.
    display_name = Column(String(100), nullable=True)
    order_num = Column(Integer, nullable=False, server_default="0")
    # 이 팀이 속한 부 — NULL(미배정)이면 활성 부가 있어도 청중 피드백 폼엔 안 보인다.
    part_id = Column(Integer, ForeignKey("scoring_parts.id", ondelete="SET NULL"), nullable=True)
    # 자기팀 제외 판정용 스냅샷 (세션 연동 시 TeamMember에서 복사)
    member_ids = Column(ARRAY(Integer), nullable=False, server_default=text("'{}'"))
    # 팀원 이름 스냅샷 — 채점 폼에서 "어느 팀인지" 알아보게 하는 표시용.
    # 이름만 따로 두는 이유: 독립 모드(외부 팀)에는 member_id가 없고, 멤버가 나중에 바뀌어도
    # 심사 당시의 팀 구성이 보존돼야 하기 때문.
    member_names = Column(ARRAY(String), nullable=False, server_default=text("'{}'"))

    __table_args__ = (
        Index("ix_scoring_targets_round", "round_id"),
    )

    round = relationship("ScoringRound", back_populates="targets")


class ScoringRosterEntry(Base):
    """사전 등록 명단 — 제출자 이름 매칭 + 제출 현황 체크리스트의 기준."""
    __tablename__ = "scoring_roster"

    id = Column(Integer, primary_key=True)
    round_id = Column(Integer, ForeignKey("scoring_rounds.id", ondelete="CASCADE"), nullable=False)
    name = Column(String(50), nullable=False)
    role = Column(String(20), nullable=False, server_default="ANY")  # JUDGE|OBSERVER|ANY
    member_id = Column(Integer, ForeignKey("members.id", ondelete="SET NULL"), nullable=True)
    note = Column(String(100), nullable=True)  # 소속 등 표시용
    # 이 사람의 기본 소그룹. 제출 시 본인이 안 고르면 이 값을 물려받는다.
    # (기수 멤버 임포트 → "기수", 운영진 임포트 → "운영진" 처럼 한 번에 태깅)
    group_label = Column(String(30), nullable=True)

    __table_args__ = (
        CheckConstraint("role IN ('JUDGE','OBSERVER','ANY')", name="ck_scoring_roster_role"),
        Index("ix_scoring_roster_round", "round_id"),
    )

    round = relationship("ScoringRound", back_populates="roster")
    member = relationship("Member")


class ScoringParticipant(Base):
    """제출자 — 공개 폼에서 이름을 입력한 심사위원/참관위원 1명 (또는 운영진 대리 입력)."""
    __tablename__ = "scoring_participants"

    id = Column(Integer, primary_key=True)
    round_id = Column(Integer, ForeignKey("scoring_rounds.id", ondelete="CASCADE"), nullable=False)
    role = Column(String(20), nullable=False)  # JUDGE|OBSERVER
    entered_name = Column(String(50), nullable=False)  # 본인이 입력한 원문 (항상 보존)
    # 참관위원 소그룹 (라운드의 observer_groups 중 하나). 분류용 — 집계에는 영향 없음.
    group_label = Column(String(30), nullable=True)

    # 명단 매칭 결과 — 자동 매칭 후 운영진이 수동 보정 가능
    matched_roster_id = Column(Integer, ForeignKey("scoring_roster.id", ondelete="SET NULL"), nullable=True)
    matched_member_id = Column(Integer, ForeignKey("members.id", ondelete="SET NULL"), nullable=True)

    token = Column(String(64), nullable=False, unique=True)  # 브라우저 저장용 (같은 기기 재접속 복원)
    is_proxy = Column(Boolean, default=False, server_default="false", nullable=False)
    proxy_by = Column(String(50), nullable=True)  # 대리 입력한 운영진 username

    # 자동저장 초안 — {scores, ranks, comments}(SubmissionIn 모양). 정식 제출(POST /submit)
    # 전까지는 이 컬럼에만 쌓이고 scoring_scores/ranks/comments·submitted_at엔 반영 안 된다.
    # 즉 제출현황·집계엔 안 잡힌다. 정식 제출 시 커밋되며 이 필드는 비운다.
    draft = Column(JSONB, nullable=True)

    submitted_at = Column(TIMESTAMP(timezone=True), nullable=True)
    ip = Column(String(45), nullable=True)
    created_at = Column(TIMESTAMP(timezone=True), server_default=func.now())
    updated_at = Column(TIMESTAMP(timezone=True), server_default=func.now(), onupdate=func.now())

    __table_args__ = (
        CheckConstraint("role IN ('JUDGE','OBSERVER')", name="ck_scoring_participant_role"),
        Index("ix_scoring_participants_round", "round_id"),
    )

    round = relationship("ScoringRound", back_populates="participants")
    matched_roster = relationship("ScoringRosterEntry")
    matched_member = relationship("Member")
    scores = relationship("ScoringScore", back_populates="participant", cascade="all, delete-orphan")
    ranks = relationship("ScoringRank", back_populates="participant", cascade="all, delete-orphan")
    comments = relationship("ScoringComment", back_populates="participant", cascade="all, delete-orphan")


class ScoringScore(Base):
    """점수 — 제출자 × 대상팀 × (세부항목 또는 영역통째).

    한 행은 셋 중 하나:
    - criterion_id 有 / area_id 無  → 미분류(평면) 기준 점수
    - criterion_id 有 / area_id 有  → 영역 세부항목 점수
    - criterion_id 無 / area_id 有  → 영역 통째 점수(세부항목별로 안 매기는 심사위원)
    """
    __tablename__ = "scoring_scores"

    id = Column(Integer, primary_key=True)
    participant_id = Column(Integer, ForeignKey("scoring_participants.id", ondelete="CASCADE"), nullable=False)
    target_id = Column(Integer, ForeignKey("scoring_targets.id", ondelete="CASCADE"), nullable=False)
    area_id = Column(Integer, ForeignKey("scoring_areas.id", ondelete="CASCADE"), nullable=True)
    criterion_id = Column(Integer, ForeignKey("scoring_criteria.id", ondelete="CASCADE"), nullable=True)
    score = Column(Numeric(6, 2), nullable=False)

    __table_args__ = (
        CheckConstraint("criterion_id IS NOT NULL OR area_id IS NOT NULL",
                        name="ck_scoring_score_target"),
        # 세부항목/미분류 점수: 제출자·팀·세부항목당 1개
        Index("uq_scoring_score_criterion", "participant_id", "target_id", "criterion_id",
              unique=True, postgresql_where=text("criterion_id IS NOT NULL")),
        # 영역 통째 점수: 제출자·팀·영역당 1개
        Index("uq_scoring_score_area", "participant_id", "target_id", "area_id",
              unique=True, postgresql_where=text("criterion_id IS NULL")),
    )

    participant = relationship("ScoringParticipant", back_populates="scores")


class ScoringRank(Base):
    """참관위원 등수 선택 (observer_mode='RANK') — 팀당 등수 1개.
    등수 중복 검사는 앱에서 한다 — rank_per_part면 같은 등수가 부마다 하나씩 있을 수 있어서."""
    __tablename__ = "scoring_ranks"

    id = Column(Integer, primary_key=True)
    participant_id = Column(Integer, ForeignKey("scoring_participants.id", ondelete="CASCADE"), nullable=False)
    target_id = Column(Integer, ForeignKey("scoring_targets.id", ondelete="CASCADE"), nullable=False)
    rank = Column(Integer, nullable=False)

    __table_args__ = (
        UniqueConstraint("participant_id", "target_id", name="uq_scoring_rank_target"),
        CheckConstraint("rank >= 1", name="ck_scoring_rank_positive"),
    )

    participant = relationship("ScoringParticipant", back_populates="ranks")


class ScoringComment(Base):
    """서술형 피드백 — criterion_id NULL이면 팀 총평, 값이 있으면 해당 기준에 대한 코멘트."""
    __tablename__ = "scoring_comments"

    id = Column(Integer, primary_key=True)
    participant_id = Column(Integer, ForeignKey("scoring_participants.id", ondelete="CASCADE"), nullable=False)
    target_id = Column(Integer, ForeignKey("scoring_targets.id", ondelete="CASCADE"), nullable=False)
    criterion_id = Column(Integer, ForeignKey("scoring_criteria.id", ondelete="CASCADE"), nullable=True)
    body = Column(Text, nullable=False)

    __table_args__ = (
        # criterion_id는 NULL(총평)일 수 있어 UniqueConstraint가 안 먹는다 → 부분 유니크 인덱스 2개
        Index("uq_scoring_comment_criterion", "participant_id", "target_id", "criterion_id",
              unique=True, postgresql_where=text("criterion_id IS NOT NULL")),
        Index("uq_scoring_comment_overall", "participant_id", "target_id",
              unique=True, postgresql_where=text("criterion_id IS NULL")),
    )

    participant = relationship("ScoringParticipant", back_populates="comments")


class ScoringDeductionRule(Base):
    """감점 규정 정의 — 운영자가 라운드마다 만든다. 팀별 적용은 ScoringDeduction.

    kind별 config(JSONB):
    - TIME (발표자료 지각): {deadline, mode:"INTERVAL"|"STEPS", interval_minutes, interval_points,
             max_points?, steps:[{after_minutes, points, disqualify?}], disqualify_after_minutes?}
      → 팀 input {submitted_at} 로 마감 대비 지연분을 자동 판정
    - DURATION (발표시간 초과·미달): {target_seconds, tolerance_seconds, unit_seconds, unit_points, max_points?}
      → 팀 input {actual_seconds}. 기준 시간과의 차이가 허용오차를 넘으면 단위마다 감점
    - FLAG (형식 미준수 등): {points}  → 팀 input {checked}
    """
    __tablename__ = "scoring_deduction_rules"

    id = Column(Integer, primary_key=True)
    round_id = Column(Integer, ForeignKey("scoring_rounds.id", ondelete="CASCADE"), nullable=False)
    label = Column(String(100), nullable=False)
    description = Column(Text, nullable=True)
    kind = Column(String(20), nullable=False)  # TIME|DURATION|FLAG
    config = Column(JSONB, nullable=False, server_default=text("'{}'"))
    order_num = Column(Integer, nullable=False, server_default="0")

    __table_args__ = (
        CheckConstraint("kind IN ('TIME','DURATION','FLAG')", name="ck_scoring_deduction_rule_kind"),
        Index("ix_scoring_deduction_rules_round", "round_id"),
    )

    round = relationship("ScoringRound", back_populates="deduction_rules")


class ScoringDeduction(Base):
    """팀별 감점 적용값 — 운영자 입력. points·disqualified 는 규정 config로 서버가 계산해 캐시."""
    __tablename__ = "scoring_deductions"

    id = Column(Integer, primary_key=True)
    round_id = Column(Integer, ForeignKey("scoring_rounds.id", ondelete="CASCADE"), nullable=False)
    target_id = Column(Integer, ForeignKey("scoring_targets.id", ondelete="CASCADE"), nullable=False)
    rule_id = Column(Integer, ForeignKey("scoring_deduction_rules.id", ondelete="CASCADE"), nullable=False)
    input = Column(JSONB, nullable=False, server_default=text("'{}'"))
    points = Column(Numeric(6, 2), nullable=False, server_default="0")  # 감점(양수 = 그만큼 차감)
    disqualified = Column(Boolean, default=False, server_default="false", nullable=False)
    note = Column(String(200), nullable=True)
    updated_at = Column(TIMESTAMP(timezone=True), server_default=func.now(), onupdate=func.now())

    __table_args__ = (
        UniqueConstraint("target_id", "rule_id", name="uq_scoring_deduction"),
        Index("ix_scoring_deductions_round", "round_id"),
    )

    round = relationship("ScoringRound", back_populates="deductions")
    rule = relationship("ScoringDeductionRule")


class DevFeedback(Base):
    """개발자 소통창구 — 운영진이 개발자에게 보내는 버그/건의사항. Telegram 알림 병행."""
    __tablename__ = "dev_feedback"

    id = Column(Integer, primary_key=True)
    cohort_id = Column(Integer, ForeignKey("cohorts.id", ondelete="RESTRICT"), nullable=True, index=True)
    reporter_username = Column(String(50), nullable=False)
    reporter_display_name = Column(String(50), nullable=False)
    message = Column(Text, nullable=False)
    created_at = Column(TIMESTAMP(timezone=True), server_default=func.now())


class DevFeedbackReply(Base):
    """개발자 소통창구 스레드 메시지 — 개발자·요청자·같은 기수 운영진이 이어서 쓴다."""
    __tablename__ = "dev_feedback_replies"

    id = Column(Integer, primary_key=True)
    feedback_id = Column(Integer, ForeignKey("dev_feedback.id", ondelete="CASCADE"), nullable=False, index=True)
    author_username = Column(String(50), nullable=False)
    # 작성자가 개발자 한 명이 아니게 되면서 표시용 이름이 필요해졌다
    author_display_name = Column(String(50), nullable=True)
    reply = Column(Text, nullable=False)
    created_at = Column(TIMESTAMP(timezone=True), server_default=func.now())


class DevFeedbackImage(Base):
    """개발자 소통창구 첨부 이미지(스크린샷). reply_id가 없으면 요청 본문, 있으면 그 답글에 붙는다.
    파일은 공개 경로가 아닌 /app/files/uploads/devfb 에 둔다 — 같은 기수 운영진·개발자만 열람."""
    __tablename__ = "dev_feedback_images"

    id = Column(Integer, primary_key=True)
    feedback_id = Column(Integer, ForeignKey("dev_feedback.id", ondelete="CASCADE"), nullable=False, index=True)
    reply_id = Column(Integer, ForeignKey("dev_feedback_replies.id", ondelete="CASCADE"), nullable=True)
    uploader_username = Column(String(50), nullable=False)
    stored_name = Column(String(64), nullable=False)
    content_type = Column(String(100), nullable=False)
    size = Column(Integer, nullable=False)
    created_at = Column(TIMESTAMP(timezone=True), server_default=func.now(), nullable=False)


class PatchNote(Base):
    """업데이트 패치노트. 접속했을 때 '내가 마지막으로 확인한 시점' 이후에 올라온 게
    있으면 모달로 띄운다. 운영진 사이트와 기수 포털은 보는 내용이 달라 audience 로 나눈다.
    기수 구분 없이 전역 — 개발자(adminyhk)만 쓴다."""
    __tablename__ = "patch_notes"

    id = Column(Integer, primary_key=True)
    audience = Column(String(10), nullable=False, server_default="all")  # staff / member / all
    title = Column(String(200), nullable=False)
    body = Column(Text, nullable=False)
    published_at = Column(TIMESTAMP(timezone=True), server_default=func.now(), index=True)
    created_by = Column(String(50), nullable=True)

    __table_args__ = (
        CheckConstraint("audience IN ('staff','member','all')", name="ck_patch_notes_audience"),
    )


class AccessLog(Base):
    """접속 기록 — 누가 언제 어느 화면을 봤는지. 변경(audit_logs)과 별개로 '조회'를 남긴다.

    로그인은 한 번만 찍히고 기수원 토큰은 사실상 만료가 없어서, audit_logs 의 LOGIN 만으로는
    '언제 들어왔나'를 알 수 없다. 이 표가 그걸 채운다.

    폭주 방지: 같은 사람이 같은 경로를 짧은 시간 안에 반복 호출하면(화면 자동 갱신 등)
    한 줄로 묶고 hits 만 올린다. 그래서 15초마다 폴링하는 화면도 분당 한 줄이 된다.
    """
    __tablename__ = "access_logs"

    id = Column(Integer, primary_key=True)
    created_at = Column(TIMESTAMP(timezone=True), server_default=func.now(), index=True)
    # staff / member / anon
    actor_kind = Column(String(10), nullable=False, server_default="anon")
    actor_username = Column(String(50), nullable=True, index=True)
    actor_label = Column(String(120), nullable=True)   # "홍길동(manager)" 처럼 읽을 수 있게
    cohort_id = Column(Integer, nullable=True, index=True)
    method = Column(String(8), nullable=False)
    path = Column(String(200), nullable=False)
    status_code = Column(Integer, nullable=True)
    duration_ms = Column(Integer, nullable=True)
    ip = Column(String(45), nullable=True)             # IPv6 까지
    user_agent = Column(String(300), nullable=True)
    # 4xx/5xx 사유 — 응답의 detail 이나 예외 메시지. 도커 로그는 배포 때마다 사라지므로 여기 남긴다.
    detail = Column(String(300), nullable=True)
    # 묶인 횟수. 폴링을 접으면 여기가 올라간다.
    hits = Column(Integer, nullable=False, server_default="1")
    last_seen_at = Column(TIMESTAMP(timezone=True), server_default=func.now())

    __table_args__ = (
        Index("ix_access_logs_actor_time", "actor_username", "created_at"),
    )


class InfraSnapshot(Base):
    """서버 상태 1분 스냅샷 — 그래프용.

    화면을 켜둔 동안만 모으면 "어제부터 메모리가 새고 있다" 같은 건 영영 못 본다.
    전용 시계열 DB(Prometheus 등)를 들이는 대신 한 줄씩 쌓는다. 분당 1줄이면
    하루 1,440줄, 90일에 13만 줄 — Postgres 한테는 아무것도 아니다.
    """
    __tablename__ = "infra_snapshots"

    id = Column(Integer, primary_key=True)
    created_at = Column(TIMESTAMP(timezone=True), server_default=func.now(), index=True)
    cpu_load_1m = Column(Numeric(6, 2), nullable=True)
    memory_used_percent = Column(Numeric(5, 1), nullable=True)
    disk_used_percent = Column(Numeric(5, 1), nullable=True)
    db_size_mb = Column(Numeric(12, 1), nullable=True)
    db_connections = Column(Integer, nullable=True)
    db_latency_ms = Column(Numeric(8, 1), nullable=True)
    redis_used_mb = Column(Numeric(10, 1), nullable=True)
    queue_depth = Column(Integer, nullable=True)
    worker_alive = Column(Boolean, nullable=True)
    # 이 1분 동안 우리 API 가 얼마나 요청을 받고 얼마나 실패했나 (access_logs 집계)
    requests = Column(Integer, nullable=True)
    errors = Column(Integer, nullable=True)
    p95_ms = Column(Integer, nullable=True)


class AuditLog(Base):
    """전체 모델 변경 이력 — SQLAlchemy after_flush 훅(app/audit_hook.py)이 자동 기록.
    누가(actor) 언제 어느 테이블의 어느 행을 insert/update/delete 했는지 + 변경 전후 값.
    이 테이블 자체는 훅 대상에서 제외(자기 자신을 감사하지 않음)."""
    __tablename__ = "audit_logs"

    id = Column(Integer, primary_key=True)
    created_at = Column(TIMESTAMP(timezone=True), server_default=func.now(), index=True)
    actor_label = Column(String(120), nullable=False)   # 예: "admin(admin)", "manager33(manager)", "system"
    actor_username = Column(String(50), nullable=True, index=True)
    actor_role = Column(String(20), nullable=True)
    cohort_id = Column(Integer, nullable=True, index=True)
    operation = Column(String(20), nullable=False)       # INSERT / UPDATE / DELETE / LOGIN / LOGIN_FAILED / LOGOUT
    table_name = Column(String(100), nullable=False, index=True)
    row_id = Column(String(50), nullable=True)           # 문자열로 저장(복합키/비정수 PK 대비)
    owner_member_id = Column(Integer, nullable=True, index=True)  # 이 행이 "누구(멤버)"에 대한 것인지 — attendance/ledger처럼 이름 필드가 없는 테이블용. 조회 시점에 이름으로 풀어서 보여준다.
    entity_label = Column(String(200), nullable=True)     # 사람이 읽을 이름 — 예: "홍길동(멤버)", "5주차 정기세션(세션)"
    changes = Column(JSONB, nullable=True)                # UPDATE: {"col": [old, new], ...} / INSERT,DELETE: 전체 행 스냅샷
    request_path = Column(String(200), nullable=True)

    __table_args__ = (
        Index("ix_audit_logs_table_row", "table_name", "row_id"),
    )


class ExcuseAttachment(Base):
    """포털 사유서 증빙자료. 파일은 공개 경로가 아닌 /app/files/uploads/excuse 에 둔다."""
    __tablename__ = "excuse_attachments"

    id = Column(Integer, primary_key=True)
    submission_id = Column(Integer, ForeignKey("excuse_submissions.id", ondelete="CASCADE"), nullable=False, index=True)
    stored_name = Column(String(64), nullable=False)
    original_name = Column(String(255), nullable=False)
    content_type = Column(String(100), nullable=False)
    size = Column(Integer, nullable=False)
    created_at = Column(TIMESTAMP(timezone=True), server_default=func.now(), nullable=False)


# ── 오프·오피 투표 ───────────────────────────────────────────────────────────────
# 세션마다 분반별로 기수원이 오프(오늘의 프레젠터)·오피(오늘의 PPT)를 뽑는다. 결과는 운영진만 본다.

VOTE_CATEGORIES = ("OFF", "OPI")


class SessionVote(Base):
    """분반별 투표 한 라운드. round 1 = 본투표, 2 이상 = 동률자 재투표(parent_id = 원 투표)."""
    __tablename__ = "session_votes"

    id = Column(Integer, primary_key=True)
    session_id = Column(Integer, ForeignKey("sessions.id", ondelete="CASCADE"), nullable=False, index=True)
    group_num = Column(Integer, nullable=True)  # NULL = 분반 없이 전체 (팀 세션은 항상 NULL)
    kind = Column(String(6), nullable=False, server_default="MEMBER")  # MEMBER=사람 후보, TEAM=팀 후보(팀 세션)
    round = Column(Integer, nullable=False, server_default="1")
    parent_id = Column(Integer, ForeignKey("session_votes.id", ondelete="CASCADE"), nullable=True, index=True)
    # 부문별 후보 {"OFF":[id...], "OPI":[...]} — kind 에 따라 member_id 또는 team_id. 재투표는 동률 난 부문만 키가 있다
    candidates = Column(JSONB, nullable=False)
    is_open = Column(Boolean, nullable=False, server_default="true")
    # 닫을 때 기록 {"OFF":{"winners":[ids],"tie":bool,"resolved":"auto"|"all"|"runoff"|null}, ...}
    result = Column(JSONB, nullable=True)
    # 닫는 순간의 투표권자 — 닫은 뒤 출결이 바뀌어도 결과 화면의 득표가 결과와 어긋나지 않게
    closed_voters = Column(ARRAY(Integer), nullable=True)
    # 부문별 상점 {"OFF":{"reason":"오프/오피 선정","score":1}, ...} — NULL 이면 기본값(팀 세션은 운영진이 고른다)
    merit = Column(JSONB, nullable=True)
    opened_at = Column(TIMESTAMP(timezone=True), server_default=func.now())
    closed_at = Column(TIMESTAMP(timezone=True), nullable=True)
    created_at = Column(TIMESTAMP(timezone=True), server_default=func.now())

    __table_args__ = (
        # 분반당 본투표는 하나 — 두 운영진이 동시에 열어도 하나만 생긴다(분반 없음 = -1 로 취급)
        Index("uq_session_vote_round1", "session_id", text("coalesce(group_num, -1)"),
              unique=True, postgresql_where=text("round = 1")),
    )

    ballots = relationship("SessionVoteBallot", back_populates="vote", cascade="all, delete-orphan", passive_deletes=True)


class SessionVoteBallot(Base):
    """한 사람의 부문별 한 표 — 마감 전까지 덮어쓴다."""
    __tablename__ = "session_vote_ballots"

    id = Column(Integer, primary_key=True)
    vote_id = Column(Integer, ForeignKey("session_votes.id", ondelete="CASCADE"), nullable=False, index=True)
    voter_member_id = Column(Integer, ForeignKey("members.id", ondelete="CASCADE"), nullable=False)
    category = Column(String(3), nullable=False)
    candidate_id = Column(Integer, nullable=False)  # 투표 kind 에 따라 member_id 또는 team_id (후보 명단 밖이면 집계에서 빠진다)
    updated_at = Column(TIMESTAMP(timezone=True), server_default=func.now(), onupdate=func.now())

    __table_args__ = (
        UniqueConstraint("vote_id", "voter_member_id", "category", name="uq_session_vote_ballot"),
        CheckConstraint("category IN ('OFF','OPI')", name="ck_session_vote_ballot_category"),
    )

    vote = relationship("SessionVote", back_populates="ballots")
