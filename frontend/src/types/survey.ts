// 설문 타입 — backend/app/services/survey_schema.py · survey_answers.py · survey_results.py 와 1:1.

export type QuestionType =
    | "single" | "multi" | "dropdown" | "people" | "rank" | "short" | "long" | "scale"
    | "stars" | "date" | "time" | "grid" | "file" | "info" | "name";

export interface SurveyOption {
    id: string;            // o_xxxxxxxx
    label: string;
    goto?: string | null;  // 페이지 id 또는 "submit" (single/dropdown 만)
    deleted?: boolean;
}

export type PeopleSourceKind = "COHORT" | "ATTENDEES" | "SAME_TEAM" | "STAFF" | "PICK";
export type CountMode = "EXACT" | "MAX" | "MIN";

/** 사람 고르기 질문 설정 = 순위 매기기의 people_source 와 같은 모양 */
export interface PeopleConfig {
    source: PeopleSourceKind;
    session_id?: number | null;
    /** 같은 팀원 — 세션 대신 팀빌딩 보드의 조 배정으로 (세션이 아직 없을 때) */
    board_id?: number | null;
    pick_ids?: number[];
    exclude_ids?: number[];
    exclude_self?: boolean;
    count_mode?: CountMode;
    count?: number;
}

export interface TextValidate {
    kind?: "phone" | "email" | "number" | null;
    min?: number | null;
    max?: number | null;
    pattern?: string | null;
}

export interface GridItem { id: string; label: string }

export interface RewardDefault { score?: number; reason?: string; count?: number }

/** 질문 종류별 설정 — 해당 종류에 없는 칸은 비어 있다. */
export interface QuestionConfig extends Partial<PeopleConfig> {
    options?: SurveyOption[];
    /** 응답자 화면 전용 — 지운 선택지 id → 이름 ("내 답" 요약에만) */
    gone?: Record<string, string>;
    allow_other?: boolean;
    shuffle?: boolean;
    // multi
    min?: number | null;
    max?: number | null;
    exact?: number | null;
    // rank
    people_source?: PeopleConfig | null;
    top_n?: number | null;
    reward?: RewardDefault | null;
    // short / long / name
    validate?: TextValidate | null;
    // scale / stars
    min_label?: string;
    max_label?: string;
    // date
    with_year?: boolean;
    // grid
    rows?: GridItem[];
    cols?: GridItem[];
    row_required?: boolean;
    multi_per_row?: boolean;
    // file
    accept?: "ANY" | "IMAGE" | "PDF";
    max_files?: number | null;
    max_mb?: number | null;
}

export interface SurveyQuestion {
    id: string;            // q_xxxxxxxx
    type: QuestionType;
    title: string;
    description?: string;
    image?: string | null;
    required?: boolean;
    hidden?: boolean;
    config: QuestionConfig;
}

export type PageNext = { type: "next" } | { type: "submit" } | { type: "page"; page_id: string };

export interface SurveyPage {
    id: string;            // p_xxxxxxxx
    title?: string;
    description?: string;
    next?: PageNext;
    questions: SurveyQuestion[];
}

export interface SurveySchema { pages: SurveyPage[] }

// ── 답 형식 (clean_answers 가 돌려주는 값) ─────────────────────────────────

export type AnswerValue =
    | { text: string }                                // short long name
    | { option: string } | { other: string }          // single dropdown
    | { options: string[]; other?: string }           // multi
    | { ids: number[] }                               // people
    | { order: (string | number)[] }                  // rank (보기 id 또는 사람 id)
    | { value: number }                               // scale stars
    | { date: string }                                // YYYY-MM-DD
    | { time: string }                                // HH:MM
    | { rows: Record<string, string[]> }              // grid
    | { file_ids: string[] };                         // file

export type Answers = Record<string, AnswerValue>;

export interface Candidate { id: number; name: string }

// ── 설정·상태 ────────────────────────────────────────────────────────────

export type Audience = "MEMBERS_STAFF" | "MEMBERS" | "ANYONE" | "SELECTED";
export type Anonymity = "NAMED" | "ANON" | "ANON_STRICT";
export type SurveyStatus = "DRAFT" | "SCHEDULED" | "OPEN" | "PAUSED" | "CLOSED";

