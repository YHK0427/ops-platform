import { useState } from "react";
import { cn } from "@/lib/utils";
import type { ResultProps } from "@/components/survey/questions/common";
import type { Survey, SurveyFileNames, SurveyResponseItem, SurveyResults } from "@/types/survey";
import { QuestionCard, card, questionsOf } from "./Summary";
import { FileLinks, answerText, whoOf } from "./PerPerson";

/** 질문 하나를 골라 그 질문의 답을 전부 */
export function ByQuestion({ s, r, items, names, strict, files }: {
    s: Survey; r: SurveyResults; items: SurveyResponseItem[]; names: NonNullable<ResultProps["names"]>; files: SurveyFileNames;
    /** 완전 익명 — "응답 N" 번호로도 질문끼리 이어 볼 수 없게 답만 보여준다 */
    strict?: boolean;
}) {
    const qs = questionsOf(s);
    const [qid, setQid] = useState(qs[0]?.id);
    const q = qs.find((x) => x.id === qid) ?? qs[0];
    if (!q) return <p className={cn(card, "text-sm text-[var(--color-text-muted)]")}>질문이 없어요.</p>;
    const rows = items.map((it) => ({ it, t: answerText(q, it.answers[q.id], names) })).filter((x) => x.t);
    return (
        <div className="flex flex-col gap-3 md:gap-4">
            <label className="flex flex-col gap-1.5">
                <span className="text-[13px] font-bold text-[var(--color-text-secondary)]">질문 고르기</span>
                <select value={q.id} onChange={(e) => setQid(e.target.value)}
                    className="h-11 rounded-xl border border-[var(--color-border)] bg-white px-3 text-base md:text-sm">
                    {qs.map((x, i) => <option key={x.id} value={x.id}>{i + 1}. {x.title || "제목 없는 질문"}{x.hidden ? " (지운 질문)" : ""}</option>)}
                </select>
            </label>
            <QuestionCard q={q} r={r} />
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
