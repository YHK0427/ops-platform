/* eslint-disable react-refresh/only-export-components -- 컴포넌트와 헬퍼를 한 파일에 둔다 (HMR 경고일 뿐) */
import { createContext, useContext, useEffect, useId, useRef, type ReactNode } from "react";
import { Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { newId } from "@/types/survey";
import type {
    AnswerValue, Candidate, QuestionConfig, QuestionResult, SurveyOption, SurveyQuestion,
} from "@/types/survey";

// ── 질문 종류 컴포넌트가 받는 props ─────────────────────────────────────────

export interface EditorProps {
    q: SurveyQuestion;
    onChange: (q: SurveyQuestion) => void;
}

export interface AnswerProps {
    q: SurveyQuestion;
    value?: AnswerValue;
    /** undefined = 답 지움 */
    onChange: (v: AnswerValue | undefined) => void;
    /** 사람 고르기·순위(사람) 후보 — 서버가 질문별로 내려준다 */
    candidates?: Candidate[];
    error?: string;
}

export interface ResultProps {
    q: SurveyQuestion;
    data?: QuestionResult;
    /** results.names 그대로 — 기수원 id 와 운영진 id 는 서로 겹칠 수 있어 따로 둔다 */
    names?: { members: Record<string, string>; users: Record<string, string> };
}

/** 이 질문 결과의 사람 id → 이름 표. 명단이 운영진이면 운영진(users) id, 아니면 기수원(members) id 다. */
export function peopleNames(q: SurveyQuestion, names?: ResultProps["names"]): Record<string, string> {
    const src = q.type === "rank" ? q.config.people_source?.source : q.config.source;
    return (src === "STAFF" ? names?.users : names?.members) ?? {};
}

/** 파일 질문이 올릴 때 쓰는 함수 — 응답 화면이 감싸서 내려준다(기수원/공개 링크가 서로 다른 API) */
export const SurveyFileContext = createContext<{
    upload?: (questionId: string, file: File) => Promise<{ id: string; name: string; size: number }>;
}>({});

/** config 일부만 바꾸는 setter */
export const cfgSetter = (q: SurveyQuestion, onChange: EditorProps["onChange"]) =>
    (patch: Partial<QuestionConfig>) => onChange({ ...q, config: { ...q.config, ...patch } });

/** 응답 화면에서 쓰는 보이는 선택지 */
export const liveOptions = (q: SurveyQuestion): SurveyOption[] => (q.config.options ?? []).filter((o) => !o.deleted);

// ── 공통 모양 ──────────────────────────────────────────────────────────────

/** 손가락으로 누르는 한 줄 (높이 44px 이상) */
export const rowCls =
    "flex min-h-[44px] w-full min-w-0 cursor-pointer items-center gap-3 rounded-md border border-[var(--color-border)] px-3 py-2 text-left text-base sm:text-sm has-[[data-state=checked]]:border-[var(--color-accent)] has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-50";

export const inputCls = "h-11 text-base sm:text-sm";

export function ErrorText({ error }: { error?: string }) {
    return error ? <p role="alert" className="mt-1 text-sm text-red-500">{error}</p> : null;
}

/** 지우기 (답을 비우고 싶을 때) */
export function ClearButton({ onClick }: { onClick: () => void }) {
    return (
        <button type="button" onClick={onClick}
            className="min-h-[44px] px-2 text-sm text-[var(--color-text-muted)] underline">
            선택 지우기
        </button>
    );
}

// ── 편집기 부품 ────────────────────────────────────────────────────────────

export function ToggleRow({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
    const id = useId();
    return (
        <div className="flex items-center justify-between gap-3 py-1">
            <label htmlFor={id} className="text-sm">{label}</label>
            <Switch id={id} checked={checked} onCheckedChange={onChange} />
        </div>
    );
}

/** 숫자 칸 — 비우면 null */
/** 칸에 친 수를 범위 안으로 (HTML min/max 는 막지 못한다) — 비우면 기본값 */
export const clampInt = (n: number | null, lo: number, hi: number, dflt: number) =>
    n === null || Number.isNaN(n) ? dflt : Math.min(hi, Math.max(lo, Math.round(n)));

export function NumField({ label, value, onChange, min, max, placeholder }: {
    label: string; value: number | null | undefined; onChange: (n: number | null) => void;
    min?: number; max?: number; placeholder?: string;
}) {
    return (
        <label className="flex items-center justify-between gap-3 py-1 text-sm">
            <span>{label}</span>
            <Input type="number" inputMode="numeric" className="h-10 w-24 text-right" min={min} max={max}
                placeholder={placeholder} value={value ?? ""}
                onChange={(e) => onChange(e.target.value === "" ? null : Number(e.target.value))} />
        </label>
    );
}

export function SelectField<T extends string>({ label, value, options, onChange }: {
    label: string; value: T; options: [T, string][]; onChange: (v: T) => void;
}) {
    return (
        <label className="flex items-center justify-between gap-3 py-1 text-sm">
            <span>{label}</span>
            <select value={value} onChange={(e) => onChange(e.target.value as T)}
                className="h-10 rounded-md border border-input bg-background px-2 text-sm">
                {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
        </label>
    );
}

/** 편집기 카드가 종류별 Editor 에 내려주는 것 — 분기 대상, 키보드 흐름 */
export interface QuestionEditorCtx {
    /** 답에 따라 이동 켜짐 (하나 고르기·목록에서 고르기, 페이지 2개 이상) */
    branching?: boolean;
    /** 이 질문 페이지보다 뒤 페이지들 */
    gotoTargets?: { id: string; label: string }[];
    /** goto 가 비었을 때 가는 곳 (페이지 끝 설정) */
    defaultGotoLabel?: string;
    /** 빈 선택지에서 Enter → 다음 질문 */
    onOptionsDone?: () => void;
}
export const QuestionEditorContext = createContext<QuestionEditorCtx>({});

/** 여러 줄 붙여넣기 → 줄마다 하나 */
export const pastedLines = (text: string) => text.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);

const newOption = (label = ""): SurveyOption => ({ id: newId("o"), label, goto: null, deleted: false });

/**
 * 선택지 목록 편집. Enter → 다음 선택지(없으면 새로), 빈 선택지에서 Enter → 다음 질문, 빈 칸 Backspace → 지우고 위로.
 * 여러 줄 붙여넣으면 줄마다 선택지가 된다. 지운 선택지(deleted, 응답이 있어 남겨 둔 것)는 보이지 않는다.
 */
export function OptionsEditor({ q, onChange, noun = "선택지", allowOther = false }: EditorProps & { noun?: string; allowOther?: boolean }) {
    const ctx = useContext(QuestionEditorContext);
    const all = q.config.options ?? [];
    const opts = all.filter((o) => !o.deleted);
    const refs = useRef(new Map<string, HTMLInputElement>());
    // 다음 렌더 뒤 커서를 옮길 선택지 (새로 만든 칸은 그려진 뒤에야 있다)
    const focusNext = useRef<string | null>(null);
    useEffect(() => {
        if (!focusNext.current) return;
        refs.current.get(focusNext.current)?.focus();
        focusNext.current = null;
    });
    const setFocusId = (id: string | null) => { focusNext.current = id; };
    const set = (options: SurveyOption[]) =>
        onChange({ ...q, config: { ...q.config, options: [...options, ...all.filter((o) => o.deleted)] } });
    const add = () => { const o = newOption(); set([...opts, o]); setFocusId(o.id); };
    const remove = (id: string) => set(opts.filter((x) => x.id !== id));
    const marker = q.type === "single" ? "radio" : q.type === "multi" ? "check" : "num";
    const name = (o: SurveyOption, i: number) => o.label || `${noun} ${i + 1}`;

    function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>, i: number) {
        if (e.nativeEvent.isComposing) return; // 한글 조합 중 Enter 는 글자 확정
        const o = opts[i];
        if (e.key === "Enter") {
            e.preventDefault();
            if (!o.label.trim()) {
                if (opts.length > 1) remove(o.id);
                ctx.onOptionsDone?.();
            } else if (i < opts.length - 1) {
                // 이미 있는 칸 — 바로 옮긴다 (ref 만 바꾸면 다시 그려질 때까지, 즉 다음 글자가 앞 칸에 들어간 뒤에야 옮겨진다)
                refs.current.get(opts[i + 1].id)?.focus();
            } else add();
        } else if (e.key === "Backspace" && !o.label && opts.length > 1) {
            e.preventDefault();
            remove(o.id);
            setFocusId(opts[i - 1]?.id ?? opts[1]?.id ?? null);
        }
    }

    return (
        <div className="space-y-1">
            {opts.map((o, i) => (
                <div key={o.id} className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span aria-hidden className={cn(
                        "flex h-5 w-5 shrink-0 items-center justify-center text-xs text-[var(--color-text-muted)]",
                        marker === "radio" && "rounded-full border-2 border-[var(--color-border-highlight)]",
                        marker === "check" && "rounded border-2 border-[var(--color-border-highlight)]")}>
                        {marker === "num" ? i + 1 : null}
                    </span>
                    <Input ref={(el) => { if (el) refs.current.set(o.id, el); else refs.current.delete(o.id); }}
                        data-option-input
                        className={cn(inputCls, "min-w-0 flex-1 basis-40 border-transparent bg-transparent px-2 shadow-none hover:border-[var(--color-border)] focus-visible:border-[var(--color-border)]")}
                        value={o.label} placeholder={`${noun} ${i + 1}`} aria-label={`${noun} ${i + 1}`}
                        onChange={(e) => set(opts.map((x) => (x.id === o.id ? { ...x, label: e.target.value } : x)))}
                        onKeyDown={(e) => onKeyDown(e, i)}
                        onPaste={(e) => {
                            const lines = pastedLines(e.clipboardData.getData("text"));
                            if (lines.length < 2) return;
                            e.preventDefault();
                            const added = lines.map((label) => newOption(label));
                            // 빈 칸이면 그 자리를, 글이 있으면 그 뒤에
                            set(o.label.trim() ? [...opts.slice(0, i + 1), ...added, ...opts.slice(i + 1)]
                                : [...opts.slice(0, i), ...added, ...opts.slice(i + 1)]);
                            setFocusId(added[added.length - 1].id);
                        }} />
                    {ctx.branching && (
                        <select aria-label={`${name(o, i)} 고르면 갈 곳`} value={o.goto ?? ""}
                            onChange={(e) => set(opts.map((x) => (x.id === o.id ? { ...x, goto: e.target.value || null } : x)))}
                            className="h-9 max-w-[210px] shrink-0 rounded-md border border-violet-200 bg-violet-50 px-2 text-xs text-violet-800">
                            <option value="">→ {ctx.defaultGotoLabel ?? "다음 페이지"}</option>
                            {ctx.gotoTargets?.map((t) => <option key={t.id} value={t.id}>→ {t.label}</option>)}
                            <option value="submit">→ 바로 제출</option>
                            {o.goto && o.goto !== "submit" && !ctx.gotoTargets?.some((t) => t.id === o.goto) && (
                                <option value={o.goto}>→ 앞쪽 페이지 (뒤 페이지로 바꿔주세요)</option>
                            )}
                        </select>
                    )}
                    <Button type="button" variant="ghost" size="icon" className="h-10 w-10 shrink-0 text-[var(--color-text-muted)]"
                        aria-label={`${name(o, i)} 지우기`} onClick={() => remove(o.id)}>
                        <X className="h-4 w-4" />
                    </Button>
                </div>
            ))}
            {allowOther && q.config.allow_other && (
                <div className="flex items-center gap-2">
                    <span aria-hidden className={cn("h-5 w-5 shrink-0 border-2 border-[var(--color-border-highlight)]", marker === "radio" ? "rounded-full" : "rounded")} />
                    <span className="flex-1 px-2 text-base text-[var(--color-text-secondary)] sm:text-sm">기타 (응답자가 직접 입력)</span>
                    <Button type="button" variant="ghost" size="icon" className="h-10 w-10 shrink-0 text-[var(--color-text-muted)]" aria-label="기타 빼기"
                        onClick={() => onChange({ ...q, config: { ...q.config, allow_other: false } })}>
                        <X className="h-4 w-4" />
                    </Button>
                </div>
            )}
            <div className="flex flex-wrap items-center gap-x-1 text-sm">
                <Button type="button" variant="ghost" className="h-10 px-2 text-[var(--color-text-secondary)]" onClick={add}>
                    <Plus className="mr-1 h-4 w-4" />{noun} 추가
                </Button>
                {allowOther && !q.config.allow_other && (
                    <>
                        <span className="text-[var(--color-text-muted)]">또는</span>
                        <Button type="button" variant="ghost" className="h-10 px-2 text-[var(--color-accent)]"
                            onClick={() => onChange({ ...q, config: { ...q.config, allow_other: true } })}>
                            &apos;기타 (직접 입력)&apos; 추가
                        </Button>
                    </>
                )}
            </div>
        </div>
    );
}

/** 행·열 목록 편집 (표로 고르기) */
export function ItemsEditor({ items, onChange, noun }: {
    items: { id: string; label: string }[]; onChange: (v: { id: string; label: string }[]) => void; noun: string;
}) {
    return (
        <div className="space-y-2">
            <p className="text-sm font-medium">{noun}</p>
            {items.map((it, i) => (
                <div key={it.id} className="flex items-center gap-2">
                    <Input className={inputCls} value={it.label} placeholder={`${noun} ${i + 1}`}
                        onChange={(e) => onChange(items.map((x) => (x.id === it.id ? { ...x, label: e.target.value } : x)))} />
                    <Button type="button" variant="ghost" size="icon" className="h-11 w-11 shrink-0" aria-label={`${noun} 지우기`}
                        onClick={() => onChange(items.filter((x) => x.id !== it.id))}>
                        <X className="h-4 w-4" />
                    </Button>
                </div>
            ))}
            <Button type="button" variant="ghost" className="h-11"
                onClick={() => onChange([...items, { id: newId("o"), label: "" }])}>
                <Plus className="mr-1 h-4 w-4" />{noun} 추가
            </Button>
        </div>
    );
}

export function NoSettings() {
    return <p className="text-sm text-[var(--color-text-muted)]">추가로 정할 게 없어요.</p>;
}

// ── 결과 부품 ──────────────────────────────────────────────────────────────

/** 강조색을 p% 만 섞은 옅은 톤 — 막대·칸 색 농도 */
export const tint = (p: number) => `color-mix(in srgb, var(--color-accent) ${Math.round(p)}%, transparent)`;

const pct = (n: number, total: number) => Math.round((n / total) * 100);

/**
 * 가로 막대 목록. 1등 막대만 진한 강조색, 나머지는 옅은 톤, 0표는 막대 없이 흐린 글자.
 * 컴퓨터는 [라벨 | 막대 | 수 | %] 한 줄, 휴대폰은 라벨·수 아래에 막대.
 */
export function Bars({ rows, total }: { rows: { key: string; label: ReactNode; count: number; muted?: boolean }[]; total?: number }) {
    const max = Math.max(0, ...rows.map((r) => r.count));
    return (
        <ul className="max-w-[720px] space-y-3 sm:space-y-1">
            {rows.map((r) => {
                const lead = r.count > 0 && r.count === max, zero = r.count === 0;
                return (
                    <li key={r.key} className="grid grid-cols-[minmax(0,1fr)_auto_2.75rem] items-center gap-x-2 gap-y-1 text-sm sm:min-h-8 sm:grid-cols-[minmax(0,11rem)_minmax(0,1fr)_2.5rem_2.75rem] sm:gap-x-3">
                        <span className={cn("min-w-0 break-words", (r.muted || zero) && "text-[var(--color-text-muted)]", lead && "font-semibold")}>{r.label}</span>
                        <span aria-hidden className="order-last col-span-3 h-2.5 rounded bg-[var(--color-border-subtle)] sm:order-none sm:col-span-1 sm:h-3">
                            {!zero && <span className="block h-full rounded"
                                style={{ width: `${(r.count / max) * 100}%`, background: lead ? "var(--color-accent)" : tint(30) }} />}
                        </span>
                        <span className={cn("text-right tabular-nums", zero ? "text-[var(--color-text-muted)]" : lead && "font-semibold")}>{r.count}</span>
                        <span className="text-right tabular-nums text-[var(--color-text-secondary)]">{total && !zero ? `${pct(r.count, total)}%` : ""}</span>
                    </li>
                );
            })}
        </ul>
    );
}

/** 결론 한 줄 — "가장 많이 ○○ N명 (P%)", 동점이면 "○○·○○ 동점 N명" */
export function TopLine({ rows, total, noun = "개", note }: {
    rows: { name: string; count: number }[]; total?: number; noun?: string; note?: ReactNode;
}) {
    const max = Math.max(0, ...rows.map((r) => r.count));
    const tops = rows.filter((r) => r.count === max).map((r) => r.name);
    const who = tops.length > 3 ? `${tops.slice(0, 3).join("·")} 외 ${tops.length - 3}${noun}` : tops.join("·");
    return (
        <div className="space-y-0.5">
            {max > 0 && (
                <p className="flex flex-wrap items-baseline gap-x-2 text-base">
                    <span className="text-xs text-[var(--color-text-secondary)]">가장 많이</span>
                    <b className="min-w-0 break-words">{who}</b>
                    <span className="tabular-nums text-[var(--color-text-secondary)]">
                        {tops.length > 1 ? `동점 ${max}명` : `${max}명${total ? ` (${pct(max, total)}%)` : ""}`}
                    </span>
                </p>
            )}
            {note && <p className="text-xs text-[var(--color-text-muted)]">{note}</p>}
        </div>
    );
}

/** "N개 더 보기" 같은 펼치기 버튼 (높이 44px) */
export function MoreButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
    return (
        <button type="button" onClick={onClick}
            className="min-h-[44px] px-1 text-sm font-medium text-[var(--color-accent-hover)] hover:underline">
            {children}
        </button>
    );
}

export function NoResult() {
    return <p className="text-sm text-[var(--color-text-muted)]">아직 응답이 없어요.</p>;
}

/** 글 답을 txt 로 읽기 위한 입력 값 꺼내기 */
export const textOf = (v?: AnswerValue) => (v && "text" in v ? v.text : "");
