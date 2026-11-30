/* eslint-disable react-refresh/only-export-components -- 응답 흐름과 분기·마감 헬퍼를 한 파일에 둔다 (HMR 경고일 뿐) */
import { useEffect, useMemo, useRef, useState } from "react";
import { isAxiosError } from "axios";
import { Check, CircleCheck, Clock, Lock, X } from "lucide-react";
import { toast } from "sonner";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { registry } from "@/components/survey/questions/registry";
import { ErrorText, type AnswerProps } from "@/components/survey/questions/common";
import { apiErrorMessage, schemaChanged, submitErrors } from "@/hooks/useSurveys";
import type { AnswerValue, Answers, Candidate, RespondentSurvey, SubmitBody, SurveyQuestion, SurveySchema } from "@/types/survey";

// ── 분기 — backend services/survey_schema.py walk_path 와 같은 규칙 ─────────────

/**
 * 이 페이지 다음에 갈 페이지 id, 끝이면 "submit".
 * 숨기지 않은 하나 고르기·목록에서 고르기의 지우지 않은 선택지 goto 중 고른 것 (마지막 질문이 우선),
 * 없으면 페이지 next. 없는 페이지를 가리키면 끝.
 */
export function nextPage(schema: SurveySchema, answers: Answers, pageId: string): string {
    const pages = schema.pages ?? [];
    const i = pages.findIndex((p) => p.id === pageId);
    if (i < 0) return "submit";
    let target: string | null = null;
    for (const q of pages[i].questions ?? []) {
        if (q.hidden || (q.type !== "single" && q.type !== "dropdown")) continue;
        const picked = (answers[q.id] as { option?: string } | undefined)?.option;
        for (const o of q.config.options ?? []) {
            if (o.goto && !o.deleted && o.id === picked && typeof o.goto === "string") target = o.goto;
        }
    }
    if (target === null) {
        const nx = pages[i].next ?? { type: "next" };
        target = nx.type === "page" ? nx.page_id : nx.type === "submit" ? "submit" : (pages[i + 1]?.id ?? "submit");
    }
    return target !== "submit" && pages.some((p) => p.id === target) ? target : "submit";
}

/** 첫 페이지부터 답대로 지나가는 페이지 id 목록 (순환 방지: 페이지 수 + 1 에서 멈춤) */
export function walkPath(schema: SurveySchema, answers: Answers): string[] {
    const pages = schema.pages ?? [];
    const path: string[] = [];
    let cur: string | null = pages[0]?.id ?? null;
    while (cur !== null && path.length <= pages.length) {
        path.push(cur);
        const n = nextPage(schema, answers, cur);
        cur = n === "submit" ? null : n;
    }
    return path;
}

// ── 마감 표시 ────────────────────────────────────────────────────────────

const pad = (n: number) => String(n).padStart(2, "0");
// 서버는 "2026-11-30 14:59:00+00:00" 처럼 공백으로 준다 — 사파리는 공백 형식을 못 읽어 T 로 바꾼다
const toDate = (iso: string) => new Date(iso.replace(" ", "T"));
const dayOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** "오늘 23:59" · "내일 18:00" · "12/5" */
export function closeLabel(iso: string | null | undefined): string {
    if (!iso) return "";
    const d = toDate(iso);
    const diff = Math.round((dayOf(d) - dayOf(new Date())) / 86400000);
    const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    if (diff === 0) return `오늘 ${hm}`;
    if (diff === 1) return `내일 ${hm}`;
    return `${d.getMonth() + 1}/${d.getDate()}`;
}

/** 마감이 24시간 안 */
export function closesSoon(iso: string | null | undefined): boolean {
    if (!iso) return false;
    const left = toDate(iso).getTime() - Date.now();
    return left > 0 && left < 86400000;
}

/** 마감 시각이 지났나 */
export const isPast = (iso: string | null | undefined) => !!iso && toDate(iso).getTime() <= Date.now();

/** 목록 칩: "오늘 마감" · "D-5" */
export function dDay(iso: string | null | undefined): string {
    if (!iso) return "";
    const diff = Math.round((dayOf(toDate(iso)) - dayOf(new Date())) / 86400000);
    return diff <= 0 ? "오늘 마감" : `D-${diff}`;
}

// ── 답 ──────────────────────────────────────────────────────────────────

/** 파이썬 str.strip() 과 같은 빈칸만 — JS trim() 은 BOM 을 더 지우고 x1c~x1f·x85 는 안 지운다 */
const PY_WS = "[\t-\r\x1c-\x20\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]";
const PY_STRIP = new RegExp(`^${PY_WS}+|${PY_WS}+$`, "g");
const pyStrip = (s: string) => s.replace(PY_STRIP, "");
/** 글자 수 = 파이썬 len (코드 포인트) — .length 는 UTF-16 이라 이모지를 2자로 센다 */
const pyLen = (s: string) => [...s].length;