export interface SurveySettings {
    audience: Audience;
    audience_member_ids: number[];
    audience_user_ids: number[];
    anonymity: Anonymity;
    opens_at: string | null;
    closes_at: string | null;
    max_responses: number | null;
    remind_hours: number | null;
    allow_edit: boolean;
    one_per_person: boolean;
    shuffle_questions: boolean;
    show_progress: boolean;
    confirm_message: string;
    team_session_id: number | null;
}

/** GET /surveys/manage/{id} */
export interface Survey extends SurveySettings {
    id: number;
    cohort_id: number;
    title: string;
    description: string;
    status: SurveyStatus;
    schema: SurveySchema;
    schema_version: number;
    preset_key: string | null;
    public_token: string | null;
    push_on_open: boolean;
    snapshot?: unknown;
    deleted_at?: string | null;
    guest_uploads_blocked?: boolean;
    /** 저장 응답에만 — "다시 골라주세요" 알림을 보낸 기기 수 */
    notified?: number;
    response_count?: number;
    /** 시작 때 고정한 팀 구성이 지금 세션 팀과 다름 (팀 설문만) */
    teams_changed?: boolean;
    editors?: string[];
}

/** GET /surveys/manage 목록 한 줄 */
export interface SurveyListItem {
    id: number;
    title: string;
    status: SurveyStatus;
    opens_at: string | null;
    closes_at: string | null;
    created_at: string;
    deleted_at: string | null;
    anonymity: Anonymity;
    /** 같은 팀원 질문이 있는 팀별 설문 */
    team_based: boolean;
    response_count: number;
    target_count: number | null;
}

/** PUT /surveys/manage/{id} 본문 (백엔드 alias: schema) */
export interface SurveySaveBody {
    base_version: number;
    title: string;
    description: string;
    schema: SurveySchema;
    settings: SurveySettings;
    acks: { kind: string; ref: string }[];
    /** 저장 뒤 "다시 골라주세요" 알림 — 선택지 ref ("qid/oid") */
    notify_reselect?: string[];
}

export interface NeedsAck { kind: string; ref: string; detail: string; affected: number }
export interface Blocked { kind: string; ref: string; detail: string }

// ── 응답자 쪽 ────────────────────────────────────────────────────────────

export interface MySurveyItem {
    id: number;
    title: string;
    status: SurveyStatus;
    closes_at: string | null;
    answered: boolean;
    anonymity: Anonymity;
    audience: Audience;
    allow_edit: boolean;
    question_count: number;
    /** 팀별 설문이면 내 팀 이름 */
    team?: string | null;
}
export interface MySurveyList {
    pending: MySurveyItem[];
    answered: MySurveyItem[];
    missed: MySurveyItem[];
    pending_count: number;
    nearest_close: string | null;
}

export interface MyResponse {
    answers: Answers;
    submitted_at: string | null;
    updated_at: string | null;
    edit_count: number;
    guest_name?: string | null;
}

/** GET /surveys/me/{id} · GET /public/surveys/{token} */
export interface RespondentSurvey {
    id: number;
    title: string;
    description: string;
    status: SurveyStatus;
    closes_at: string | null;
    anonymity: Anonymity;
    allow_edit: boolean;
    show_progress: boolean;
    confirm_message: string;
    can_submit: boolean;
    schema: SurveySchema;
    candidates: Record<string, Candidate[]>;
    /** 팀별 설문이면 내 팀 이름 */
    team?: string | null;
    submitted: boolean | null;
    my_response: MyResponse | null;
    schema_version?: number;
    name_required?: boolean;   // 공개 링크 전용
    /** 공개 링크 전용 — 한 사람 한 번 끔: 낼 때마다 새 응답, 고치기 없음 */
    multi?: boolean;
}

/** 제출 본문 — schema_version·seen 은 응답자가 본 설문 (응답 중 바뀌면 서버가 409 schema_changed) */
export interface SubmitBody { answers: Answers; schema_version?: number; seen?: string[] }
/** 409 — 응답자가 못 본 새 질문(added) · 버려질 답(removed) 의 질문 ID */
export interface SchemaChanged { added: string[]; removed: string[] }
/** 공개 링크인데 로그인이 필요한 설문 */
export interface PublicLoginRequired { login_required: true; id: number; title: string }

