import { cn } from "@/lib/utils";
import {
    ErrorText, ItemsEditor, NoResult, ToggleRow, cfgSetter, tint,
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

/** 행×열 표 — 칸마다 사람 수, 많을수록 진한 칸, 행마다 가장 많은 칸은 굵게. 좁으면 표만 가로로 밀고 첫 열은 고정 */
export function Result({ q, data }: ResultProps) {
    if (!data || !data.n) return <NoResult />;
    const rows = q.config.rows ?? [], cols = q.config.cols ?? [];
    const at = (r: string, c: string) => data.grid?.[r]?.[c] ?? 0;
    const max = Math.max(1, ...rows.flatMap((r) => cols.map((c) => at(r.id, c.id))));
    return (
        <div className="max-w-[720px] overflow-x-auto">
            <table className="w-full border-separate border-spacing-1 text-sm">
                <thead>
                    <tr>
                        <th className="sticky left-0 z-10 bg-white" />
                        {cols.map((c) => (
                            <th key={c.id} scope="col" className="min-w-14 px-1 pb-1 text-center text-xs font-normal text-[var(--color-text-secondary)]">{c.label}</th>
                        ))}
                    </tr>
                </thead>
                <tbody>
                    {rows.map((r) => {
                        const rowMax = Math.max(0, ...cols.map((c) => at(r.id, c.id)));
                        return (
                            <tr key={r.id}>
                                <th scope="row" className="sticky left-0 z-10 max-w-36 break-words bg-white py-1 pr-2 text-left font-medium">{r.label}</th>
                                {cols.map((c) => {
                                    const n = at(r.id, c.id);
                                    return (
                                        <td key={c.id} title={`${r.label} · ${c.label}: ${n}명`}
                                            className={cn("h-11 min-w-14 rounded text-center tabular-nums",
                                                n === 0 ? "bg-[var(--color-muted)] text-[var(--color-text-muted)]" : n === rowMax && "font-bold")}
                                            style={n ? { background: tint(12 + (58 * n) / max) } : undefined}>
                                            {n}
                                        </td>
                                    );
                                })}
                            </tr>
                        );
                    })}
                </tbody>
            </table>
        </div>
    );
}