function isEmpty(v?: AnswerValue): boolean {
    if (!v) return true;
    if ("options" in v) return !v.options.length && !pyStrip(v.other ?? "");
    if ("other" in v) return !pyStrip(v.other);
    if ("text" in v) return !pyStrip(v.text);
    if ("ids" in v) return !v.ids.length;
    if ("order" in v) return !v.order.length;
    if ("file_ids" in v) return !v.file_ids.length;
    if ("rows" in v) return !Object.values(v.rows).some((c) => c?.length); // 서버처럼 빈 행은 안 친다
    return false;
}

/** 내 답 한 줄 요약 (제출 후 화면) */
export function answerText(q: SurveyQuestion, v: AnswerValue | undefined, cands: Candidate[] = []): string {
    if (!v) return "";
    const opt = (id: string | number) => q.config.options?.find((o) => o.id === id)?.label
        ?? (q.config.gone?.[id] !== undefined ? `${q.config.gone[id]} (지운 선택지)` : "");
    const who = (id: number) => cands.find((c) => c.id === id)?.name ?? "";
    if ("text" in v) return v.text;
    if ("option" in v) return opt(v.option);
    if ("options" in v) return [...v.options.map(opt), v.other].filter(Boolean).join(", ");
    if ("other" in v) return v.other;
    if ("ids" in v) return v.ids.map(who).filter(Boolean).join(", ");
    if ("order" in v) return v.order.map((k, i) => `${i + 1}. ${typeof k === "number" ? who(k) : opt(k)}`).join("  ");
    if ("value" in v) return q.type === "stars" ? `별 ${v.value}개` : `${v.value}점`;
    if ("date" in v) return q.config.with_year === false ? v.date.slice(5).split("-").map(Number).join("/") : v.date;
    if ("time" in v) return v.time;
    if ("rows" in v) {
        const col = (id: string) => q.config.cols?.find((c) => c.id === id)?.label ?? "";
        return (q.config.rows ?? []).filter((r) => v.rows[r.id]?.length)
            .map((r) => `${r.label}: ${v.rows[r.id].map(col).join(", ")}`).join(" / ");
    }
    if ("file_ids" in v) return `파일 ${v.file_ids.length}개`;
    return "";
}

const REQUIRED = "필수 문항이에요";
const NEW_Q = "새로 생긴 질문이에요";
/** 고르기 종류 — 제출 후 요약에서 답이 하나면 "내 선택" 이라고 쓴다 (글·점수 답은 질문 제목) */
const PICKS = new Set(["single", "multi", "dropdown", "people", "rank"]);

/** 이 경로 페이지들의 질문 ID (안내 글 포함 여부 선택) */
const pathQids = (schema: SurveySchema, path: string[], withInfo: boolean) =>
    path.flatMap((pid) => schema.pages?.find((p) => p.id === pid)?.questions
        .filter((q) => withInfo || q.type !== "info").map((q) => q.id) ?? []);

/** 사람 수 규칙 — 서버 _check_count 와 같게: 방식·인원이 둘 다 있어야 검사 (없으면 제한 없음) */
function countRule(cfg: SurveyQuestion["config"]): { mode: "EXACT" | "MAX" | "MIN"; n: number } | null {
    return cfg.count_mode && typeof cfg.count === "number" ? { mode: cfg.count_mode, n: cfg.count } : null;
}

function pageErrors(qs: SurveyQuestion[], answers: Answers, cands: Record<string, Candidate[]> = {}): Record<string, string> {
    const out: Record<string, string> = {};
    for (const q of qs) {
        if (q.type === "info") continue;
        const v = answers[q.id];
        if (isEmpty(v)) {
            if (q.required) out[q.id] = REQUIRED;
            continue;
        }
        const err = answerError(q, v!, cands[q.id] ?? []);
        if (err) out[q.id] = err;
    }
    return out;
}

const PHONE = /^01\d-?\d{3,4}-?\d{4}$/;
// 빈칸 = 파이썬 \s 와 같은 집합 (JS \s 는 U+001C~001F·U+0085 를 빼고 BOM 을 넣어서 서버와 어긋난다)
const NOT_WS = `[^@${PY_WS.slice(1, -1)}]+`;
const EMAIL = new RegExp(`^${NOT_WS}@${NOT_WS}\\.${NOT_WS}$`);
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const DECIMAL = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/; // 파이썬 float() 이 받는 10진수 (inf·nan·0x 제외)
const range = (lo?: number | null, hi?: number | null) =>
    lo != null && hi != null ? `${lo}~${hi}` : lo != null ? `${lo} 이상` : `${hi} 이하`;

/** 서버 date.fromisoformat + YYYY-MM-DD 모양 — 키보드로 넣은 6자리 연도·없는 날을 막는다 */
function isIsoDate(s: string): boolean {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
    if (!m) return false;
    const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
    const dim = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1];
    return y >= 1 && dim !== undefined && d >= 1 && d <= dim;
}

/**
 * 비어 있지 않은 답의 형식 오류 — 서버 services/survey_answers.py _clean_one 과 같은 규칙·같은 문구.
 * 여기서 놓치면 마지막 페이지 제출 때 서버 422 로 앞 페이지로 되돌아간다.
 */