/** 공지에 붙은 설문 요약 (공지 상세·운영진 공지 목록) */
export interface AttachedSurvey {
    id: number;
    title: string;
    status: SurveyStatus;
    closes_at: string | null;
    deleted: boolean;
    question_count: number;
    single_question: SurveyQuestion | null;
    /** 지금 응답을 받는 중(또는 마감)이고 내가 대상인지 */
    is_target: boolean;
}

/** 제출 422 본문 */
export interface SubmitErrors { missing: string[]; invalid: Record<string, string> }

// ── 결과 (survey_results.aggregate) ──────────────────────────────────────

export interface RankRow {
    key: string | number;
    score: number;
    first: number;
    avg: number;
    tie: boolean;
    label?: string;
}

export interface QuestionResult {
    id: string;
    type: QuestionType;
    title: string;
    hidden: boolean;
    n: number;
    /** 그 질문이 있는 페이지를 지난 응답 수 — 건너뜀 = seen - n */
    seen?: number;
    // single dropdown multi
    options?: { id: string; label: string; count: number; deleted: boolean }[];
    counts?: Record<string, number>;   // 선택지 id / 사람 id / 날짜·시간 → 수
    deleted?: string[];
    other?: string[];
    // people · rank (SAME_TEAM): 팀 id → 사람 id → 표 수 / 순위표
    by_team?: Record<string, Record<string, number> | RankRow[]>;
    // rank
    ranking?: RankRow[];
    top_n?: number;
    // scale stars
    avg?: number | null;
    dist?: Record<string, number>;
    // short long name
    answers?: string[];
    // grid: 행 id → 열 id → 수
    grid?: Record<string, Record<string, number>>;
    // file
    count?: number;
}

export interface SurveyResults {
    status: SurveyStatus;
    anonymity: Anonymity;
    closes_at: string | null;
    response_count: number;
    target_count: number;
    questions: Record<string, QuestionResult>;
    names: { members: Record<string, string>; users: Record<string, string> };
    teams: { id: number; name: string; member_count: number; response_count: number }[];
    nonrespondents: { kind: "MEMBER" | "USER"; id: number; name: string }[];
}

/** GET /surveys/manage/{id}/responses 한 줄 — 익명이면 이름·종류·시각·수정 여부가 아예 없다 */
/** 응답 목록의 파일 이름표 — 익명이면 원래 이름 대신 "파일-N.확장자" */
export type SurveyFileNames = Record<string, { name: string; size: number }>;

export interface SurveyResponseItem {
    id: string;
    label: string;              // "응답 N"
    answers: Answers;
    submitted_date: string;     // YYYY-MM-DD
    kind?: "MEMBER" | "USER" | "GUEST";
    member_id?: number | null;
    user_id?: number | null;
    name?: string;
    submitted_at?: string | null;
    edited?: boolean;
}

/** GET /surveys/manage/{id}/rewards/preview */
export interface RewardRow { member_id: number; votes: number; checked: boolean; tie: boolean; name: string; team_id?: number }
export interface RewardPreviewItem {
    question_id: string;
    title: string;
    hidden: boolean;
    default_score: number;
    default_reason: string;
    kind: "team" | "top";
    rows: RewardRow[];
    given: { reward_id: number; member_ids: number[]; score: number; reason: string; given_at: string } | null;
}
export interface RewardPreview { can_give: boolean; items: RewardPreviewItem[] }

// ── ID ───────────────────────────────────────────────────────────────────

const B62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

/** `prefix_` + 8자 base62 (백엔드 ID 규칙 ^[pqo]_[A-Za-z0-9]{2,24}$) */
export function newId(prefix: "p" | "q" | "o"): string {
    let s = "";
    while (s.length < 8) {
        for (const b of crypto.getRandomValues(new Uint8Array(16))) {
            if (b < 248 && s.length < 8) s += B62[b % 62]; // 248 = 62*4 — 치우침 없이
        }
    }
    return `${prefix}_${s}`;
}
