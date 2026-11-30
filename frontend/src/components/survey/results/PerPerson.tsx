/* eslint-disable react-refresh/only-export-components -- 컴포넌트와 헬퍼를 한 파일에 둔다 (HMR 경고일 뿐) */
import { useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, Download, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { downloadSurveyFile, useCanManage, useDeleteResponse } from "@/hooks/useSurveys";
import { peopleNames, type ResultProps } from "@/components/survey/questions/common";
import { matchName } from "@/components/survey/questions/people";
import type { AnswerValue, Survey, SurveyFileNames, SurveyQuestion, SurveyResponseItem } from "@/types/survey";
import { card, questionsOf, useArrowKeys } from "./Summary";

type Names = NonNullable<ResultProps["names"]>;
const DOW = "일월화수목금토";

const md = (ymd: string) => {
    const d = new Date(`${ymd}T00:00:00`);
    return Number.isNaN(d.getTime()) ? ymd : `${d.getMonth() + 1}/${d.getDate()} (${DOW[d.getDay()]})`;
};

/** 응답 한 칸 → 글자 (백엔드 answer_text 와 같은 규칙) */
export function answerText(q: SurveyQuestion, a: AnswerValue | undefined, names: Names): string {
    if (!a) return "";
    const lab = new Map((q.config.options ?? []).map((o) => [o.id, o.deleted ? `${o.label} (지운 선택지)` : o.label]));
    const nm = peopleNames(q, names);
    const v = a as Record<string, unknown>;
    switch (q.type) {
        case "single": case "dropdown":
            return v.option != null ? lab.get(String(v.option)) ?? String(v.option) : `기타: ${v.other ?? ""}`;
        case "multi":
            return [...((v.options as string[]) ?? []).map((o) => lab.get(o) ?? o), ...(v.other ? [`기타: ${v.other}`] : [])].join(", ");
        case "people":
            return ((v.ids as number[]) ?? []).map((i) => nm[String(i)] ?? String(i)).join(", ");
        case "rank": {
            const ppl = !!q.config.people_source;
            return ((v.order as (string | number)[]) ?? []).map((i, n) => `${n + 1}위 ${(ppl ? nm[String(i)] : lab.get(String(i))) ?? i}`).join(" · ");
        }
        case "short": case "long": case "name": return String(v.text ?? "");
        case "scale": return `${v.value}점`;
        case "stars": return `별 ${v.value}개`;
        case "date": return md(String(v.date ?? ""));
        case "time": return String(v.time ?? "");
        case "grid": {
            const rl = new Map((q.config.rows ?? []).map((x) => [x.id, x.label]));
            const cl = new Map((q.config.cols ?? []).map((x) => [x.id, x.label]));
            return Object.entries((v.rows as Record<string, string[]>) ?? {})
                .map(([r, cs]) => `${rl.get(r) ?? r}: ${cs.map((c) => cl.get(c) ?? c).join(", ")}`).join(" / ");
        }
        case "file": return `파일 ${((v.file_ids as string[]) ?? []).length}개`;
        default: return "";
    }
}

const kb = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)}MB` : `${Math.max(1, Math.round(n / 1024))}KB`);

/** 파일 답 → 내려받기 버튼들 (로그인 토큰이 필요해 blob 으로 받는다) */
export function FileLinks({ sid, answer, files }: { sid: number; answer: AnswerValue | undefined; files: SurveyFileNames }) {
    const [busy, setBusy] = useState<string | null>(null);
    const ids = ((answer as { file_ids?: string[] } | undefined)?.file_ids ?? []);
    if (!ids.length) return null;
    const get = async (fid: string, name: string) => {
        if (busy) return;
        setBusy(fid);
        try { await downloadSurveyFile(sid, fid, name); } catch { toast.error("파일을 내려받지 못했어요"); } finally { setBusy(null); }
    };
    return (
        <span className="flex flex-col items-start gap-1.5">
            {ids.map((fid, i) => {
                const f = files[fid];
                const name = f?.name ?? `파일-${i + 1}`;
                return (
                    <button key={fid} type="button" onClick={() => void get(fid, name)} disabled={!f || busy === fid}
                        className="flex min-h-[40px] max-w-full items-center gap-2 rounded-lg border border-[var(--color-border)] bg-white px-3 text-left text-sm font-semibold text-sky-800 hover:bg-sky-50 disabled:opacity-50">
                        {busy === fid ? <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden /> : <Download className="h-4 w-4 shrink-0" aria-hidden />}
                        <span className="min-w-0 truncate">{name}</span>
                        {f && <span className="shrink-0 text-xs font-normal text-[var(--color-text-secondary)]">{kb(f.size)}</span>}
                    </button>
                );
            })}
        </span>
    );
}

/** 실명이면 이름, 익명이면 "응답 N" */
export const whoOf = (it: SurveyResponseItem) => it.name || it.label;

function when(it: SurveyResponseItem) {
    if (!it.submitted_at) return md(it.submitted_date).replace(/ \(.\)$/, "");
    const d = new Date(it.submitted_at);
    return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

type Kind = "ALL" | "MEMBER" | "USER" | "GUEST";
const KIND_LABEL: Record<Kind, string> = { ALL: "전체", MEMBER: "기수원", USER: "운영진", GUEST: "계정 없음" };

export function PerPerson({ s, items, names, anon, files }: { s: Survey; items: SurveyResponseItem[]; names: Names; anon: boolean; files: SurveyFileNames }) {
    const del = useDeleteResponse(s.id);
    const manage = useCanManage();
    const [query, setQuery] = useState("");
    const [kind, setKind] = useState<Kind>("ALL");
    const [pickedId, setPickedId] = useState<string | null>(null);
    const shown = useMemo(() => items.filter((it) => (kind === "ALL" || it.kind === kind) && matchName(whoOf(it), query)), [items, kind, query]);
    const idx = Math.max(0, shown.findIndex((it) => it.id === pickedId));
    const cur = shown[idx];
    const kinds = (["ALL", "MEMBER", "USER", "GUEST"] as Kind[]).filter((k) => k === "ALL" || items.some((it) => it.kind === k));
    const qs = questionsOf(s).filter((q) => !q.hidden);
    const go = (d: number) => { const t = shown[idx + d]; if (t) setPickedId(t.id); };
    useArrowKeys(() => go(-1), () => go(1));

    const remove = () => {
        if (!cur || !confirm(`${whoOf(cur)}의 응답을 지울까요? 지우면 되돌릴 수 없고, 그 사람은 다시 응답할 수 있어요.`)) return;
        const next = shown[idx + 1] ?? shown[idx - 1];
        del.mutate(cur.id, { onSuccess: () => { toast.success("응답을 지웠어요"); setPickedId(next?.id ?? null); } });
    };

    if (!items.length) return <p className={cn(card, "text-sm text-[var(--color-text-muted)]")}>아직 응답이 없어요.</p>;

    return (
        <div className="flex flex-col gap-4 md:flex-row md:items-start">
            <aside aria-label="응답자" className={cn(card, "flex flex-col gap-2 p-3.5 md:sticky md:top-20 md:max-h-[calc(100dvh-6rem)] md:w-[280px] md:shrink-0")}>
                <label htmlFor="resp-find" className="text-[13px] font-bold text-[var(--color-text-secondary)]">응답자 찾기</label>
                <input id="resp-find" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={anon ? "응답 번호" : "이름 (초성도 돼요)"}
                    className="h-11 rounded-xl border border-[var(--color-border)] px-3 text-base outline-none focus:border-[var(--color-border-highlight)] md:h-10 md:text-sm" />
                {!anon && kinds.length > 2 && (
                    <div className="flex flex-wrap gap-1.5">
                        {kinds.map((k) => (
                            <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)}
                                className={cn("h-8 rounded-full px-3 text-xs", kind === k ? "bg-gray-900 text-white" : "border border-[var(--color-border)] bg-white")}>
                                {KIND_LABEL[k]} {k === "ALL" ? items.length : items.filter((it) => it.kind === k).length}
                            </button>
                        ))}
                    </div>
                )}
                <ul className="-mx-1 max-h-[38vh] overflow-y-auto md:max-h-none md:min-h-0 md:flex-1">
                    {shown.map((it) => (
                        <li key={it.id}>
                            <button type="button" onClick={() => setPickedId(it.id)} aria-current={it === cur}
                                className={cn("flex min-h-[44px] w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-sm",
                                    it === cur ? "bg-rose-50 font-bold" : "hover:bg-[var(--color-hover)]")}>
                                <span className="min-w-0 truncate">{whoOf(it)}</span>
                                <span className="shrink-0 text-xs font-normal text-[var(--color-text-secondary)]">
                                    {it.kind === "GUEST" ? "계정 없음 · " : ""}{when(it)}
                                    {it.edited && <span className="ml-1 rounded bg-amber-50 px-1 text-amber-700">수정됨</span>}
                                </span>
                            </button>
                        </li>
                    ))}
                    {!shown.length && <li className="px-2.5 py-3 text-sm text-[var(--color-text-muted)]">맞는 응답이 없어요</li>}
                </ul>
            </aside>

            {cur && (
                <section aria-label="응답 내용" className={cn(card, "flex min-w-0 max-w-[640px] flex-1 flex-col gap-4 md:p-6")}>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex min-w-0 flex-col gap-0.5">
                            <span className="break-words text-lg font-bold">{whoOf(cur)}</span>
                            <span className="text-xs text-[var(--color-text-secondary)]">
                                {when(cur)} 제출{cur.edited ? " · 수정됨" : ""} · {idx + 1}/{shown.length}
                            </span>
                        </div>
                        <span className="flex gap-1.5">
                            <button type="button" aria-label="이전 응답" disabled={idx <= 0} onClick={() => go(-1)}
                                className="flex h-11 w-11 items-center justify-center rounded-xl border border-[var(--color-border)] disabled:opacity-30 md:h-10 md:w-10">
                                <ChevronLeft className="h-4 w-4" />
                            </button>
                            <button type="button" aria-label="다음 응답" disabled={idx >= shown.length - 1} onClick={() => go(1)}
                                className="flex h-11 w-11 items-center justify-center rounded-xl border border-[var(--color-border)] disabled:opacity-30 md:h-10 md:w-10">
                                <ChevronRight className="h-4 w-4" />
                            </button>
                        </span>
                    </div>
                    {qs.map((q) => {
                        const t = answerText(q, cur.answers[q.id], names);
                        return (
                            <div key={q.id} className="flex flex-col gap-1">
                                <span className="text-[13px] text-[var(--color-text-secondary)]">{q.title || "제목 없는 질문"}</span>
                                {t && q.type === "file" ? <FileLinks sid={s.id} answer={cur.answers[q.id]} files={files} />
                                    : t ? <span className={cn("whitespace-pre-wrap break-words text-[15px]", q.type !== "long" && "font-bold")}>{t}</span>
                                    : <span className="text-sm text-[var(--color-text-muted)]">답 안 함</span>}
                            </div>
                        );
                    })}
                    {manage && <div className="flex justify-end border-t border-[var(--color-border)] pt-3.5">
                        <button type="button" onClick={remove} disabled={del.isPending}
                            className="h-11 rounded-xl border border-[var(--color-border)] px-3.5 text-[13px] hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700 disabled:opacity-50 md:h-10">
                            이 응답 지우기
                        </button>
                    </div>}
                    {anon && <p className="text-xs text-[var(--color-text-secondary)]">
                        익명 설문이라 이름·제출 시각 없이 "응답 1, 응답 2…"와 날짜만 보여요.
                    </p>}
                </section>
            )}
        </div>
    );
}
