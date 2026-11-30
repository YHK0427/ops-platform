/* eslint-disable react-refresh/only-export-components -- 컴포넌트와 헬퍼를 한 파일에 둔다 (HMR 경고일 뿐) */
import { useMemo, useState } from "react";
import { Check, Minus, Plus, X } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { useMembers } from "@/hooks/useMembers";
import { useQuery } from "@tanstack/react-query";
import api from "@/lib/api";
import { useSessions } from "@/hooks/useSessions";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import type { CountMode, PeopleConfig, PeopleSourceKind } from "@/types/survey";
import {
    Bars, ErrorText, MoreButton, NoResult, ToggleRow, TopLine, cfgSetter, inputCls, peopleNames,
    type AnswerProps, type EditorProps, type ResultProps,
} from "./common";

export const SOURCE_LABELS: [PeopleSourceKind, string][] = [
    ["COHORT", "기수 전체"],
    ["ATTENDEES", "세션 출석자"],
    ["SAME_TEAM", "같은 팀원 (세션·팀빌딩)"],
    ["STAFF", "운영진"],
    ["PICK", "직접 고른 사람"],
];

const selCls = "h-11 rounded-md border border-input bg-background px-2 text-base font-semibold sm:h-10 sm:text-sm";

/** − N + */
export function Stepper({ value, onChange, min = 1, max = 99, label }: {
    value: number; onChange: (n: number) => void; min?: number; max?: number; label: string;
}) {
    return (
        <span className="inline-flex items-center overflow-hidden rounded-md border border-input bg-background">
            <button type="button" aria-label={`${label} 줄이기`} disabled={value <= min} onClick={() => onChange(value - 1)}
                className="flex h-11 w-10 items-center justify-center disabled:opacity-30 sm:h-10"><Minus className="h-4 w-4" /></button>
            <span aria-live="polite" className="w-8 text-center font-bold tabular-nums">{value}</span>
            <button type="button" aria-label={`${label} 늘리기`} disabled={value >= max} onClick={() => onChange(value + 1)}
                className="flex h-11 w-10 items-center justify-center disabled:opacity-30 sm:h-10"><Plus className="h-4 w-4" /></button>
        </span>
    );
}

/** 기수원 체크 목록 — 직접 고르기·명단에서 빼기 */
export function MemberChecklist({ checked, onToggle, onAll, label }: {
    checked: (id: number) => boolean; onToggle: (id: number, on: boolean) => void; onAll?: (on: boolean) => void; label: string;
}) {
    const { data: members = [] } = useMembers();
    const [query, setQuery] = useState("");
    const shown = members.filter((m) => matchName(m.name, query));
    return (
        <div className="rounded-md border border-[var(--color-border)] p-2">
            <div className="flex items-center gap-2">
                <Input className={cn(inputCls, "flex-1")} placeholder="이름 검색 (초성도 돼요)" aria-label={`${label} 이름 검색`}
                    value={query} onChange={(e) => setQuery(e.target.value)} />
                {onAll && (
                    <>
                        <button type="button" className="h-10 px-2 text-sm text-[var(--color-text-secondary)]" onClick={() => onAll(true)}>모두</button>
                        <button type="button" className="h-10 px-2 text-sm text-[var(--color-text-secondary)]" onClick={() => onAll(false)}>비우기</button>
                    </>
                )}
            </div>
            <ul className="mt-1 grid max-h-56 grid-cols-2 gap-x-2 overflow-y-auto sm:grid-cols-3" aria-label={label}>
                {shown.map((m) => (
                    <li key={m.id}>
                        <label className="flex min-h-[40px] cursor-pointer items-center gap-2 rounded px-1 text-base hover:bg-[var(--color-hover)] sm:text-sm">
                            <Checkbox checked={checked(m.id)} onCheckedChange={(c) => onToggle(m.id, c === true)} />
                            <span className="truncate">{m.name}</span>
                        </label>
                    </li>
                ))}
                {!shown.length && <li className="col-span-full py-3 text-center text-sm text-[var(--color-text-muted)]">{members.length ? "검색 결과가 없어요" : "기수원이 없어요"}</li>}
            </ul>
        </div>
    );
}

