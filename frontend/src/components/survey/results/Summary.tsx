/* eslint-disable react-refresh/only-export-components -- 컴포넌트와 헬퍼를 한 파일에 둔다 (HMR 경고일 뿐) */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from "recharts";
import { ChevronDown, ChevronRight, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { useCanManage, useRestoreQuestion, useSurveyAction } from "@/hooks/useSurveys";
import { registry } from "@/components/survey/questions/registry";
import { peopleNames } from "@/components/survey/questions/common";
import type { QuestionResult, RankRow, Survey, SurveyQuestion, SurveyResults } from "@/types/survey";

/** 설문 순서대로 질문 (안내 칸 빼고) */
export const questionsOf = (s: Survey): SurveyQuestion[] =>
    s.schema.pages.flatMap((p) => p.questions).filter((q) => q.type !== "info");

export const card = "rounded-2xl border border-[var(--color-border)] bg-white p-4 md:p-5";

function left(iso: string | null): string | null {
    if (!iso) return null;
    const ms = new Date(iso).getTime() - Date.now();
    if (ms <= 0) return null;
    const h = Math.floor(ms / 3_600_000);
    if (h >= 48) return `${Math.floor(h / 24)}일 남음`;
    if (h >= 1) return `${h}시간 남음`;
    return `${Math.max(1, Math.floor(ms / 60_000))}분 남음`;
}

const NON_MAX = 12;

/** 안 한 사람에게 알림 — 요약 카드와 모바일 아래 버튼이 같이 쓴다 */
export function useRemind(id: number) {
    const remind = useSurveyAction(id, "remind");
    const send = () => remind.mutate(undefined, {
        onSuccess: (d: { count: number; devices: number }) => d.devices
            ? toast.success(`${d.count}명에게 알림을 보냈어요`)
            : toast.info("알림을 켜 둔 사람이 없어 보내지 못했어요"),
    });
    return { send, pending: remind.isPending };
}

/** ←·→ 로 이전·다음 — 글 입력·고르기 칸이나 창 안에서는 무시 */
export function useArrowKeys(prev: () => void, next: () => void) {
    const ref = useRef({ prev, next });
    useEffect(() => { ref.current = { prev, next }; });
    useEffect(() => {
        const on = (e: KeyboardEvent) => {
            if ((e.key !== "ArrowLeft" && e.key !== "ArrowRight") || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
            const t = e.target as HTMLElement | null;
            if (t?.closest("input, select, textarea, [contenteditable=true], [role=dialog], [role=alertdialog]")) return;
            e.preventDefault();
            (e.key === "ArrowLeft" ? ref.current.prev : ref.current.next)();
        };
        window.addEventListener("keydown", on);
        return () => window.removeEventListener("keydown", on);
    }, []);
}

/** 응답 수·남은 시간·미응답자 + 알림 보내기 (모바일은 화면 아래 고정 버튼이 대신한다) */
export function StatsCard({ s, r }: { s: Survey; r: SurveyResults }) {
    const { send, pending } = useRemind(s.id);
    const manage = useCanManage();
    const [allNon, setAllNon] = useState(false);
    const pct = r.target_count ? Math.min(100, Math.round((r.response_count / r.target_count) * 100)) : 0;
    const non = r.nonrespondents;
    const remain = r.status === "CLOSED" ? "마감됨" : left(r.closes_at) ?? (r.closes_at ? "마감 시각 지남" : "마감 없음");
    return (
        <section className={cn(card, "flex flex-col gap-6 md:flex-row md:items-start")}>
            <div className="flex flex-1 flex-col gap-2 md:min-w-[260px]">
                <div className="flex items-baseline justify-between gap-2">
                    <span className="flex items-baseline gap-2">
                        <span className="text-[13px] text-[var(--color-text-secondary)]">응답</span>
                        <span className="text-2xl font-bold tabular-nums md:text-[28px]">
                            {r.response_count}
                            {!!r.target_count && <span className="ml-1 text-base font-normal text-[var(--color-text-secondary)]">/ {r.target_count}명</span>}
                        </span>
                        {!!r.target_count && <span className="text-sm font-semibold tabular-nums text-[var(--color-text-secondary)]">{pct}%</span>}
                    </span>
                    <span className={cn("text-[13px] font-bold md:hidden", r.status === "CLOSED" ? "text-[var(--color-text-secondary)]" : "text-[var(--color-accent-hover)]")}>{remain}</span>
                </div>
                {!!r.target_count && (
                    <div className="h-2 rounded bg-[var(--color-muted)]" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="응답률">
                        <div className="h-2 rounded bg-[var(--color-accent)]" style={{ width: `${pct}%` }} />
                    </div>
                )}
                <span className="hidden text-[13px] text-[var(--color-text-secondary)] md:block">
                    {r.status === "CLOSED" ? "마감됐어요" : remain === "마감 없음" ? "마감 시각을 정하지 않았어요" : `마감까지 ${remain.replace(" 남음", "")}`}
                    {r.status === "OPEN" && r.closes_at && s.remind_hours ? ` · 마감 ${s.remind_hours}시간 전 자동 알림 예정` : ""}
                </span>
            </div>
            {!!r.target_count && (
                <div className="flex flex-1 flex-col gap-2 md:min-w-[260px]">
                    {non.length ? (
                        <>
                            <span className="text-[13px] text-[var(--color-text-secondary)]">
                                아직 안 한 사람 <b className="font-bold text-[var(--color-text-primary)]">{non.length}명</b>
                            </span>
                            <ul className="flex flex-wrap gap-1.5" aria-label="아직 안 한 사람">
                                {(allNon ? non : non.slice(0, NON_MAX)).map((n) => (
                                    <li key={`${n.kind}${n.id}`} className="flex h-7 items-center whitespace-nowrap rounded-full bg-[var(--color-muted)] px-2.5 text-[13px]">{n.name}</li>
                                ))}
                                {non.length > NON_MAX && (
                                    <li>
                                        <button type="button" onClick={() => setAllNon(!allNon)} aria-expanded={allNon}
                                            className="relative flex h-7 items-center whitespace-nowrap rounded-full border border-[var(--color-border)] bg-white px-2.5 text-[13px] font-semibold text-[var(--color-accent-hover)] after:absolute after:-inset-y-2 after:inset-x-0 after:content-['']">
                                            {allNon ? "접기" : `+${non.length - NON_MAX}명`}
                                        </button>
                                    </li>
                                )}
                            </ul>
                            {manage && r.status === "OPEN" && (
                                <button type="button" onClick={send} disabled={pending}
                                    className="mt-2 hidden h-10 self-start rounded-xl border border-[var(--color-border)] bg-white px-4 text-sm font-bold hover:bg-[var(--color-hover)] disabled:opacity-50 md:block">
                                    {non.length}명에게 알림 보내기
                                </button>
                            )}
                        </>
                    ) : <span className="text-sm text-[var(--color-text-secondary)]">모두 응답했어요</span>}
                </div>
            )}
        </section>
    );
}

const PIE = ["#e11d48", "#f59e0b", "#0ea5e9", "#10b981", "#8b5cf6", "#64748b", "#ec4899", "#84cc16"];

function PieView({ data }: { data: QuestionResult }) {
    const rows = (data.options ?? []).filter((o) => o.count > 0).map((o) => ({ name: o.deleted ? `${o.label} (지운 선택지)` : o.label, value: o.count }));
    if (!rows.length) return <p className="text-sm text-[var(--color-text-muted)]">아직 응답이 없어요.</p>;
    return (
        <div className="flex flex-col items-center gap-3 sm:flex-row">
            <div className="h-48 w-48 shrink-0">
                <ResponsiveContainer>
                    <PieChart>
                        <Pie data={rows} dataKey="value" nameKey="name" innerRadius={40} outerRadius={80} isAnimationActive={false}>
                            {rows.map((_, i) => <Cell key={i} fill={PIE[i % PIE.length]} />)}
                        </Pie>
                        <Tooltip />
                    </PieChart>
                </ResponsiveContainer>
            </div>
            <ul className="space-y-1 text-sm">
                {rows.map((r, i) => (
                    <li key={i} className="flex items-center gap-2">
                        <span className="h-3 w-3 shrink-0 rounded-sm" style={{ background: PIE[i % PIE.length] }} aria-hidden />
                        <span className="break-words">{r.name}</span>
                        <span className="tabular-nums text-[var(--color-text-secondary)]">{r.value}</span>
                    </li>
                ))}
            </ul>
        </div>
    );
}

/** 팀별 1등 카드 (같은 팀원 명단) */
function TeamCards({ q, data, r, onReward }: { q: SurveyQuestion; data: QuestionResult; r: SurveyResults; onReward?: () => void }) {
    const nm = peopleNames(q, r.names);
    const by = data.by_team ?? {};
    return (
        <div className="flex flex-col gap-2">
            <div className="flex min-h-[44px] items-center justify-between gap-2">
                <span className="text-[13px] text-[var(--color-text-secondary)]">팀별 1등</span>
                {onReward && (
                    <button type="button" onClick={onReward}
                        className="flex h-11 items-center gap-0.5 rounded-lg px-2 text-sm font-semibold text-[var(--color-accent-hover)] hover:bg-[var(--color-accent-dim)]">
                        상점 주기<ChevronRight className="h-4 w-4" aria-hidden />
                    </button>
                )}
            </div>
            <div className="grid grid-cols-2 gap-2 md:grid-cols-3 lg:grid-cols-4">
                {r.teams.map((t) => {
                    const v = by[String(t.id)];
                    let top: string[] = [], what = "";
                    if (Array.isArray(v)) { // 순위 매기기
                        const rows = v as RankRow[];
                        if (rows.length) {
                            const f = rows[0];
                            top = rows.filter((x) => x.score === f.score && x.first === f.first && x.avg === f.avg).map((x) => nm[String(x.key)] ?? String(x.key));
                            what = `${f.score}점`;
                        }
                    } else if (v) {
                        const max = Math.max(0, ...Object.values(v));
                        if (max > 0) { top = Object.entries(v).filter(([, c]) => c === max).map(([id]) => nm[id] ?? id); what = `${max}표`; }
                    }
                    const tie = top.length > 1;
                    return (
                        <div key={t.id} className="flex min-w-0 flex-col gap-1 rounded-xl border border-[var(--color-border)] p-3">
                            <span className="text-xs text-[var(--color-text-secondary)]">
                                <b className="font-semibold text-[var(--color-text-primary)]">{t.name}</b> · {t.response_count}/{t.member_count} 응답
                            </span>
                            {top.length
                                ? <b className={cn("break-keep font-bold leading-snug [overflow-wrap:anywhere]", tie ? "text-base" : "text-lg md:text-xl")}>{top.join(" · ")}</b>
                                : <span className="text-sm text-[var(--color-text-muted)]">받은 표 없음</span>}
                            {!!top.length && <span className={cn("text-xs", tie ? "font-semibold text-amber-700" : "text-[var(--color-text-secondary)]")}>{tie ? `동점 ${what}씩` : what}</span>}
                        </div>
                    );
                })}
            </div>
        </div>
    );
}

/** 제목 줄 오른쪽 — 응답 N · 건너뜀 M (사람 고르기는 표 수까지) */
function Meta({ q, d }: { q: SurveyQuestion; d?: QuestionResult }) {
    const n = d?.n ?? 0;
    const skip = d?.seen != null ? d.seen - n : 0;
    const votes = q.type === "people" ? Object.values(d?.counts ?? {}).reduce((a, b) => a + b, 0) : null;
    const part = (label: string, v: number) => (
        <span>{label} <b className="font-semibold tabular-nums text-[var(--color-text-primary)]">{v}</b></span>
    );
    return (
        <span className="flex items-center gap-1.5 whitespace-nowrap text-[13px] text-[var(--color-text-secondary)]">
            {part("응답", n)}
            {skip > 0 && <>·{part("건너뜀", skip)}</>}
            {votes != null && <>·{part("표", votes)}</>}
        </span>
    );
}

/** 질문 하나의 집계 카드 — 고르기는 막대/원형 바꾸기, 같은 팀원 명단은 팀 카드도 */
export function QuestionCard({ q, r, no, onReward, action }: {
    q: SurveyQuestion; r: SurveyResults;
    /** 제목 줄 오른쪽 끝 버튼 (지운 질문 "되살리기") */
    action?: ReactNode;
    /** 화면 번호 — 지운 질문은 없음 */
    no?: number;
    /** 마감한 팀 투표 — 팀 카드 위 "상점 주기" */
    onReward?: () => void;
}) {
    const data = r.questions[q.id];
    const [pie, setPie] = useState(false);
    const [allOpen, setAllOpen] = useState(false);
    const choice = q.type === "single" || q.type === "multi" || q.type === "dropdown";
    const team = !!data?.by_team && !!r.teams.length;
    const Result = registry[q.type].Result;
    const body = pie && data ? <PieView data={data} /> : <Result q={q} data={data} names={r.names} />;
    return (
        <section id={`q-${q.id}`} className={cn(card, "flex scroll-mt-20 flex-col gap-4")}>
            <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
                <h3 className="min-w-0 flex-1 basis-[min(100%,320px)] break-words text-[15px] font-bold leading-snug md:text-base">
                    {no != null && <span className="mr-1 tabular-nums">{no}.</span>}{q.title || "제목 없는 질문"}
                </h3>
                <div className="ml-auto flex shrink-0 items-center gap-3">
                    <Meta q={q} d={data} />
                    {action}
                    {choice && !!data?.n && (
                        <div role="group" aria-label="그림 모양" className="flex rounded-lg bg-[var(--color-muted)] p-0.5 text-xs">
                            {[false, true].map((p) => (
                                <button key={String(p)} type="button" aria-pressed={pie === p} onClick={() => setPie(p)}
                                    className={cn("relative h-8 rounded-md px-2.5 after:absolute after:inset-x-0 after:-inset-y-1.5 after:content-['']",
                                        pie === p ? "bg-white font-bold shadow-sm" : "text-[var(--color-text-secondary)]")}>
                                    {p ? "원형" : "막대"}
                                </button>
                            ))}
                        </div>
                    )}
                </div>
            </div>
            {team ? (
                <>
                    <TeamCards q={q} data={data} r={r} onReward={onReward} />
                    <button type="button" onClick={() => setAllOpen(!allOpen)} aria-expanded={allOpen}
                        className="-ml-2 flex h-11 items-center gap-1 self-start rounded-lg px-2 text-sm font-semibold text-[var(--color-text-secondary)] hover:bg-[var(--color-hover)]">
                        {allOpen ? "전체 합계 접기" : "전체 합계 보기"}
                        <ChevronDown className={cn("h-4 w-4 transition-transform", allOpen && "rotate-180")} aria-hidden />
                    </button>
                    {allOpen && body}
                </>
            ) : body}
        </section>
    );
}

const tocLabel = (q: SurveyQuestion, i: number) => `${i + 1}. ${q.title || "제목 없는 질문"}`;

/** 지금 화면 위쪽에 걸린 질문 카드 id */
function useActiveCard(ids: string[]) {
    const [active, setActive] = useState<string | null>(null);
    const key = ids.join(",");
    useEffect(() => {
        const list = key ? key.split(",") : [];
        const vis = new Set<string>();
        const io = new IntersectionObserver((es) => {
            es.forEach((e) => (e.isIntersecting ? vis.add(e.target.id.slice(2)) : vis.delete(e.target.id.slice(2))));
            const first = list.find((id) => vis.has(id));
            if (first) setActive(first);
        }, { rootMargin: "-80px 0px -55% 0px" });
        list.forEach((id) => { const el = document.getElementById(`q-${id}`); if (el) io.observe(el); });
        return () => io.disconnect();
    }, [key]);
    return active;
}

const goTo = (id: string) => document.getElementById(`q-${id}`)?.scrollIntoView({ behavior: "smooth", block: "start" });

export function Summary({ s, r, onReward }: { s: Survey; r: SurveyResults; onReward?: () => void }) {
    const restore = useRestoreQuestion(s.id);
    const canRestore = useCanManage() && !s.deleted_at;
    const qs = questionsOf(s);
    const live = qs.filter((q) => !q.hidden), hidden = qs.filter((q) => q.hidden);
    const active = useActiveCard(live.map((q) => q.id));
    const toc = live.length > 1;
    return (
        <div className={cn("flex flex-col gap-4", toc && "md:grid md:grid-cols-[220px_minmax(0,1fr)] md:items-start md:gap-6")}>
            {toc && (
                <>
                    <nav aria-label="질문 목차" className="-mx-4 overflow-x-auto px-4 md:hidden">
                        <ul className="flex w-max gap-2">
                            {live.map((q, i) => (
                                <li key={q.id}>
                                    <button type="button" onClick={() => goTo(q.id)} aria-current={active === q.id || undefined}
                                        className={cn("flex h-11 max-w-[220px] items-center rounded-full border px-4 text-sm",
                                            active === q.id ? "border-transparent bg-[var(--color-accent-dim)] font-bold text-[var(--color-accent-hover)]" : "border-[var(--color-border)] bg-white")}>
                                        <span className="truncate">{tocLabel(q, i)}</span>
                                    </button>
                                </li>
                            ))}
                        </ul>
                    </nav>
                    <nav aria-label="질문 목차" className="sticky top-20 hidden max-h-[calc(100dvh-6rem)] flex-col overflow-y-auto rounded-2xl border border-[var(--color-border)] bg-white p-3 md:flex">
                        <p className="px-2 pb-1 text-xs font-bold text-[var(--color-text-secondary)]">질문 {live.length}개</p>
                        <ul className="space-y-0.5">
                            {live.map((q, i) => (
                                <li key={q.id}>
                                    <button type="button" onClick={() => goTo(q.id)} aria-current={active === q.id || undefined}
                                        className={cn("flex min-h-[36px] w-full items-center gap-2 rounded-lg px-2 text-left text-[13px]",
                                            active === q.id ? "bg-[var(--color-accent-dim)] font-bold text-[var(--color-accent-hover)]" : "text-[var(--color-text-primary)] hover:bg-[var(--color-hover)]")}>
                                        <span className="min-w-0 flex-1 truncate">{tocLabel(q, i)}</span>
                                        <span className="shrink-0 text-xs font-normal tabular-nums text-[var(--color-text-muted)]">{r.questions[q.id]?.n ?? 0}</span>
                                    </button>
                                </li>
                            ))}
                        </ul>
                    </nav>
                </>
            )}
            <div className="flex min-w-0 flex-col gap-4">
                {!qs.length && <p className={cn(card, "text-sm text-[var(--color-text-muted)]")}>질문이 없어요.</p>}
                {live.map((q, i) => <QuestionCard key={q.id} q={q} r={r} no={i + 1} onReward={onReward} />)}
                {!!hidden.length && (
                    <details className="rounded-2xl border border-dashed border-[var(--color-border)] p-4">
                        <summary className="cursor-pointer text-sm font-semibold text-[var(--color-text-secondary)]">지운 질문 {hidden.length}개 — 답은 보관돼 있어요</summary>
                        <div className="mt-4 flex flex-col gap-4">{hidden.map((q) => (
                            <QuestionCard key={q.id} q={q} r={r} action={canRestore && (
                                <button type="button" disabled={restore.isPending}
                                    onClick={() => restore.mutate(q.id, { onSuccess: () => toast.success("질문을 되살렸어요", { description: "편집 화면과 응답 화면에 다시 보여요" }) })}
                                    className="flex h-9 items-center gap-1 rounded-lg border border-[var(--color-border)] bg-white px-2.5 text-[13px] font-semibold hover:bg-[var(--color-hover)] disabled:opacity-50">
                                    <RotateCcw className="h-3.5 w-3.5" aria-hidden />되살리기
                                </button>
                            )} />
                        ))}</div>
                    </details>
                )}
            </div>
        </div>
    );
}
