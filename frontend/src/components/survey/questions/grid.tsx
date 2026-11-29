import { cn } from "@/lib/utils";
import {
    Bars, ErrorText, ItemsEditor, NoResult, ToggleRow, cfgSetter,
    type AnswerProps, type EditorProps, type ResultProps,
} from "./common";

export function Editor({ q, onChange }: EditorProps) {
    const set = cfgSetter(q, onChange);
    return (
        <div className="space-y-3">
            <ItemsEditor noun="행" items={q.config.rows ?? []} onChange={(rows) => set({ rows })} />
            <ItemsEditor noun="열" items={q.config.cols ?? []} onChange={(cols) => set({ cols })} />
            <ToggleRow label="모든 행에 답해야 해요" checked={!!q.config.row_required} onChange={(v) => set({ row_required: v })} />
            <ToggleRow label="한 행에서 여러 개 고르기" checked={!!q.config.multi_per_row} onChange={(v) => set({ multi_per_row: v })} />
        </div>
    );
}

// 휴대폰 폭에서는 표가 좁아서, 행마다 카드로 쌓고 열을 눌러 고르는 모양으로 보여준다.
export function Answer({ q, value, onChange, error }: AnswerProps) {
    const rows = q.config.rows ?? [], cols = q.config.cols ?? [];
    const multi = !!q.config.multi_per_row;
    const cur = (value && "rows" in value ? value.rows : {}) as Record<string, string[]>;
    const set = (r: string, next: string[]) => {
        const all = { ...cur, [r]: next };
        if (!next.length) delete all[r];
        onChange(Object.keys(all).length ? { rows: all } : undefined);
    };
    return (
        <div className="space-y-3">
            {rows.map((r) => {
                const sel = cur[r.id] ?? [];
                return (
                    <fieldset key={r.id} className="rounded-md border border-[var(--color-border)] p-3">
                        <legend className="px-1 text-sm font-medium">{r.label}</legend>
                        <div className="flex flex-wrap gap-2">
                            {cols.map((c) => {
                                const on = sel.includes(c.id);
                                return (
                                    <button key={c.id} type="button" aria-pressed={on}
                                        onClick={() => set(r.id, multi ? (on ? sel.filter((x) => x !== c.id) : [...sel, c.id]) : (on ? [] : [c.id]))}
                                        className={cn("min-h-[44px] rounded-md border px-3 text-base sm:text-sm",
                                            on ? "border-[var(--color-accent)] bg-[var(--color-accent)] text-white" : "border-[var(--color-border)]")}>
                                        {c.label}
                                    </button>
                                );
                            })}
                        </div>
                    </fieldset>
                );
            })}
            <ErrorText error={error} />
        </div>
    );
}

export function Result({ q, data }: ResultProps) {
    if (!data || !data.n) return <NoResult />;
    const colLabel = new Map((q.config.cols ?? []).map((c) => [c.id, c.label]));
    return (
        <div className="space-y-4">
            {(q.config.rows ?? []).map((r) => (
                <div key={r.id}>
                    <p className="mb-1 text-sm font-medium">{r.label}</p>
                    <Bars rows={(q.config.cols ?? []).map((c) => ({ key: c.id, label: colLabel.get(c.id) ?? c.id, count: data.grid?.[r.id]?.[c.id] ?? 0 }))} />
                </div>
            ))}
        </div>
    );
}