const md = (d: string) => { const [, m, day] = d.split("-"); return `${Number(m)}/${Number(day)}`; };

interface BoardLite { id: number; name: string; data: { assignment?: Record<string, unknown> } }
/** 보드에서 조에 들어간 기수원 수 (운영진 "u…"·대기 "pool" 제외 — 서버 board_teams 와 같은 기준) */
const assignedCount = (d: BoardLite["data"]) =>
    Object.entries(d?.assignment ?? {}).filter(([k, v]) => /^m\d+$/.test(k) && typeof v === "number" && v >= 1).length;

/** 사람 명단 설정 편집 — 사람 고르기와 순위 매기기(사람)가 같이 쓴다. "[명단] 중에서 [정확히] [− 2 +]명 고르기" */
export function PeopleConfigEditor({ cfg, onChange, withCount = true }: {
    cfg: PeopleConfig; onChange: (patch: Partial<PeopleConfig>) => void; withCount?: boolean;
}) {
    const { data: sessions = [] } = useSessions();
    // 같은 팀원 — 팀빌딩 보드도 고를 수 있게 (세션을 아직 안 만들었을 때)
    const { data: boards = [] } = useQuery<BoardLite[]>({
        queryKey: ["tb-boards"], enabled: cfg.source === "SAME_TEAM",
        queryFn: async () => (await api.get("/team-building/boards")).data,
    });
    const { data: members = [], isSuccess: membersReady } = useMembers();
    const [showExclude, setShowExclude] = useState(false);
    const sessOpts = sessions.filter((s) => cfg.source !== "SAME_TEAM" || s.type === "TEAM")
        .sort((a, b) => b.date.localeCompare(a.date));
    const exclude = new Set(cfg.exclude_ids ?? []);
    const pick = new Set(cfg.pick_ids ?? []);
    const count = cfg.count ?? 1;
    const pool = !membersReady ? null : cfg.source === "COHORT" ? members.filter((m) => !exclude.has(m.id)).length
        : cfg.source === "PICK" ? pick.size : null;
    const usable = pool === null ? null : Math.max(0, pool - (cfg.exclude_self !== false ? 1 : 0));
    const short = withCount && usable !== null && cfg.count_mode !== "MAX" && usable < count;
    return (
        <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2 text-base sm:text-sm">
                <select aria-label="누구 중에서" value={cfg.source} className={selCls}
                    onChange={(e) => {
                        const source = e.target.value as PeopleSourceKind;
                        const keepSession = source === "ATTENDEES" || source === "SAME_TEAM";
                        onChange({ source, session_id: keepSession ? cfg.session_id ?? null : null, board_id: source === "SAME_TEAM" ? cfg.board_id ?? null : null });
                    }}>
                    {SOURCE_LABELS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
                <span>중에서</span>
                {withCount && (
                    <>
                        <select aria-label="몇 명 방식" value={cfg.count_mode ?? "EXACT"} className={cn(selCls, "font-normal")}
                            onChange={(e) => onChange({ count_mode: e.target.value as CountMode })}>
                            <option value="EXACT">정확히</option><option value="MAX">최대</option><option value="MIN">최소</option>
                        </select>
                        <Stepper label="고를 인원" value={count} onChange={(n) => onChange({ count: n })} />
                        <span>명 고르기</span>
                    </>
                )}
            </div>
            {cfg.source === "SAME_TEAM" && (
                <label className="flex flex-wrap items-center gap-2 text-base sm:text-sm">
                    <span>팀을 가져올 곳</span>
                    <select aria-label="팀을 가져올 곳" value={cfg.board_id ? `b:${cfg.board_id}` : cfg.session_id ? `s:${cfg.session_id}` : ""}
                        className={cn(selCls, "min-w-0 max-w-full font-normal", !cfg.board_id && !cfg.session_id && "border-amber-400")}
                        onChange={(e) => {
                            const [k, id] = e.target.value.split(":");
                            onChange({ session_id: k === "s" ? Number(id) : null, board_id: k === "b" ? Number(id) : null });
                        }}>
                        <option value="">세션이나 팀빌딩을 고르세요</option>
                        {!!sessOpts.length && (
                            <optgroup label="세션 팀">
                                {sessOpts.map((s) => <option key={s.id} value={`s:${s.id}`}>{s.title} · {md(s.date)}</option>)}
                            </optgroup>
                        )}
                        {!!boards.length && (
                            <optgroup label="팀빌딩 (세션 만들기 전)">
                                {boards.map((b) => <option key={b.id} value={`b:${b.id}`}>{b.name} · {assignedCount(b.data)}명 배정</option>)}
                            </optgroup>
                        )}
                    </select>
                    {!sessOpts.length && !boards.length && <span className="text-sm text-amber-700">팀 세션도 팀빌딩도 아직 없어요</span>}
                </label>
            )}
            {cfg.source === "ATTENDEES" && (
                <label className="flex flex-wrap items-center gap-2 text-base sm:text-sm">
                    <span>출석을 볼 세션</span>
                    <select value={cfg.session_id ?? ""} className={cn(selCls, "min-w-0 max-w-full font-normal", !cfg.session_id && "border-amber-400")}
                        onChange={(e) => onChange({ session_id: e.target.value ? Number(e.target.value) : null })}>
                        <option value="">세션을 고르세요</option>
                        {sessOpts.map((s) => <option key={s.id} value={s.id}>{s.title} · {md(s.date)}</option>)}
                    </select>
                    {!sessOpts.length && <span className="text-sm text-amber-700">세션이 아직 없어요</span>}
                </label>
            )}
            {cfg.source === "SAME_TEAM" && (
                <p className="rounded-md bg-violet-50 px-3 py-2 text-sm text-violet-800">
                    팀별 설문이 돼요. 응답자는 자기 팀원 중에서만 고르고, 결과도 팀마다 따로 나와요.
                    {cfg.board_id ? " 팀빌딩 조 배정은 응답 받기를 시작할 때 고정돼요 (배정 안 된 사람은 대상에서 빠져요)." : ""}
                </p>
            )}
            {cfg.source === "PICK" && (
                <MemberChecklist label="후보로 넣을 사람" checked={(id) => pick.has(id)}
                    onToggle={(id, on) => onChange({ pick_ids: on ? [...pick, id] : [...pick].filter((x) => x !== id) })}
                    onAll={(on) => onChange({ pick_ids: on ? members.map((m) => m.id) : [] })} />
            )}
            {(pool !== null || cfg.source === "COHORT") && (
                <p className="text-sm text-[var(--color-text-secondary)]">
                    {pool !== null && <>후보 <b className="tabular-nums text-[var(--color-text-primary)]">{pool}</b>명</>}
                    {cfg.source === "COHORT" && (
                        <> · <button type="button" className="text-[var(--color-accent)] underline-offset-2 hover:underline" aria-expanded={showExclude}
                            onClick={() => setShowExclude((v) => !v)}>{showExclude ? "명단 접기" : `명단 보기·빼기${exclude.size ? ` (${exclude.size}명 뺌)` : ""}`}</button></>
                    )}
                </p>
            )}
            {short && <p role="alert" className="text-sm text-red-600">후보가 고를 인원({count}명)보다 적어요.</p>}
            {cfg.source === "COHORT" && showExclude && (
                <MemberChecklist label="후보 명단 (체크를 풀면 빠져요)" checked={(id) => !exclude.has(id)}
                    onToggle={(id, on) => onChange({ exclude_ids: on ? [...exclude].filter((x) => x !== id) : [...exclude, id] })}
                    onAll={(on) => onChange({ exclude_ids: on ? [] : members.map((m) => m.id) })} />
            )}
            <ToggleRow label="응답자 본인은 후보에서 빼기" checked={cfg.exclude_self !== false} onChange={(v) => onChange({ exclude_self: v })} />
        </div>
    );
}

/** 상점 기본값 — 결과 화면 "상점 주기"가 미리 채운다. 사유를 비우면 질문 문구. */
export function RewardEditor({ q, onChange, withCount = false }: EditorProps & { withCount?: boolean }) {
    const rw = q.config.reward ?? {};
    const [scoreTxt, setScoreTxt] = useState<string | null>(null); // 지우고 새로 칠 때 1로 튀지 않게
    const set = (p: Partial<NonNullable<typeof q.config.reward>>) =>
        onChange({ ...q, config: { ...q.config, reward: { score: rw.score ?? 1, reason: rw.reason ?? "", ...rw, ...p } } });
    return (
        <div className="rounded-md bg-[var(--color-muted)] px-3 py-2">
            <p className="text-sm font-medium">상점 기본값 <span className="font-normal text-[var(--color-text-secondary)]">· 마감 뒤 결과 화면에서 상점 줄 때 미리 채워져요</span></p>
            <div className="mt-2 flex flex-wrap items-center gap-2 text-base sm:text-sm">
                {withCount && (
                    <>
                        <span>상위</span>
                        <Stepper label="상점 받을 인원" value={rw.count ?? 1} onChange={(n) => set({ count: n })} />
                        <span>명에게</span>
                    </>
                )}
                <span>+</span>
                <Input type="number" inputMode="numeric" min={1} aria-label="상점 점수" className="h-10 w-16 text-right"
                    value={scoreTxt ?? rw.score ?? 1} onBlur={() => setScoreTxt(null)}
                    onChange={(e) => { setScoreTxt(e.target.value); const n = Math.floor(Number(e.target.value)); if (n >= 1) set({ score: n }); }} />
                <span>점 · 사유</span>
                <Input aria-label="상점 사유" className="h-10 min-w-0 flex-1 basis-40" placeholder={q.title || "질문 문구"}
                    value={rw.reason ?? ""} onChange={(e) => set({ reason: e.target.value })} />
            </div>
        </div>
    );
}

export function Editor({ q, onChange }: EditorProps) {
    const set = cfgSetter(q, onChange);
    // source 가 비어 있는 채로 저장되지 않게 매번 같이 넣는다
    return (
        <div className="space-y-3">
            <PeopleConfigEditor cfg={{ source: "COHORT", ...q.config } as PeopleConfig}
                onChange={(p) => set({ source: q.config.source ?? "COHORT", ...p })} />
            {q.config.source !== "STAFF" && <RewardEditor q={q} onChange={onChange} />}
        </div>
    );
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
                                aria-label={`${byId.get(id) ?? "목록에서 빠진 사람"} 빼기`}>
                                {byId.get(id) ?? "목록에서 빠진 사람"}<X className="h-4 w-4" />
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

const PEOPLE_FIRST = 10;

/** 득표순 막대 — 상위 N명(뽑는 수)에 1·2·3 순위, 10명 넘으면 접어 둔다 */
export function Result({ q, data, names }: ResultProps) {
    const [all, setAll] = useState(false);
    const nm = peopleNames(q, names);
    const rows = Object.entries(data?.counts ?? {}).map(([id, count]) => ({ id, name: nm[id] ?? id, count }))
        .sort((a, b) => b.count - a.count);
    if (!rows.length) return <NoResult />;
    const n = q.config.count ?? 1;
    // 동점은 같은 순위 (1, 1, 3 …)
    const rank = rows.map((r) => 1 + rows.filter((x) => x.count > r.count).length);
    const shown = all ? rows : rows.slice(0, PEOPLE_FIRST);
    return (
        <div className="space-y-3">
            <TopLine rows={rows} total={data?.n} noun="명" />
            <Bars total={data?.n} rows={shown.map((r, i) => ({
                key: r.id, count: r.count,
                label: (
                    <span className="inline-flex items-center gap-1.5">
                        {r.count > 0 && rank[i] <= n && (
                            <span aria-label={`${rank[i]}위`} className={cn("flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-bold tabular-nums",
                                rank[i] === 1 ? "bg-[var(--color-accent)] text-white" : "bg-[var(--color-accent-dim)] text-[var(--color-accent-hover)]")}>
                                {rank[i]}
                            </span>
                        )}
                        <span className="min-w-0 break-words">{r.name}</span>
                    </span>
                ),
            }))} />
            {rows.length > PEOPLE_FIRST && (
                <MoreButton onClick={() => setAll(!all)}>{all ? "접기" : `나머지 ${rows.length - PEOPLE_FIRST}명 보기`}</MoreButton>
            )}
        </div>
    );
}
