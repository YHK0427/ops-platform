import { Star } from "lucide-react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { ErrorText, NoResult, NumField, cfgSetter, clampInt, inputCls, tint, type AnswerProps, type EditorProps, type ResultProps } from "./common";

export function Editor({ q, onChange }: EditorProps) {
    const set = cfgSetter(q, onChange);
    return (
        <div className="space-y-1">
            <NumField label="가장 낮은 점수" value={q.config.min ?? 1} min={0} max={1} onChange={(n) => set({ min: clampInt(n, 0, 1, 1) })} />
            <NumField label="가장 높은 점수 (10까지)" value={q.config.max ?? 5} min={2} max={10} onChange={(n) => set({ max: clampInt(n, 2, 10, 5) })} />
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

/** 점수·별점 공통 결과 — 큰 평균 + 점수별 세로 막대 (양 끝 문구는 축 아래) */
export function Result({ q, data }: ResultProps) {
    if (!data || !data.n) return <NoResult />;
    const stars = q.type === "stars";
    const lo = stars ? 1 : (q.config.min ?? 1), hi = q.config.max ?? 5;
    const cols = Array.from({ length: Math.max(0, hi - lo + 1) }, (_, i) => lo + i)
        .map((v) => ({ v, count: data.dist?.[String(v)] ?? 0 }));
    const max = Math.max(0, ...cols.map((c) => c.count));
    const ends = !stars && (q.config.min_label || q.config.max_label);
    return (
        <div className="max-w-md space-y-4">
            <p className="flex items-baseline gap-1.5">
                <span className="text-xs text-[var(--color-text-secondary)]">평균</span>
                {stars && <Star aria-hidden className="h-6 w-6 self-center fill-amber-400 text-amber-400" />}
                <span className="text-4xl font-bold leading-none tabular-nums">{data.avg != null ? data.avg.toFixed(1) : "-"}</span>
                <span className="text-sm text-[var(--color-text-muted)]">/ {hi}</span>
            </p>
            <div>
                <div className="flex h-28 items-end gap-1.5 border-b border-[var(--color-border)]">
                    {cols.map((c) => {
                        const lead = c.count > 0 && c.count === max;
                        return (
                            <div key={c.v} className="flex flex-1 flex-col items-center justify-end gap-1"
                                title={`${c.v}점 · ${c.count}명 (${Math.round((c.count / data.n) * 100)}%)`}>
                                <span className={cn("text-xs tabular-nums", c.count ? "text-[var(--color-text-secondary)]" : "text-[var(--color-text-muted)]",
                                    lead && "font-semibold text-[var(--color-text-primary)]")}>{c.count}</span>
                                {c.count > 0 && <span className="block w-full max-w-12 rounded-t"
                                    style={{ height: `${(c.count / max) * 80}px`, background: lead ? "var(--color-accent)" : tint(30) }} />}
                            </div>
                        );
                    })}
                </div>
                <div className="mt-1 flex gap-1.5">
                    {cols.map((c) => <span key={c.v} className="flex-1 text-center text-xs tabular-nums text-[var(--color-text-secondary)]">{c.v}</span>)}
                </div>
                {ends && (
                    <div className="mt-0.5 flex justify-between gap-4 text-xs text-[var(--color-text-muted)]">
                        <span>{q.config.min_label}</span><span className="text-right">{q.config.max_label}</span>
                    </div>
                )}
            </div>
        </div>
    );
}
