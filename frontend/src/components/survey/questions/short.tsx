import { Input } from "@/components/ui/input";
import type { TextValidate } from "@/types/survey";
import {
    ErrorText, NoResult, NumField, SelectField, cfgSetter, inputCls, textOf,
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

/** 글 답 모아보기 (짧은 글·긴 글·이름 공통) */
export function Result({ data }: ResultProps) {
    const list = data?.answers ?? [];
    if (!list.length) return <NoResult />;
    return (
        <ul className="max-h-80 space-y-1 overflow-y-auto">
            {list.map((t, i) => (
                <li key={i} className="whitespace-pre-wrap break-words rounded-md border border-[var(--color-border)] px-3 py-2 text-sm">{t}</li>
            ))}
        </ul>
    );
}
