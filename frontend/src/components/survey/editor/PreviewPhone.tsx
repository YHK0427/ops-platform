/* eslint-disable react-refresh/only-export-components -- 컴포넌트와 헬퍼를 한 파일에 둔다 (HMR 경고일 뿐) */
import { useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useMembers } from "@/hooks/useMembers";
import { cn } from "@/lib/utils";
import type { Answers, Candidate, PeopleSourceKind, SurveyQuestion, SurveySchema } from "@/types/survey";
import { registry } from "@/components/survey/questions/registry";
import { answerError } from "@/components/survey/answer/SurveyAnswerFlow";

/** 응답자가 다음에 볼 페이지 번호 (backend walk_path 와 같은 규칙: 마지막으로 고른 선택지의 이동이 우선) — 제출이면 null */
export function nextPageIndex(s: SurveySchema, answers: Answers, i: number): number | null {
    const page = s.pages[i];
    let target: string | null | undefined;
    for (const q of page.questions) {
        if (q.hidden || (q.type !== "single" && q.type !== "dropdown")) continue;
        const a = answers[q.id];
        const picked = a && "option" in a ? a.option : null;
        const o = q.config.options?.find((x) => x.id === picked && !x.deleted);
        if (o?.goto) target = o.goto;
    }
    if (!target) {
        const nx = page.next ?? { type: "next" };
        target = nx.type === "page" ? nx.page_id : nx.type === "submit" ? "submit" : s.pages[i + 1]?.id ?? "submit";
    }
    if (target === "submit") return null;
    const j = s.pages.findIndex((p) => p.id === target);
    return j >= 0 ? j : null;
}

/** 비어 있는 선택지 글은 편집기 예시 글로, "선택지 섞기"는 응답 화면처럼 섞어서 (key = 선택지마다 고정된 무작위 값 — 글자 칠 때마다 다시 섞이지 않게) */
const shown = (q: SurveyQuestion, key: (id: string) => number): SurveyQuestion => {
    const live = q.config.options?.filter((o) => !o.deleted);
    if (!live) return q;
    const options = live.map((o, i) => (o.label ? o : { ...o, label: `선택지 ${i + 1}` }));
    if (q.config.shuffle) options.sort((a, b) => key(a.id) - key(b.id));
    return { ...q, config: { ...q.config, options } };
};

/** 해시 끝 섞기 (murmur3 fmix32) — 끝 글자만 다른 id 들이 순서대로 줄 서지 않게 */
const mix = (h: number) => {
    h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
    h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
    return (h ^ (h >>> 16)) >>> 0;
};

/** 미리보기에서 기수원으로 흉내 내는 명단 — 실제 후보 안내 */
const FAKE_SRC: Partial<Record<PeopleSourceKind, string>> = { STAFF: "운영진", ATTENDEES: "그 세션 출석자", SAME_TEAM: "응답자의 같은 팀원" };

/** 답이 비었나 — {text:" "}, {options:[]}, {rows:{r:[]}} 같은 빈 값도 안 쓴 것으로 (응답 화면 isEmpty 와 같게) */
const isEmpty = (v: unknown): boolean => v == null || (typeof v === "string" ? !v.trim()
    : Array.isArray(v) ? !v.length : typeof v === "object" ? Object.values(v).every(isEmpty) : false);

/**
 * 기수원에게 보이는 모습 — 실제 응답 화면과 같은 Answer 컴포넌트로 그린다. 낸 답은 저장하지 않는다.
 * pageIndex 는 편집 중인 질문의 페이지 (바뀌면 따라간다). 사람 후보는 기수원 명단으로 흉내 낸다.
 */
