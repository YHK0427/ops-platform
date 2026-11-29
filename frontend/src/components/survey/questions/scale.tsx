import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { Bars, ErrorText, NoResult, NumField, cfgSetter, inputCls, type AnswerProps, type EditorProps, type ResultProps } from "./common";

export function Editor({ q, onChange }: EditorProps) {
    const set = cfgSetter(q, onChange);
    return (
        <div className="space-y-1">
            <NumField label="가장 낮은 점수" value={q.config.min ?? 1} min={0} max={1} onChange={(n) => set({ min: n ?? 1 })} />
            <NumField label="가장 높은 점수" value={q.config.max ?? 5} min={2} max={10} onChange={(n) => set({ max: n ?? 5 })} />
            <Input className={inputCls} placeholder="낮은 쪽 문구 (예: 별로)" value={q.config.min_label ?? ""} onChange={(e) => set({ min_label: e.target.value })} />
            <Input className={inputCls} placeholder="높은 쪽 문구 (예: 최고)" value={q.config.max_label ?? ""} onChange={(e) => set({ max_label: e.target.value })} />
        </div>
    );
}

export function Answer({ q, value, onChange, error }: AnswerProps) {
    const lo = q.config.min ?? 1, hi = q.config.max ?? 5;
    const cur = value && "value" in value ? value.value : null;
    const nums = Array.from({ length: Math.max(0, hi - lo + 1) }, (_, i) => lo + i);
    return (
        <div>
            <div role="radiogroup" aria-label={q.title} className="flex flex-wrap gap-2">
                {nums.map((n) => (
                    <button key={n} type="button" role="radio" aria-checked={cur === n}
                        onClick={() => onChange(cur === n ? undefined : { value: n })}
                        className={cn("h-11 min-w-[44px] flex-1 rounded-md border px-3 text-base font-medium tabular-nums",
                            cur === n ? "border-[var(--color-accent)] bg-[var(--color-accent)] text-white" : "border-[var(--color-border)]")}>
                        {n}
                    </button>
                ))}
            </div>
            {(q.config.min_label || q.config.max_label) && (
                <div className="mt-1 flex justify-between text-xs text-[var(--color-text-muted)]">
                    <span>{q.config.min_label}</span><span>{q.config.max_label}</span>
                </div>
            )}
            <ErrorText error={error} />
        </div>
    );
}

/** 점수·별점 공통 결과 — 평균 + 점수별 인원 */
export function Result({ q, data }: ResultProps) {
    if (!data || !data.n) return <NoResult />;
    const lo = q.type === "stars" ? 1 : (q.config.min ?? 1), hi = q.config.max ?? 5;
    const rows = Array.from({ length: Math.max(0, hi - lo + 1) }, (_, i) => String(lo + i))
        .map((k) => ({ key: k, label: q.type === "stars" ? `${k}점` : k, count: data.dist?.[k] ?? 0 }));
    return (
        <div className="space-y-2">
            <p className="text-sm">평균 <span className="text-lg font-semibold tabular-nums">{data.avg ?? "-"}</span> · 응답 {data.n}명</p>
            <Bars rows={rows} total={data.n} />
        </div>
    );
}
