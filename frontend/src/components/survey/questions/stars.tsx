import { Star } from "lucide-react";
import { cn } from "@/lib/utils";
import { ErrorText, NumField, cfgSetter, clampInt, type AnswerProps, type EditorProps } from "./common";
export { Result } from "./scale";

export function Editor({ q, onChange }: EditorProps) {
    const set = cfgSetter(q, onChange);
    return <NumField label="별 개수 (10개까지)" value={q.config.max ?? 5} min={2} max={10} onChange={(n) => set({ max: clampInt(n, 2, 10, 5) })} />;
}

export function Answer({ q, value, onChange, error }: AnswerProps) {
    const max = q.config.max ?? 5;
    const cur = value && "value" in value ? value.value : 0;
    return (
        <div>
            <div role="radiogroup" aria-label={q.title} className="flex flex-wrap">
                {Array.from({ length: max }, (_, i) => i + 1).map((n) => (
                    <button key={n} type="button" role="radio" aria-checked={cur === n} aria-label={`${n}점`}
                        onClick={() => onChange(cur === n ? undefined : { value: n })}
                        className="flex h-11 w-11 items-center justify-center">
                        <Star className={cn("h-7 w-7", n <= cur ? "fill-amber-400 text-amber-400" : "text-[var(--color-border)]")} />
                    </button>
                ))}
            </div>
            <ErrorText error={error} />
        </div>
    );
}
