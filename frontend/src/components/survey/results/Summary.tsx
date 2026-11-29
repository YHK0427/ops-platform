/* eslint-disable react-refresh/only-export-components -- 컴포넌트와 헬퍼를 한 파일에 둔다 (HMR 경고일 뿐) */
import { useState } from "react";
import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from "recharts";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { useSurveyAction } from "@/hooks/useSurveys";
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

/** 응답 수·남은 시간·미응답자 + 알림 보내기 */
export function StatsCard({ s, r }: { s: Survey; r: SurveyResults }) {
    const remind = useSurveyAction(s.id, "remind");
    const [allNon, setAllNon] = useState(false);
    const pct = r.target_count ? Math.min(100, Math.round((r.response_count / r.target_count) * 100)) : 0;
    const non = r.nonrespondents;
    const remain = r.status === "CLOSED" ? "마감됨" : left(r.closes_at) ?? (r.closes_at ? "마감 시각 지남" : "마감 없음");
    const send = () => remind.mutate(undefined, {
        onSuccess: (d: { count: number; devices: number }) => d.devices
            ? toast.success(`${d.count}명에게 알림을 보냈어요`)
            : toast.info("알림을 켜 둔 사람이 없어 보내지 못했어요"),
    });
    return (
        <section className={cn(card, "flex flex-col gap-4 md:flex-row md:flex-wrap md:items-start md:gap-6")}>
            <div className="flex flex-1 flex-col gap-2 md:min-w-[260px]">
                <span className="hidden text-[13px] text-[var(--color-text-secondary)] md:block">응답</span>
                <div className="flex items-baseline justify-between gap-2">
                    <span className="text-2xl font-bold tabular-nums md:text-[28px]">
                        {r.response_count}
                        {!!r.target_count && <span className="ml-1 text-base font-normal text-[var(--color-text-secondary)]">/ {r.target_count}명</span>}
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
                            <span className="text-[13px] text-[var(--color-text-secondary)]">아직 안 한 사람 {non.length}명</span>
                            <span className="text-sm leading-relaxed">
                                {(allNon ? non : non.slice(0, NON_MAX)).map((n) => n.name).join(" · ")}
                                {non.length > NON_MAX && (
                                    <button type="button" onClick={() => setAllNon(!allNon)} className="ml-1.5 font-semibold text-[var(--color-accent-hover)]">
                                        {allNon ? "접기" : `외 ${non.length - NON_MAX}명 더 보기`}
                                    </button>
                                )}
                            </span>
                            {r.status === "OPEN" && (
                                <button type="button" onClick={send} disabled={remind.isPending}
                                    className="h-11 rounded-xl border border-[var(--color-border)] bg-white px-3.5 text-sm font-bold hover:bg-[var(--color-hover)] disabled:opacity-50 md:h-10 md:self-start">
                                    <span className="md:hidden">{non.length}명에게 알림 보내기</span>
                                    <span className="hidden md:inline">지금 알림 보내기</span>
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
function TeamCards({ q, data, r }: { q: SurveyQuestion; data: QuestionResult; r: SurveyResults }) {
    const nm = peopleNames(q, r.names);
    const by = data.by_team ?? {};
    return (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-2.5">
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
                    <div key={t.id} className="flex flex-col gap-1 rounded-xl border border-[var(--color-border)] p-3">
                        <span className="text-xs text-[var(--color-text-secondary)]">{t.name} · {t.response_count}/{t.member_count} 응답</span>
                        {top.length ? <b className="break-words">{top.join(" · ")}</b> : <span className="text-sm text-[var(--color-text-muted)]">받은 표 없음</span>}
                        {!!top.length && <span className={cn("text-xs", tie ? "font-semibold text-amber-700" : "text-[var(--color-text-secondary)]")}>{tie ? `동점 ${what}씩` : what}</span>}
                    </div>
                );
            })}
        </div>
    );
}

const meta = (q: SurveyQuestion, d?: QuestionResult) => {
    const n = d?.n ?? 0;
    if (q.type === "people") {
        const votes = Object.values(d?.counts ?? {}).reduce((a, b) => a + b, 0);
        return `${q.config.count_mode === "MAX" ? "최대 " : q.config.count_mode === "MIN" ? "최소 " : ""}${q.config.count ?? 1}명씩 · 표 ${votes}개`;
    }
    if ((q.type === "scale" || q.type === "stars") && d?.avg != null) return `응답 ${n}개 · 평균 ${d.avg}`;
    return `응답 ${n}개`;
};

/** 질문 하나의 집계 카드 — 고르기는 막대/원형 바꾸기, 같은 팀원 명단은 팀 카드도 */
export function QuestionCard({ q, r }: { q: SurveyQuestion; r: SurveyResults }) {
    const data = r.questions[q.id];
    const [pie, setPie] = useState(false);
    const choice = q.type === "single" || q.type === "multi" || q.type === "dropdown";
    const team = !!data?.by_team && !!r.teams.length;
    const Result = registry[q.type].Result;
    return (
        <section className={cn(card, "flex flex-col gap-3.5")}>
            <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="min-w-0 break-words text-[15px] font-bold md:text-base">
                    {q.title || "제목 없는 질문"}
                    <span className="ml-1.5 text-[13px] font-normal text-[var(--color-text-secondary)]">· {meta(q, data)}</span>
                </h3>
                {choice && !!data?.n && (
                    <div role="group" aria-label="그림 모양" className="flex rounded-lg bg-[var(--color-muted)] p-0.5 text-xs">
                        {[false, true].map((p) => (
                            <button key={String(p)} type="button" aria-pressed={pie === p} onClick={() => setPie(p)}
                                className={cn("h-8 rounded-md px-2.5", pie === p ? "bg-white font-bold shadow-sm" : "text-[var(--color-text-secondary)]")}>
                                {p ? "원형" : "막대"}
                            </button>
                        ))}
                    </div>
                )}
            </div>
            {team && <TeamCards q={q} data={data} r={r} />}
            {team && <p className="text-xs text-[var(--color-text-secondary)]">전체 합계</p>}
            {pie && data ? <PieView data={data} /> : <Result q={q} data={data} names={r.names} />}
        </section>
    );
}

export function Summary({ s, r }: { s: Survey; r: SurveyResults }) {
    const qs = questionsOf(s);
    const live = qs.filter((q) => !q.hidden), hidden = qs.filter((q) => q.hidden);
    return (
        <div className="flex flex-col gap-3 md:gap-4">
            {!qs.length && <p className={cn(card, "text-sm text-[var(--color-text-muted)]")}>질문이 없어요.</p>}
            {live.map((q) => <QuestionCard key={q.id} q={q} r={r} />)}
            {!!hidden.length && (
                <details className="rounded-2xl border border-dashed border-[var(--color-border)] p-4">
                    <summary className="cursor-pointer text-sm font-semibold text-[var(--color-text-secondary)]">지운 질문 {hidden.length}개 — 답은 보관돼 있어요</summary>
                    <div className="mt-3 flex flex-col gap-3">{hidden.map((q) => <QuestionCard key={q.id} q={q} r={r} />)}</div>
                </details>
            )}
        </div>
    );
}
