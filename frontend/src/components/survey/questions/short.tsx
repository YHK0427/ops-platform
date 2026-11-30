import { useMemo, useState } from "react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import type { TextValidate } from "@/types/survey";
import {
    ErrorText, MoreButton, NoResult, NumField, SelectField, cfgSetter, inputCls, textOf,
    type AnswerProps, type EditorProps, type ResultProps,
} from "./common";

type Kind = "" | "phone" | "email" | "number";

export function Editor({ q, onChange }: EditorProps) {
    const set = cfgSetter(q, onChange);
    const v: TextValidate = q.config.validate ?? {};
    const patch = (p: TextValidate) => set({ validate: { ...v, ...p } });
    const num = v.kind === "number";
    return (
        <div className="space-y-1">
            <SelectField<Kind> label="답 검사" value={(v.kind ?? "") as Kind}
                options={[["", "없음"], ["number", "숫자"], ["phone", "전화번호"], ["email", "이메일"]]}
                onChange={(k) => set({ validate: k ? { kind: k, min: null, max: null, pattern: null } : null })} />
            {(num || !v.kind) && (
                <>
                    <NumField label={num ? "최솟값" : "최소 글자 수"} value={v.min} onChange={(n) => patch({ min: n })} />
                    <NumField label={num ? "최댓값" : "최대 글자 수"} value={v.max} onChange={(n) => patch({ max: n })} />
                </>
            )}
        </div>
    );
}

/** 짧은 글·이름 공통 입력 — 답 검사 종류에 맞는 키보드가 뜬다 */
export function Answer({ q, value, onChange, error }: AnswerProps) {
    const kind = q.config.validate?.kind;
    const t = textOf(value);
    return (
        <div>
            <Input className={inputCls} aria-label={q.title} value={t}
                type={kind === "email" ? "email" : kind === "phone" ? "tel" : "text"}
                inputMode={kind === "number" ? "decimal" : undefined}
                autoComplete={q.type === "name" ? "name" : "off"}
                maxLength={q.config.validate?.kind ? undefined : (q.config.validate?.max ?? undefined)}
                onChange={(e) => onChange(e.target.value === "" ? undefined : { text: e.target.value })} />
            <ErrorText error={error} />
        </div>
    );
}

const FIRST = 5;

/** 글 답 하나 — 3줄 넘으면 접어 두고 눌러서 펼친다 */
function TextItem({ text, n }: { text: string; n: number }) {
    const [open, setOpen] = useState(false);
    // ponytail: 줄 수·글자 수로 어림한다 — 정확히 하려면 그려진 높이를 재야 한다
    const long = text.split("\n").length > 3 || text.length > 90;
    const times = n > 1 && (
        <span className="h-fit shrink-0 rounded bg-[var(--color-muted)] px-1.5 py-0.5 text-xs font-semibold tabular-nums text-[var(--color-text-secondary)]">×{n}</span>
    );
    const body = (
        <span className="min-w-0 flex-1">
            <span className={cn("block whitespace-pre-wrap break-words", long && !open && "line-clamp-3")}>{text}</span>
            {long && <span className="mt-0.5 block text-xs text-[var(--color-text-muted)]">{open ? "접기" : "더 보기"}</span>}
        </span>
    );
    const cls = "flex w-full gap-2 px-3 py-2 text-left text-sm";
    return (
        <li className="rounded-md border border-[var(--color-border)]">
            {long ? <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className={cls}>{body}{times}</button>
                : <div className={cls}>{body}{times}</div>}
        </li>
    );
}

/** 글 답 목록 — 같은 답(앞뒤 빈칸 무시)을 묶어 많이 나온 순, 처음 5개만, 답이 많으면 찾기 */
export function TextList({ answers }: { answers: string[] }) {
    const [query, setQuery] = useState("");
    const [all, setAll] = useState(false);
    const groups = useMemo(() => {
        const m = new Map<string, number>();
        for (const a of answers) {
            const t = a.trim();
            if (t) m.set(t, (m.get(t) ?? 0) + 1);
        }
        return [...m].sort((a, b) => b[1] - a[1]); // 같은 수면 먼저 들어온 답이 앞 (Map 순서 + 안정 정렬)
    }, [answers]);
    const k = query.trim().toLowerCase();
    const hits = k ? groups.filter(([t]) => t.toLowerCase().includes(k)) : groups;
    const shown = all || k ? hits : hits.slice(0, FIRST);
    return (
        <div className="max-w-[720px] space-y-2">
            <p className="text-xs text-[var(--color-text-secondary)]">
                답 {answers.length}개{groups.length < answers.length ? ` · 서로 다른 답 ${groups.length}개` : ""}
            </p>
            {groups.length > 8 && (
                <Input type="search" className={cn(inputCls, "max-w-xs sm:h-9")} placeholder="답 안에서 찾기" aria-label="답 안에서 찾기"
                    value={query} onChange={(e) => setQuery(e.target.value)} />
            )}
            {shown.length ? (
                <ul className="space-y-1">{shown.map(([t, n]) => <TextItem key={t} text={t} n={n} />)}</ul>
            ) : <p className="text-sm text-[var(--color-text-muted)]">찾는 답이 없어요.</p>}
            {!k && hits.length > FIRST && (
                <MoreButton onClick={() => setAll(!all)}>{all ? "접기" : `${hits.length - FIRST}개 더 보기`}</MoreButton>
            )}
        </div>
    );
}

/** 글 답 모아보기 (짧은 글·긴 글·이름 공통) */
export function Result({ data }: ResultProps) {
    const list = data?.answers ?? [];
    if (!list.length) return <NoResult />;
    return <TextList answers={list} />;
}
