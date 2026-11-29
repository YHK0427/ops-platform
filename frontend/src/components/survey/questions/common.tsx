/* eslint-disable react-refresh/only-export-components -- 컴포넌트와 헬퍼를 한 파일에 둔다 (HMR 경고일 뿐) */
import { createContext, useId, type ReactNode } from "react";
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
    "flex min-h-[44px] w-full cursor-pointer items-center gap-3 rounded-md border border-[var(--color-border)] px-3 py-2 text-left text-base sm:text-sm has-[[data-state=checked]]:border-[var(--color-accent)] has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-50";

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

/** 선택지 목록 편집 — 줄마다 글 칸 + 지우기, 아래 "선택지 추가". 여러 줄 붙여넣으면 줄마다 선택지가 된다. */
export function OptionsEditor({ q, onChange, noun = "선택지" }: EditorProps & { noun?: string }) {
    const opts = q.config.options ?? [];
    const set = (options: SurveyOption[]) => onChange({ ...q, config: { ...q.config, options } });
    const add = (label = "") => set([...opts, { id: newId("o"), label, goto: null, deleted: false }]);
    return (
        <div className="space-y-2">
            {opts.map((o, i) => (
                <div key={o.id} className="flex items-center gap-2">
                    <Input className={inputCls} value={o.label} placeholder={`${noun} ${i + 1}`}
                        onChange={(e) => set(opts.map((x) => (x.id === o.id ? { ...x, label: e.target.value } : x)))}
                        onPaste={(e) => {
                            const lines = e.clipboardData.getData("text").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
                            if (lines.length < 2) return;
                            e.preventDefault();
                            set([...opts.slice(0, i), ...lines.map((label) => ({ id: newId("o"), label, goto: null, deleted: false })),
                                ...opts.slice(i + 1)]);
                        }} />
                    <Button type="button" variant="ghost" size="icon" className="h-11 w-11 shrink-0" aria-label={`${noun} 지우기`}
                        onClick={() => set(opts.filter((x) => x.id !== o.id))}>
                        <X className="h-4 w-4" />
                    </Button>
                </div>
            ))}
            <Button type="button" variant="ghost" className="h-11" onClick={() => add()}>
                <Plus className="mr-1 h-4 w-4" />{noun} 추가
            </Button>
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

/** 가로 막대 목록 */
export function Bars({ rows, total }: { rows: { key: string; label: ReactNode; count: number; muted?: boolean }[]; total?: number }) {
    const max = Math.max(1, ...rows.map((r) => r.count));
    return (
        <ul className="space-y-1.5">
            {rows.map((r) => (
                <li key={r.key} className="text-sm">
                    <div className="flex justify-between gap-2">
                        <span className={cn("min-w-0 break-words", r.muted && "text-[var(--color-text-muted)]")}>{r.label}</span>
                        <span className="shrink-0 tabular-nums">
                            {r.count}{total ? ` (${Math.round((r.count / total) * 100)}%)` : ""}
                        </span>
                    </div>
                    <div className="mt-0.5 h-2 rounded bg-[var(--color-border)]">
                        <div className="h-2 rounded bg-[var(--color-accent)]" style={{ width: `${(r.count / max) * 100}%` }} />
                    </div>
                </li>
            ))}
        </ul>
    );
}

export function NoResult() {
    return <p className="text-sm text-[var(--color-text-muted)]">아직 응답이 없어요.</p>;
}

/** 글 답을 txt 로 읽기 위한 입력 값 꺼내기 */
export const textOf = (v?: AnswerValue) => (v && "text" in v ? v.text : "");