export function answerError(q: SurveyQuestion, v: AnswerValue, cands: Candidate[]): string | null {
    const c = q.config;
    if ("text" in v) {
        const t = pyStrip(v.text);
        const { kind, min: lo, max: hi, pattern } = c.validate ?? {};
        if (kind === "phone" && !PHONE.test(t)) return "전화번호 형식이 올바르지 않습니다.";
        if (kind === "email" && !EMAIL.test(t)) return "이메일 형식이 올바르지 않습니다.";
        if (kind === "number") {
            if (!DECIMAL.test(t) || !Number.isFinite(Number(t))) return "숫자를 입력해주세요.";
            const n = Number(t);
            if ((lo != null && n < lo) || (hi != null && n > hi)) return `${range(lo, hi)} 범위의 숫자를 입력해주세요.`;
        } else if ((lo != null && pyLen(t) < lo) || (hi != null && pyLen(t) > hi)) {
            return `${range(lo, hi)}자로 입력해주세요.`;
        }
        if (pattern) {
            try { if (!new RegExp(pattern).test(t)) return "입력 형식이 올바르지 않습니다."; } catch { /* 서버가 판단 */ }
        }
        return null;
    }
    if ("options" in v) {
        const n = v.options.length + (pyStrip(v.other ?? "") ? 1 : 0);
        if (c.exact != null && n !== c.exact) return `정확히 ${c.exact}개를 선택해주세요.`;
        if (c.min != null && n < c.min) return `최소 ${c.min}개를 선택해주세요.`;
        if (c.max != null && n > c.max) return `최대 ${c.max}개까지 선택할 수 있습니다.`;
        return null;
    }
    if ("ids" in v) {
        const r = countRule(c);
        if (r?.mode === "EXACT" && v.ids.length !== r.n) return `정확히 ${r.n}명을 선택해주세요.`;
        if (r?.mode === "MAX" && v.ids.length > r.n) return `최대 ${r.n}명까지 선택할 수 있습니다.`;
        if (r?.mode === "MIN" && v.ids.length < r.n) return `최소 ${r.n}명을 선택해주세요.`;
        return null;
    }
    if ("order" in v) {
        const opts = (c.options ?? []).filter((o) => !o.deleted).map((o) => o.id);
        const people = !!c.people_source;
        const pool: (string | number)[] = people ? cands.map((x) => x.id) : opts;
        if (v.order.some((k) => !pool.includes(k))) return "선택할 수 없는 항목입니다.";
        // 서버 rank_top_n: 풀 = 사람 명단이면 후보(숨은 기본 보기 무시), 아니면 보기. 몇 위까지는 풀 수를 넘지 않는다
        const topN = Math.min(c.top_n || pool.length, pool.length);
        if (v.order.length !== topN) return `${topN}개를 순위대로 골라주세요.`;
        return null;
    }
    if ("rows" in v) {
        const rows = (c.rows ?? []).map((r) => r.id);
        const got = Object.keys(v.rows).filter((r) => v.rows[r]?.length);
        if (!c.multi_per_row && got.some((r) => v.rows[r].length > 1)) return "행마다 하나만 선택할 수 있습니다.";
        if (c.row_required && rows.some((r) => !got.includes(r))) return "모든 행에 응답해주세요.";
        return null;
    }
    if ("date" in v) return isIsoDate(v.date) ? null : "날짜 형식이 올바르지 않습니다.";
    if ("time" in v) return TIME.test(v.time) ? null : "시간 형식이 올바르지 않습니다.";
    if ("file_ids" in v) {
        if (c.max_files && v.file_ids.length > c.max_files) return `파일은 최대 ${c.max_files}개까지 올릴 수 있습니다.`;
        return null;
    }
    return null;
}

// ── 같은 팀원 고르기 (베스트협력상) — 팀원 카드 ────────────────────────────────

