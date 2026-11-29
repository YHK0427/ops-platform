/* eslint-disable react-refresh/only-export-components -- 컴포넌트와 헬퍼를 한 파일에 둔다 (HMR 경고일 뿐) */
import { useMemo, useState } from "react";
import { Check, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import type { CountMode, PeopleConfig, PeopleSourceKind } from "@/types/survey";
import {
    Bars, ErrorText, NumField, NoResult, SelectField, ToggleRow, cfgSetter, inputCls, peopleNames,
    type AnswerProps, type EditorProps, type ResultProps,
} from "./common";

export const SOURCE_LABELS: [PeopleSourceKind, string][] = [
    ["COHORT", "이 기수 전체"],
    ["ATTENDEES", "세션 출석자"],
    ["SAME_TEAM", "같은 팀원"],
    ["STAFF", "운영진"],
    ["PICK", "직접 고르기"],
];

/** 사람 명단 설정 편집 — 사람 고르기와 순위 매기기(사람)가 같이 쓴다 */
export function PeopleConfigEditor({ cfg, onChange, withCount = true }: {
    cfg: PeopleConfig; onChange: (patch: Partial<PeopleConfig>) => void; withCount?: boolean;
}) {
    const needSession = cfg.source === "ATTENDEES" || cfg.source === "SAME_TEAM";
    return (
        <div className="space-y-1">
            <SelectField label="명단" value={cfg.source} options={SOURCE_LABELS} onChange={(source) => onChange({ source })} />
            {needSession && (
                <NumField label="세션 번호" value={cfg.session_id} min={1} onChange={(n) => onChange({ session_id: n })} />
            )}
            {withCount && (
                <>
                    <SelectField<CountMode> label="몇 명" value={cfg.count_mode ?? "EXACT"}
                        options={[["EXACT", "정확히"], ["MAX", "최대"], ["MIN", "최소"]]} onChange={(count_mode) => onChange({ count_mode })} />
                    <NumField label="인원" value={cfg.count ?? 1} min={1} onChange={(n) => onChange({ count: n ?? 1 })} />
                </>
            )}
            <ToggleRow label="본인은 고를 수 없게" checked={cfg.exclude_self !== false} onChange={(v) => onChange({ exclude_self: v })} />
        </div>
    );
}

export function Editor({ q, onChange }: EditorProps) {
    const set = cfgSetter(q, onChange);
    // source 가 비어 있는 채로 저장되지 않게 매번 같이 넣는다
    return <PeopleConfigEditor cfg={{ source: "COHORT", ...q.config } as PeopleConfig}
        onChange={(p) => set({ source: q.config.source ?? "COHORT", ...p })} />;
}

// ── 이름·초성 검색 ─────────────────────────────────────────────────────────

const CHO = "ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ";
const choseong = (s: string) =>
    [...s].map((c) => {
        const n = c.charCodeAt(0) - 0xac00;
        return n >= 0 && n < 11172 ? CHO[Math.floor(n / 588)] : c;
    }).join("");

/** 이름에 검색어가 들어 있거나, 검색어가 초성(ㄱㅅㅎ)이면 이름 초성에 들어 있으면 true */
export function matchName(name: string, query: string): boolean {
    const t = query.trim().toLowerCase();
    if (!t) return true;
    if (name.toLowerCase().includes(t)) return true;
    // "김ㅅ" 처럼 완성 글자 + 초성이 섞이면: 글자별로 완성 글자는 그대로, 초성은 초성끼리 비교
    if (!/[ㄱ-ㅎ]/.test(t)) return false;
    const n = [...name.toLowerCase()], qs = [...t];
    const eq = (c: string, x: string) => (/[ㄱ-ㅎ]/.test(x) ? choseong(c) === x : c === x);
    for (let i = 0; i + qs.length <= n.length; i++) {
        if (qs.every((x, j) => eq(n[i + j], x))) return true;
    }
    return false;
}

/** 고를 수 있는 최대 인원 — 최소(MIN)는 상한이 없다 */
export const peopleCap = (cfg: { count_mode?: CountMode; count?: number }): number | null =>
    cfg.count_mode === "MIN" ? null : (cfg.count ?? 1);

export function Answer({ q, value, onChange, candidates = [], error }: AnswerProps) {
    const [query, setQuery] = useState("");
    const ids = (value && "ids" in value ? value.ids : []) as number[];
    const cap = peopleCap(q.config);
    const full = cap !== null && ids.length >= cap;
    const byId = useMemo(() => new Map(candidates.map((c) => [c.id, c.name])), [candidates]);
    const shown = candidates.filter((c) => matchName(c.name, query));
    const set = (next: number[]) => onChange(next.length ? { ids: next } : undefined);
    const mode = { EXACT: "정확히", MAX: "최대", MIN: "최소" }[q.config.count_mode ?? "EXACT"];
    return (
        <div className="space-y-2">
            <p className="text-sm text-[var(--color-text-muted)]">
                {mode} {q.config.count ?? 1}명 · <span className="tabular-nums font-medium text-[var(--color-text)]">{ids.length}{cap !== null ? ` / ${cap}` : ""}</span>
            </p>
            {!!ids.length && (
                <ul className="flex flex-wrap gap-2" aria-label="고른 사람">
                    {ids.map((id) => (
                        <li key={id}>
                            <button type="button" onClick={() => set(ids.filter((x) => x !== id))}
                                className="inline-flex min-h-[44px] items-center gap-1 rounded-full bg-[var(--color-accent)] px-3 text-sm text-white"
                                aria-label={`${byId.get(id) ?? id} 빼기`}>
                                {byId.get(id) ?? id}<X className="h-4 w-4" />
                            </button>
                        </li>
                    ))}
                </ul>
            )}
            <Input className={inputCls} placeholder="이름 검색 (초성도 돼요)" value={query} onChange={(e) => setQuery(e.target.value)} />
            <ul className="max-h-72 space-y-1 overflow-y-auto">
                {shown.map((c) => {
                    const on = ids.includes(c.id);
                    return (
                        <li key={c.id}>
                            <button type="button" disabled={!on && full} aria-pressed={on}
                                onClick={() => set(on ? ids.filter((x) => x !== c.id) : [...ids, c.id])}
                                className={cn("flex min-h-[44px] w-full items-center justify-between rounded-md border px-3 text-left text-base disabled:cursor-not-allowed disabled:opacity-40 sm:text-sm",
                                    on ? "border-[var(--color-accent)]" : "border-[var(--color-border)]")}>
                                {c.name}{on && <Check className="h-4 w-4 text-[var(--color-accent)]" />}
                            </button>
                        </li>
                    );
                })}
                {!shown.length && <li className="py-3 text-center text-sm text-[var(--color-text-muted)]">{candidates.length ? "검색 결과가 없어요" : "고를 수 있는 사람이 없어요"}</li>}
            </ul>
            <ErrorText error={error} />
        </div>
    );
}

export function Result({ q, data, names }: ResultProps) {
    const nm = peopleNames(q, names);
    const rows = Object.entries(data?.counts ?? {}).map(([id, count]) => ({ key: id, label: nm[id] ?? id, count }))
        .sort((a, b) => b.count - a.count);
    if (!rows.length) return <NoResult />;
    return <Bars rows={rows} total={data?.n} />;
}
