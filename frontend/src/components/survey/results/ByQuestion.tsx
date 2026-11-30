import { useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";
import type { ResultProps } from "@/components/survey/questions/common";
import type { Survey, SurveyFileNames, SurveyQuestion, SurveyResponseItem, SurveyResults } from "@/types/survey";
import { QuestionCard, card, questionsOf, useArrowKeys } from "./Summary";
import { FileLinks, answerText, whoOf } from "./PerPerson";

/** 질문 하나를 골라 그 질문의 답을 전부 */
export function ByQuestion({ s, r, items, names, strict, files, onReward }: {
    s: Survey; r: SurveyResults; items: SurveyResponseItem[]; names: NonNullable<ResultProps["names"]>; files: SurveyFileNames;
    /** 완전 익명 — "응답 N" 번호로도 질문끼리 이어 볼 수 없게 답만 보여준다 */
    strict?: boolean;
    onReward?: () => void;
}) {
    const all = questionsOf(s);
    const live = all.filter((x) => !x.hidden);
    const qs = [...live, ...all.filter((x) => x.hidden)];
    const [qid, setQid] = useState(qs[0]?.id);
    const i = Math.max(0, qs.findIndex((x) => x.id === qid));
    const q = qs[i];
    const go = (d: number) => { const t = qs[i + d]; if (t) setQid(t.id); };
    useArrowKeys(() => go(-1), () => go(1));
    if (!q) return <p className={cn(card, "text-sm text-[var(--color-text-muted)]")}>질문이 없어요.</p>;
    const rows = items.map((it) => ({ it, t: answerText(q, it.answers[q.id], names) })).filter((x) => x.t);
    const no = (x: SurveyQuestion) => (x.hidden ? null : live.indexOf(x) + 1);
    const nav = "flex h-11 min-w-11 shrink-0 items-center justify-center gap-1 rounded-xl border border-[var(--color-border)] bg-white px-3 text-sm hover:bg-[var(--color-hover)] disabled:opacity-40";
    return (
        <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-2">
                <label htmlFor="bq-pick" className="text-[13px] font-bold text-[var(--color-text-secondary)]">
                    질문 고르기 <span className="hidden font-normal md:inline">· 키보드 ←·→로도 넘겨요</span>
                </label>
                <div className="flex gap-2">
                    <select id="bq-pick" value={q.id} onChange={(e) => setQid(e.target.value)}
                        className="h-11 min-w-0 flex-1 rounded-xl border border-[var(--color-border)] bg-white px-3 text-base md:text-sm">
                        {qs.map((x) => <option key={x.id} value={x.id}>{x.hidden ? "(지운 질문) " : `${no(x)}. `}{x.title || "제목 없는 질문"}</option>)}
                    </select>
                    <button type="button" onClick={() => go(-1)} disabled={i <= 0} aria-label="이전 질문" className={nav}>
                        <ChevronLeft className="h-4 w-4" aria-hidden /><span className="hidden md:inline">이전</span>
                    </button>
                    <button type="button" onClick={() => go(1)} disabled={i >= qs.length - 1} aria-label="다음 질문" className={nav}>
                        <span className="hidden md:inline">다음</span><ChevronRight className="h-4 w-4" aria-hidden />
                    </button>
                </div>
            </div>
            <QuestionCard key={q.id} q={q} r={r} no={no(q) ?? undefined} onReward={onReward} />
            <section className={cn(card, "flex flex-col gap-2")}>
                <h3 className="text-[15px] font-bold">답 전부 <span className="text-[13px] font-normal text-[var(--color-text-secondary)]">· {rows.length}개</span></h3>
                {rows.length ? (
                    <ul className="divide-y divide-[var(--color-border)]">
                        {rows.map(({ it, t }) => (
                            <li key={it.id} className="flex flex-col gap-0.5 py-2.5 text-sm sm:flex-row sm:gap-4">
                                {!strict && <span className="shrink-0 text-[var(--color-text-secondary)] sm:w-28 sm:truncate">{whoOf(it)}</span>}
                                {q.type === "file" ? <FileLinks sid={s.id} answer={it.answers[q.id]} files={files} />
                                    : <span className="min-w-0 whitespace-pre-wrap break-words">{t}</span>}
                            </li>
                        ))}
                    </ul>
                ) : <p className="text-sm text-[var(--color-text-muted)]">이 질문에 답한 사람이 없어요.</p>}
            </section>
        </div>
    );
}