function TeamPick({ q, value, onChange, candidates = [], error }: AnswerProps) {
    const ids = (value && "ids" in value ? value.ids : []) as number[];
    const r = countRule(q.config);
    const cap = r && r.mode !== "MIN" ? r.n : null;
    const one = cap === 1;
    const full = cap !== null && ids.length >= cap;
    const how = r ? { EXACT: `${r.n}명`, MAX: `최대 ${r.n}명`, MIN: `${r.n}명 이상` }[r.mode] : "원하는 만큼";
    const self = !!q.config.exclude_self; // 서버 기본값 false 와 같게
    const toggle = (id: number) => {
        const on = ids.includes(id);
        const next = on ? ids.filter((x) => x !== id) : one ? [id] : full ? ids : [...ids, id];
        onChange(next.length ? { ids: next } : undefined);
    };
    return (
        <div className="space-y-2.5">
            <p className="text-[13px] text-gray-500">
                {self ? "나를 뺀 팀원" : "팀원"} 중 {how}
                {!one && <span className="ml-1 font-semibold tabular-nums text-gray-800">· {ids.length}{cap !== null ? ` / ${cap}` : ""}</span>}
            </p>
            <div role={one ? "radiogroup" : "group"} aria-label="팀원" className="grid grid-cols-2 gap-2.5">
                {candidates.map((c) => {
                    const on = ids.includes(c.id);
                    return (
                        <button key={c.id} type="button" role={one ? "radio" : "checkbox"} aria-checked={on}
                            disabled={!on && !one && full} onClick={() => toggle(c.id)}
                            className={cn("flex h-28 flex-col items-center justify-center gap-2 rounded-2xl border-2 transition disabled:opacity-40",
                                on ? "border-violet-600 bg-violet-50" : "border-gray-200 bg-white")}>
                            <span className={cn("flex h-11 w-11 items-center justify-center rounded-full text-base font-bold",
                                on ? "bg-violet-600 text-white" : "bg-gray-100 text-gray-700")}>
                                {on ? <Check className="h-5 w-5" strokeWidth={3} /> : c.name.slice(0, 1)}
                            </span>
                            <span className={cn("text-sm", on && "font-bold text-violet-800")}>{c.name}</span>
                        </button>
                    );
                })}
            </div>
            {!candidates.length && <p className="py-3 text-center text-sm text-gray-400">같이 고를 팀원이 없어요</p>}
            <p className="text-xs leading-relaxed text-gray-500">이름·팀을 묻지 않아요. 로그인 정보로 내 팀을 찾아요{self ? ", 나는 후보에서 자동으로 빠져요" : ""}.</p>
            <ErrorText error={error} />
        </div>
    );
}

const isTeamPick = (q: SurveyQuestion, cands?: Candidate[]) =>
    q.type === "people" && q.config.source === "SAME_TEAM" && (cands?.length ?? 0) <= 12;

// ── 흐름 ────────────────────────────────────────────────────────────────

export interface SurveyAnswerFlowProps {
    survey: RespondentSurvey;
    /** 제출 — 실패하면 throw (422 {missing, invalid} 는 흐름이 그 질문에 표시, 409 schema_changed 는 안내 뒤 다시 확인) */
    onSubmit: (body: SubmitBody, guestName?: string) => Promise<unknown>;
    /** 최신 설문 다시 받기 (제출 뒤·422·409) */
    onReload: () => Promise<unknown>;
    /** 쓰던 답 보관 localStorage 키 — 사람마다 다르게 */
    draftKey: string;
    /** 로그인한 사람: 이름 칸을 자동으로 채우고 잠근다 */
    nameField?: { name: string; onLogout: () => void } | null;
    /** 닫기(X) */
    onClose?: () => void;
    /** 제출 후 "홈으로" */
    onHome?: () => void;
    /** 공지 안에 끼워 넣는 작은 모양 (머리 막대·설명 없음) */
    compact?: boolean;
}

interface Draft { answers: Answers; guestName?: string }

function readDraft(key: string): Draft | null {
    try {
        const d = JSON.parse(localStorage.getItem(key) ?? "null");
        return d && typeof d.answers === "object" ? d : null;
    } catch { return null; }
}

/** 기수원 쓰다 만 답 키 — 응답 화면·공지 안 설문·목록 "쓰다 만 답 있음"이 같은 키를 쓴다 */
export const memberDraftKey = (memberId: number | undefined, surveyId: number) => `survey_draft:m${memberId}:${surveyId}`;

/** 이 기기에 쓰다 만 답이 있나 (목록 "쓰다 만 답 있음") */
export const hasDraft = (key: string) => readDraft(key) !== null;