export function PreviewPhone({ schema, title, description, pageIndex, showProgress, frameless = false }: {
    schema: SurveySchema; title: string; description: string; pageIndex: number; showProgress: boolean; frameless?: boolean;
}) {
    const [answers, setAnswers] = useState<Answers>({});
    const [view, setView] = useState<{ follow: number; at: number }>({ follow: pageIndex, at: pageIndex });
    // 편집 중인 페이지가 바뀌면 미리보기도 그 페이지로 (렌더 중 갱신 — effect 없이)
    if (view.follow !== pageIndex) setView({ follow: pageIndex, at: pageIndex });
    const [done, setDone] = useState(false);
    const { data: members = [] } = useMembers();
    /** 후보 흉내 — 서버처럼 직접 고른 사람·뺀 사람은 반영. 운영진·출석자·같은 팀원은 기수원으로 흉내 (아래 안내) */
    const sampleFor = (q: SurveyQuestion): Candidate[] => {
        const c = q.type === "people" ? q.config : q.config.people_source;
        const ex = new Set(c?.exclude_ids ?? []);
        const pick = c?.source === "PICK" ? new Set(c.pick_ids ?? []) : null;
        return members.filter((m) => (!pick || pick.has(m.id)) && !ex.has(m.id)).slice(0, 12).map((m) => ({ id: m.id, name: m.name }));
    };
    const n = schema.pages.length;
    const at = Math.min(view.at, n - 1);
    const page = schema.pages[at];
    const next = page ? nextPageIndex(schema, answers, at) : null;
    const [errs, setErrs] = useState<Record<string, string>>({});
    const [seed] = useState(() => String(Math.random())); // 섞기 순서 — 미리보기를 여는 동안 고정
    const key = (id: string) => mix([...seed + id].reduce((h, ch) => Math.imul(h ^ ch.charCodeAt(0), 16777619), 2166136261));
    const go = (i: number) => { setView((v) => ({ ...v, at: i })); setDone(false); setErrs({}); };
    /** 실제 응답 화면처럼 필수·답 검사(이메일·숫자·글자 수·개수…)에 걸리면 못 넘어간다 */
    const advance = () => {
        const e: Record<string, string> = {};
        for (const q of page.questions) {
            if (q.hidden || q.type === "info") continue;
            const v = answers[q.id];
            const err = isEmpty(v) ? (q.required ? "필수 문항이에요" : null) : answerError(q, v!, q.type === "people" || q.type === "rank" ? sampleFor(q) : []);
            if (err) e[q.id] = err;
        }
        if (Object.keys(e).length) return setErrs(e);
        if (next === null) setDone(true); else go(next);
    };

    const body = !page ? null : done ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
            <p className="text-base font-bold">제출 화면</p>
            <p className="text-sm text-[var(--color-text-secondary)]">미리보기라 답은 저장되지 않아요.</p>
            <button type="button" className="mt-2 h-10 rounded-lg border border-[var(--color-border)] px-4 text-sm" onClick={() => { setAnswers({}); go(0); }}>
                처음부터 다시 보기
            </button>
        </div>
    ) : (
        <div className="flex-1 space-y-3 overflow-y-auto p-3">
            {at === 0 && description && <p className="whitespace-pre-wrap text-[13px] text-[var(--color-text-secondary)]">{description}</p>}
            {n > 1 && (page.title || page.description) && (
                <div>
                    {page.title && <p className="text-sm font-bold">{page.title}</p>}
                    {page.description && <p className="whitespace-pre-wrap text-xs text-[var(--color-text-secondary)]">{page.description}</p>}
                </div>
            )}
            {page.questions.filter((q) => !q.hidden).map((q) => {
                const A = registry[q.type].Answer;
                const people = q.type === "people" || (q.type === "rank" && !!q.config.people_source);
                const fake = people ? FAKE_SRC[(q.type === "people" ? q.config.source : q.config.people_source?.source) ?? "COHORT"] : undefined;
                return (
                    <div key={q.id} className={cn("rounded-xl border bg-white p-3", errs[q.id] ? "border-red-400" : "border-[var(--color-border-subtle)]")}>
                        <p className="mb-2 break-words text-sm font-bold">
                            {q.title || <span className="font-normal text-[var(--color-text-muted)]">{q.type === "info" ? "안내 글" : "제목 없는 질문"}</span>}
                            {q.required && <span className="ml-0.5 text-[var(--color-accent)]">*</span>}
                        </p>
                        {q.description && q.type !== "info" && <p className="-mt-1 mb-2 whitespace-pre-wrap text-xs text-[var(--color-text-secondary)]">{q.description}</p>}
                        {q.type === "info" && q.description && <p className="mb-2 whitespace-pre-wrap text-sm">{q.description}</p>}
                        {q.image && q.type !== "info" && <img src={q.image} alt="" className="mb-2 max-h-40 w-full rounded-md object-contain" />}
                        <A q={shown(q, key)} value={answers[q.id]} candidates={people ? sampleFor(q) : undefined}
                            onChange={(v) => {
                                setAnswers((a) => { const c = { ...a }; if (v === undefined) delete c[q.id]; else c[q.id] = v; return c; });
                                if (errs[q.id]) setErrs((e) => { const n = { ...e }; delete n[q.id]; return n; });
                            }} />
                        {fake && <p className="mt-1.5 text-xs text-[var(--color-text-muted)]">미리보기라 기수원으로 보여줘요 · 실제로는 {fake}만 나와요</p>}
                        {errs[q.id] && <p role="alert" className="mt-1.5 text-xs font-medium text-red-600">{errs[q.id]}</p>}
                    </div>
                );
            })}
            {!page.questions.length && <p className="py-8 text-center text-xs text-[var(--color-text-muted)]">이 페이지에 질문이 없어요</p>}
            <div className="flex gap-2 pt-1">
                {at > 0 && (
                    <button type="button" onClick={() => go(at - 1)} className="flex h-11 items-center gap-1 rounded-lg border border-[var(--color-border)] bg-white px-3 text-sm">
                        <ChevronLeft className="h-4 w-4" />이전
                    </button>
                )}
                <button type="button" onClick={advance}
                    className="flex h-11 flex-1 items-center justify-center gap-1 rounded-lg bg-[var(--color-accent)] text-sm font-bold text-white">
                    {next === null ? "제출" : <>다음<ChevronRight className="h-4 w-4" /></>}
                </button>
            </div>
        </div>
    );

    const inner = (
        <div className="flex h-full flex-col bg-[#f7f7f8]">
            <div className="flex h-11 shrink-0 items-center justify-center border-b border-[var(--color-border-subtle)] bg-white px-3">
                <p className="truncate text-[13px] font-bold">{title || "제목 없는 설문"}</p>
            </div>
            {showProgress && n > 1 && (
                <div className="h-[3px] shrink-0 bg-[var(--color-muted)]" role="progressbar" aria-valuemin={1} aria-valuemax={n} aria-valuenow={at + 1}>
                    <div className="h-[3px] bg-[var(--color-accent)] transition-all" style={{ width: `${((at + 1) / n) * 100}%` }} />
                </div>
            )}
            {body}
        </div>
    );

    if (frameless) return <div className="min-h-[60vh] overflow-hidden rounded-2xl border border-[var(--color-border)]">{inner}</div>;
    return (
        <div className="flex flex-col items-center gap-2">
            <p className="text-[13px] font-bold text-[var(--color-text-secondary)]">기수원에게 이렇게 보여요{n > 1 ? ` · 페이지 ${at + 1}` : ""}</p>
            <div className={cn("h-[580px] w-[280px] overflow-hidden rounded-[36px] border-[10px] border-[#27272a] shadow-lg")}>{inner}</div>
            <p className="text-xs text-[var(--color-text-muted)]">눌러 보며 확인해도 답은 저장되지 않아요</p>
        </div>
    );
}
