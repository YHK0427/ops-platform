import { useId } from "react";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
    Bars, ClearButton, ErrorText, OptionsEditor, ToggleRow, cfgSetter, inputCls, liveOptions, rowCls,
    type AnswerProps, type EditorProps, type ResultProps,
} from "./common";

const OTHER = "__other__";

export function Editor({ q, onChange }: EditorProps) {
    const set = cfgSetter(q, onChange);
    return (
        <div className="space-y-2">
            <OptionsEditor q={q} onChange={onChange} />
            <ToggleRow label="기타 직접 입력 칸 넣기" checked={!!q.config.allow_other} onChange={(v) => set({ allow_other: v })} />
            <ToggleRow label="선택지 순서 섞어서 보여주기" checked={!!q.config.shuffle} onChange={(v) => set({ shuffle: v })} />
        </div>
    );
}

export function Answer({ q, value, onChange, error }: AnswerProps) {
    const uid = useId();
    const v = value as { option?: string; other?: string } | undefined;
    const otherOn = v?.other !== undefined;
    return (
        <div>
            <RadioGroup value={v?.option ?? (otherOn ? OTHER : "")}
                onValueChange={(x) => onChange(x === OTHER ? { other: "" } : { option: x })}>
                {liveOptions(q).map((o) => (
                    <label key={o.id} htmlFor={`${uid}${o.id}`} className={rowCls}>
                        <RadioGroupItem id={`${uid}${o.id}`} value={o.id} />
                        <span className="min-w-0 break-words">{o.label}</span>
                    </label>
                ))}
                {q.config.allow_other && (
                    <label htmlFor={`${uid}other`} className={rowCls}>
                        <RadioGroupItem id={`${uid}other`} value={OTHER} />
                        <span>기타</span>
                    </label>
                )}
            </RadioGroup>
            {otherOn && (
                <Input className={`${inputCls} mt-2`} placeholder="직접 입력" value={v?.other ?? ""} autoFocus
                    onChange={(e) => onChange({ other: e.target.value })} />
            )}
            {v && <ClearButton onClick={() => onChange(undefined)} />}
            <ErrorText error={error} />
        </div>
    );
}

/** 하나 고르기·목록에서 고르기·여러 개 고르기 공통 결과 — 선택지별 막대 + 기타 */
export function Result({ data }: ResultProps) {
    if (!data || !data.n) return <p className="text-sm text-[var(--color-text-muted)]">아직 응답이 없어요.</p>;
    return (
        <div className="space-y-3">
            <Bars total={data.n} rows={(data.options ?? []).map((o) => ({
                key: o.id, label: o.deleted ? `${o.label} (지운 선택지)` : o.label, count: o.count, muted: o.deleted,
            }))} />
            {!!data.other?.length && (
                <div>
                    <p className="text-sm font-medium">기타 답</p>
                    <ul className="mt-1 list-disc pl-5 text-sm">{data.other.map((t, i) => <li key={i} className="break-words">{t}</li>)}</ul>
                </div>
            )}
        </div>
    );
}