export function SurveyAnswerFlow({ survey, onSubmit, onReload, draftKey, nameField, onClose, onHome, compact }: SurveyAnswerFlowProps) {
    const schema = survey.schema;
    const pages = useMemo(() => schema.pages ?? [], [schema]);
    const allQs = useMemo(() => pages.flatMap((p) => p.questions), [pages]);
    const nameQs = useMemo(() => allQs.filter((q) => q.type === "name").map((q) => q.id), [allQs]);
    const guestNameNeeded = !!survey.name_required && !nameQs.length;

    const withName = (a: Answers): Answers => {
        if (!nameField) return a;
        const out = { ...a };
        for (const id of nameQs) out[id] = { text: nameField.name };
        return out;
    };
    const startAnswers = () => withName(readDraft(draftKey)?.answers ?? survey.my_response?.answers ?? {});

    const [editing, setEditing] = useState(!survey.submitted);
    const [answers, setAnswers] = useState<Answers>(startAnswers);
    const [guestName, setGuestName] = useState(() => readDraft(draftKey)?.guestName ?? survey.my_response?.guest_name ?? "");
    const [history, setHistory] = useState<string[]>(() => (pages[0] ? [pages[0].id] : []));
    const [errors, setErrors] = useState<Record<string, string>>({});
    const [busy, setBusy] = useState(false);
    const [justSent, setJustSent] = useState<Answers | null>(null);
    const [jump, setJump] = useState(false);
    // 응답자가 확인한 설문 (버전·내용). 창을 다시 보면 react-query 가 설문을 새로 받아 화면은 바뀌지만,
    // 제출 때는 이걸 보내 서버가 못 본 새 질문·버려질 답을 알려 준다 (409 schema_changed).
    const version = useRef(survey.schema_version);
    const seen = useRef(schema);
    const changed = useRef<{ added: string[]; removed: string[] } | null>(null);
    const cards = useRef(new Map<string, HTMLElement>());
    const scrollTo = useRef<string | null>(null);
    const saveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const dirty = useRef(false);

    // 쓰던 답 1초 뒤 저장. 1초 안에 화면을 떠나도(닫기·뒤로) 아직 안 쓴 답은 떠날 때 쓴다.
    const pending = useRef<(() => void) | null>(null);
    useEffect(() => {
        if (!dirty.current) return;
        const write = () => {
            pending.current = null;
            try { localStorage.setItem(draftKey, JSON.stringify({ answers, guestName })); } catch { /* 저장소 막힘 */ }
        };
        pending.current = write;
        clearTimeout(saveTimer.current);
        saveTimer.current = setTimeout(write, 1000);
    }, [answers, guestName, draftKey]);
    useEffect(() => () => { clearTimeout(saveTimer.current); pending.current?.(); }, []);
    const clearDraft = () => {
        clearTimeout(saveTimer.current);
        pending.current = null;
        dirty.current = false;
        try { localStorage.removeItem(draftKey); } catch { /* 저장소 막힘 */ }
    };

    // 설문이 바뀌어 지금 페이지가 없어지면 처음으로
    useEffect(() => {
        const ids = new Set(pages.map((p) => p.id));
        setHistory((h) => {
            const kept = h.filter((x) => ids.has(x));
            return kept.length === h.length && kept.length ? h : pages[0] ? [pages[0].id] : [];
        });
    }, [pages]);

    // 422 뒤 최신 설문이 오면: 문제 있는 첫 질문이 있는 페이지로
    useEffect(() => {
        if (!jump) return;
        setJump(false);
        const ch = changed.current;
        changed.current = null;
        if (survey.schema_version !== version.current) {
            version.current = survey.schema_version;
            if (!ch) toast.info("설문 내용이 바뀌었어요. 표시된 질문을 다시 확인해 주세요.");
        }
        seen.current = schema;
        if (ch) {
            const quote = (t?: string) => `"${t || "질문"}"`;
            const lines = [
                ch.added.length ? `새 질문: ${ch.added.map((id) => quote(allQs.find((q) => q.id === id)?.title)).join(", ")}` : "",
                ch.removed.length ? `없어진 질문 (쓴 답은 빼고 내요): ${ch.removed.map(quote).join(", ")}` : "",
            ].filter(Boolean);
            toast.info("설문 내용이 바뀌었어요. 확인하고 다시 내주세요.", { description: lines.join("\n"), duration: 8000 });
            if (!ch.added.length) return; // 없어지기만 했으면 이 자리에서 그대로 다시 내면 된다
        }
        const path = walkPath(schema, answers);
        const at = path.findIndex((pid) => pages.find((p) => p.id === pid)?.questions.some((q) => errors[q.id]));
        if (at >= 0) {
            // 앞 페이지로 돌아가면 왜 돌아갔는지 알려준다 (그냥 넘어가면 "제출했더니 1페이지로" 처럼 보인다)
            const bad = pages.find((p) => p.id === path[at])!.questions.find((q) => errors[q.id])!;
            if (!ch) toast.error(`"${bad.title || "질문"}" — ${errors[bad.id]}`);
            setHistory(path.slice(0, at + 1));
            scrollTo.current = bad.id;
        } else if (errors.guest_name) {
            setHistory(path.slice(0, 1));
            scrollTo.current = "guest_name";
        } else if (!errors._) {
            // 지금 경로의 어느 질문에도 맞지 않는 오류 (설문이 바뀌어 질문이 사라짐 등) — 처음부터 다시 보게
            toast.info("설문이 바뀌었어요 — 처음부터 다시 확인해 주세요");
            setHistory(path.slice(0, 1));
            window.scrollTo({ top: 0 });
        }
    }, [jump, survey, schema, answers, errors, pages, allQs]);

    // 그린 뒤 스크롤
    useEffect(() => {
        if (!scrollTo.current) return;
        const el = cards.current.get(scrollTo.current);
        if (!el) return; // 앞 페이지로 돌아가는 중이면 아직 안 그려졌다 — 다음 렌더에서 다시
        el.scrollIntoView({ behavior: "smooth", block: "center" });
        scrollTo.current = null;
    });

    const cur = history[history.length - 1];
    const page = pages.find((p) => p.id === cur);
    const path = walkPath(schema, answers);
    const step = Math.max(0, path.indexOf(cur)) + 1;
    const isLast = !!cur && nextPage(schema, answers, cur) === "submit";
    const isVote = allQs.length > 0 && allQs.every((q) => q.type === "people" || q.type === "info");
    const strict = survey.anonymity === "ANON_STRICT";
    // multi = 공개 링크 + 한 사람 한 번 끔: 낼 때마다 새 응답이라 고치기는 없고 "한 번 더 내기"만
    const canEdit = survey.allow_edit && survey.can_submit && !strict && !survey.multi;

    const setAnswer = (id: string, v: AnswerValue | undefined) => {
        dirty.current = true;
        setAnswers((a) => {
            const n = { ...a };
            if (v === undefined) delete n[id]; else n[id] = v;
            return n;
        });
        if (errors[id]) setErrors((e) => { const n = { ...e }; delete n[id]; return n; });
    };

    function check(): boolean {
        const errs = pageErrors(page?.questions ?? [], answers, survey.candidates);
        if (guestNameNeeded && history.length === 1 && !guestName.trim()) errs.guest_name = "이름을 입력해 주세요.";
        setErrors(errs);
        const first = (page?.questions ?? []).find((q) => errs[q.id])?.id ?? (errs.guest_name ? "guest_name" : null);
        if (first) cards.current.get(first)?.scrollIntoView({ behavior: "smooth", block: "center" });
        return !first;
    }

    async function submit() {
        // 본 설문(seen)의 경로 답도 보낸다 — 그새 지워진 질문의 답이면 서버가 "없어진 질문"으로 알려 준다
        const seenIds = pathQids(seen.current, walkPath(seen.current, answers), false);
        const keep = new Set([...pathQids(schema, path, true), ...seenIds]);
        const body = Object.fromEntries(Object.entries(answers).filter(([k, v]) => keep.has(k) && !isEmpty(v)));
        const name = guestNameNeeded ? guestName.trim()
            : survey.name_required ? (body[nameQs[0]] as { text?: string } | undefined)?.text?.trim() : undefined;
        setBusy(true);
        try {
            await onSubmit({ answers: body, schema_version: version.current, seen: seenIds }, name);
            clearDraft();
            setJustSent(body);
            setEditing(false);
            await onReload();
        } catch (e) {
            const ch = schemaChanged(e);
            const se = submitErrors(e);
            if (ch) {
                // 없어진 질문 이름은 본 설문에서 (새 설문엔 없다). 새 질문은 표시해서 그 페이지로 데려간다
                const old = (seen.current.pages ?? []).flatMap((p) => p.questions);
                changed.current = { added: ch.added, removed: ch.removed.map((id) => old.find((q) => q.id === id)?.title ?? "") };
                setErrors(Object.fromEntries(ch.added.map((id) => [id, NEW_Q])));
                await onReload();
                setJump(true);
            } else if (se) {
                const errs: Record<string, string> = { ...se.invalid };
                for (const id of se.missing) errs[id] = REQUIRED;
                if (errs._) toast.error(errs._);
                setErrors(errs);
                await onReload();
                setJump(true);
            } else {
                toast.error(apiErrorMessage(e, "제출하지 못했어요. 쓴 답은 이 기기에 남아 있어요."));
                if (isAxiosError(e) && e.response?.status === 409) await onReload();
            }
        } finally {
            setBusy(false);
        }
    }

    function next() {
        if (!cur || !check()) return;
        const n = nextPage(schema, answers, cur);
        if (n === "submit") return void submit();
        setHistory((h) => [...h, n]);
        window.scrollTo({ top: 0 });
    }

    function back() {
        setErrors({});
        setHistory((h) => (h.length > 1 ? h.slice(0, -1) : h));
        window.scrollTo({ top: 0 });
    }

    function startEdit() {
        version.current = survey.schema_version;
        seen.current = schema;
        setAnswers(startAnswers()); // multi 는 내 답·쓰던 답이 없어 빈 새 응답
        setHistory(pages[0] ? [pages[0].id] : []);
        setErrors({});
        setEditing(true);
    }

    const header = !compact && (
        <header className="sticky top-0 z-10 border-b border-gray-200 bg-white">
            <div className="mx-auto flex h-14 max-w-lg items-center gap-1 pl-1 pr-3">
                {onClose && (
                    <button type="button" aria-label="닫기" onClick={onClose}
                        className="flex h-11 w-11 shrink-0 items-center justify-center text-gray-900">
                        <X className="h-5 w-5" />
                    </button>
                )}
                {!onClose && <span className="w-11 shrink-0" aria-hidden />}
                <h1 className="min-w-0 flex-1 truncate text-center text-[15px] font-bold">{survey.title || "설문"}</h1>
                <span className="flex min-w-11 max-w-[45%] shrink-0 justify-end text-[13px] tabular-nums text-gray-500">
                    {editing && survey.show_progress && path.length > 1 ? `${step} / ${path.length}`
                        : survey.team ? <span className="truncate rounded-md bg-gray-100 px-1.5 py-0.5 text-xs font-bold text-gray-700">{survey.team}</span> : ""}
                </span>
            </div>
            {editing && survey.show_progress && path.length > 1 && (
                <div className="h-1 bg-gray-100" role="progressbar" aria-valuemin={1} aria-valuemax={path.length} aria-valuenow={step}>
                    <div className="h-1 bg-rose-600 transition-all" style={{ width: `${(step / path.length) * 100}%` }} />
                </div>
            )}
        </header>
    );

    // ── 제출 후 · 마감 ──
    if (!editing || !survey.can_submit) {
        const mine = survey.my_response?.answers ?? justSent;
        const sent = !!survey.submitted || !!justSent;
        const shown = mine ? allQs.filter((q) => q.type !== "info" && mine[q.id]) : [];
        const closed = !survey.can_submit;
        const paused = survey.status === "PAUSED";
        const headline = sent && !(closed && !justSent) ? (survey.confirm_message || "제출했어요")
            : paused ? "지금은 응답을 잠시 멈췄어요" : "마감됐어요";
        const sub = sent && canEdit ? `마감${survey.closes_at ? `(${closeLabel(survey.closes_at)})` : ""} 전까지 바꿀 수 있어요`
            : !sent && paused ? "다시 열리면 이어서 할 수 있어요. 쓰던 답은 이 기기에 남아 있어요."
                : sent && strict ? "완전 익명이라 낸 답은 고칠 수 없어요" : "";
        return (
            <div className={cn("[overflow-wrap:anywhere]", !compact && "flex min-h-dvh flex-col bg-white")}>
                {header}
                <main className={cn("flex flex-col gap-4", !compact && "mx-auto w-full max-w-lg flex-1 px-5 py-6")}>
                    <div className={cn("flex flex-col items-center gap-3 text-center", !compact && "pt-10")}>
                        <span className={cn("flex items-center justify-center rounded-full", compact ? "h-10 w-10" : "h-16 w-16",
                            sent ? "bg-green-100 text-green-700" : "bg-gray-100 text-gray-500")}>
                            {sent ? <CircleCheck className={compact ? "h-5 w-5" : "h-8 w-8"} /> : <Clock className={compact ? "h-5 w-5" : "h-8 w-8"} />}
                        </span>
                        <h2 className={cn("font-bold", compact ? "text-base" : "text-[22px]")}>{headline}</h2>
                        {sub && <p className="text-sm leading-relaxed text-gray-500">{sub}</p>}
                    </div>
                    {shown.length > 0 && (
                        <dl className="divide-y divide-gray-100 rounded-2xl border border-gray-200">
                            {shown.map((q) => (
                                <div key={q.id} className="flex items-baseline justify-between gap-4 px-4 py-3.5">
                                    <dt className="min-w-0 max-w-[50%] break-words text-[13px] text-gray-500">{shown.length === 1 && PICKS.has(q.type) ? "내 선택" : q.title || "내 답"}</dt>
                                    <dd className="min-w-0 flex-1 text-right [overflow-wrap:anywhere] text-[15px] font-bold">
                                        {answerText(q, mine![q.id], survey.candidates[q.id])}
                                    </dd>
                                </div>
                            ))}
                        </dl>
                    )}
                    {sent && !mine && strict && (
                        <p className="text-center text-sm text-gray-500">완전 익명이라 낸 답은 다시 볼 수 없어요.</p>
                    )}
                    {!compact && <div className="flex-1" />}
                    {sent && canEdit && (
                        <button type="button" onClick={startEdit}
                            className={cn("rounded-2xl border border-gray-300 bg-white font-bold text-gray-900", compact ? "h-11 text-sm" : "h-[52px] text-[15px]")}>
                            수정하기
                        </button>
                    )}
                    {sent && survey.multi && survey.can_submit && (
                        <button type="button" onClick={startEdit}
                            className={cn("rounded-2xl border border-gray-300 bg-white font-bold text-gray-900", compact ? "h-11 text-sm" : "h-[52px] text-[15px]")}>
                            한 번 더 내기
                        </button>
                    )}
                    {onHome && (
                        <button type="button" onClick={onHome}
                            className="h-[52px] rounded-2xl bg-gray-900 text-[15px] font-bold text-white">
                            홈으로
                        </button>
                    )}
                </main>
            </div>
        );
    }

    // ── 응답 중 ──
    const first = history.length === 1;
    const notice = survey.anonymity === "ANON"
        ? { head: "익명 설문이에요.", body: "운영진도 누가 누구를 골랐는지 볼 수 없어요. 마감 전까지 바꿀 수 있어요." }
        : strict ? { head: "완전 익명이에요.", body: "한 번 내면 못 고쳐요" } : null;
    const submitGotos = (page?.questions ?? []).flatMap((q) =>
        q.type === "single" || q.type === "dropdown"
            ? (q.config.options ?? []).filter((o) => o.goto === "submit" && !o.deleted).map((o) => o.label) : []);

    return (
        <div className={cn("[overflow-wrap:anywhere]", !compact && "flex min-h-dvh flex-col bg-gray-50")}>
            {header}
            <main className={cn("flex flex-col gap-3", !compact && "mx-auto w-full max-w-lg flex-1 px-4 py-4")}>
                {first && notice && (
                    <div className="flex gap-2.5 rounded-2xl border border-violet-200 bg-violet-50 px-3.5 py-3">
                        <Lock className="mt-0.5 h-[18px] w-[18px] shrink-0 text-violet-700" aria-hidden />
                        <p className="text-[13px] leading-relaxed text-violet-950"><b>{notice.head}</b> {notice.body}</p>
                    </div>
                )}
                {first && !compact && survey.description && (
                    <p className="whitespace-pre-line px-1 text-sm leading-relaxed text-gray-700">{survey.description}</p>
                )}
                {(page?.title || page?.description) && (
                    <div className="px-1">
                        {page.title && <p className="text-[13px] font-bold text-gray-500">{page.title}</p>}
                        {page.description && <p className="mt-1 whitespace-pre-line text-sm text-gray-600">{page.description}</p>}
                    </div>
                )}
                {first && guestNameNeeded && (
                    <section ref={(el) => { if (el) cards.current.set("guest_name", el); }}
                        className={cn("space-y-2 rounded-2xl border bg-white p-4", errors.guest_name ? "border-[1.5px] border-rose-600" : "border-gray-200")}>
                        <label htmlFor="guest-name" className="text-[15px] font-bold">이름 <span className="text-rose-700">*</span></label>
                        <Input id="guest-name" className="h-11 bg-white text-base sm:text-sm" autoComplete="name" maxLength={50}
                            value={guestName} onChange={(e) => {
                                dirty.current = true;
                                setGuestName(e.target.value);
                                if (errors.guest_name) setErrors((x) => { const n = { ...x }; delete n.guest_name; return n; });
                            }} />
                        <ErrorText error={errors.guest_name} />
                    </section>
                )}
                {page?.questions.map((q) => {
                    const Answer = isTeamPick(q, survey.candidates[q.id]) ? TeamPick : registry[q.type]?.Answer;
                    const locked = q.type === "name" && !!nameField;
                    const err = errors[q.id];
                    return (
                        <section key={q.id} ref={(el) => { if (el) cards.current.set(q.id, el); else cards.current.delete(q.id); }}
                            className={cn("space-y-2.5 rounded-2xl border bg-white p-4 [&_input:not([readonly])]:bg-white [&_textarea]:bg-white", err ? "border-[1.5px] border-rose-600" : "border-gray-200")}>
                            {q.title && (
                                <h3 className={cn("font-bold", isTeamPick(q, survey.candidates[q.id]) ? "text-[17px]" : "text-[15px]")}>
                                    {q.title}{q.required && q.type !== "info" && <span className="text-rose-700"> *</span>}
                                </h3>
                            )}
                            {q.description && <p className="whitespace-pre-line text-sm leading-relaxed text-gray-600">{q.description}</p>}
                            {q.image && q.type !== "info" && <img src={q.image} alt="" className="max-h-80 w-full rounded-md object-contain" />}
                            {locked ? (
                                <div className="space-y-1.5">
                                    <Input readOnly aria-label={q.title || "이름"} value={nameField!.name}
                                        className="h-11 bg-gray-100 text-base sm:text-sm" />
                                    <p className="text-xs text-gray-500">
                                        로그인 정보로 채웠어요 · <button type="button" onClick={nameField!.onLogout}
                                            className="text-rose-700 underline-offset-2 hover:underline">본인이 아니면 로그아웃</button>
                                    </p>
                                </div>
                            ) : Answer ? (
                                <Answer q={q} value={answers[q.id]} onChange={(v) => setAnswer(q.id, v)}
                                    candidates={survey.candidates[q.id]} error={err} />
                            ) : null}
                        </section>
                    );
                })}
                {submitGotos.length > 0 && !isLast && (
                    <p className="px-1 text-xs text-gray-500">{submitGotos.map((l) => `"${l}"`).join(", ")} 고르면 바로 제출돼요</p>
                )}
                {!compact && <div className="flex-1" />}
                {!compact && (
                    <p className="flex items-center gap-1 px-1 text-xs text-green-700">
                        <Check className="h-3.5 w-3.5" strokeWidth={2.5} aria-hidden /> 쓰던 답은 이 기기에 자동 저장돼요
                    </p>
                )}
                <div className="flex gap-2">
                    {history.length > 1 && (
                        <button type="button" onClick={back} disabled={busy}
                            className={cn("shrink-0 rounded-2xl border border-gray-300 bg-white px-5 font-bold text-gray-800", compact ? "h-12" : "h-[52px]")}>
                            이전
                        </button>
                    )}
                    <button type="button" onClick={next} disabled={busy || !page}
                        className={cn("flex-1 rounded-2xl bg-rose-600 font-bold text-white disabled:opacity-60", compact ? "h-12 text-[15px]" : "h-[52px] text-base")}>
                        {busy ? "보내는 중…" : !isLast ? "다음" : survey.submitted ? "수정해서 내기" : isVote ? "투표하기" : "제출"}
                    </button>
                </div>
            </main>
        </div>
    );
}
