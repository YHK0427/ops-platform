import { useId } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import {
    ErrorText, NumField, OptionsEditor, SelectField, ToggleRow, cfgSetter, inputCls, liveOptions, rowCls,
    type AnswerProps, type EditorProps,
} from "./common";
export { Result } from "./single";

type Limit = "none" | "exact" | "range";

export function Editor({ q, onChange }: EditorProps) {
    const set = cfgSetter(q, onChange);
    const c = q.config;
    const mode: Limit = c.exact != null ? "exact" : c.min != null || c.max != null ? "range" : "none";
    return (
        <div className="space-y-2">
            <OptionsEditor q={q} onChange={onChange} allowOther />
            <ToggleRow label="선택지 순서 섞어서 보여주기" checked={!!c.shuffle} onChange={(v) => set({ shuffle: v })} />
            <SelectField<Limit> label="고르는 개수" value={mode}
                options={[["none", "제한 없음"], ["exact", "정확히 몇 개"], ["range", "최소·최대"]]}
                onChange={(m) => set(m === "exact" ? { exact: c.exact ?? 2, min: null, max: null }
                    : m === "range" ? { exact: null, min: c.min ?? 1, max: c.max ?? null } : { exact: null, min: null, max: null })} />
            {mode === "exact" && <NumField label="정확히" value={c.exact} min={1} onChange={(n) => set({ exact: n })} />}
            {mode === "range" && (
                <>
                    <NumField label="최소" value={c.min} min={1} placeholder="없음" onChange={(n) => set({ min: n })} />
                    <NumField label="최대" value={c.max} min={1} placeholder="없음" onChange={(n) => set({ max: n })} />
                </>
            )}
        </div>
    );
}

export function Answer({ q, value, onChange, error }: AnswerProps) {
    const uid = useId();
    const cfg = q.config;
    const v = (value ?? { options: [] }) as { options: string[]; other?: string };
    const otherOn = v.other !== undefined;
    const count = v.options.length + (v.other?.trim() ? 1 : 0);
    const cap = cfg.exact ?? cfg.max ?? null;
    const full = cap !== null && count >= cap;
    const commit = (next: { options: string[]; other?: string }) =>
        onChange(next.options.length || next.other !== undefined ? next : undefined);
    const toggle = (id: string, on: boolean) =>
        commit({ ...v, options: on ? [...v.options, id] : v.options.filter((x) => x !== id) });
    const hint = cfg.exact != null ? `${cfg.exact}개를 골라주세요`
        : [cfg.min != null && `최소 ${cfg.min}개`, cfg.max != null && `최대 ${cfg.max}개`].filter(Boolean).join(" · ");
    return (
        <div className="space-y-2">
            {hint && <p className="text-sm text-[var(--color-text-muted)]">{hint} ({count}개 선택)</p>}
            {liveOptions(q).map((o) => {
                const on = v.options.includes(o.id);
                return (
                    <label key={o.id} htmlFor={`${uid}${o.id}`} className={rowCls}>
                        <Checkbox id={`${uid}${o.id}`} checked={on} disabled={!on && full}
                            onCheckedChange={(c) => toggle(o.id, c === true)} />
                        <span className="min-w-0 break-words">{o.label}</span>
                    </label>
                );
            })}
            {cfg.allow_other && (
                <>
                    <label htmlFor={`${uid}other`} className={rowCls}>
                        <Checkbox id={`${uid}other`} checked={otherOn} disabled={!otherOn && full}
                            onCheckedChange={(c) => commit(c === true ? { ...v, other: "" } : { options: v.options })} />
                        <span>기타</span>
                    </label>
                    {otherOn && (
                        <Input className={inputCls} placeholder="직접 입력" value={v.other ?? ""} autoFocus
                            onChange={(e) => commit({ ...v, other: e.target.value })} />
                    )}
                </>
            )}
            <ErrorText error={error} />
        </div>
    );
}
