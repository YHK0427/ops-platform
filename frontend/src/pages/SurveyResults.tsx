import { useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { ChevronLeft, MoreHorizontal } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
    apiErrorMessage, downloadSurveyExcel, useSurvey, useSurveyAction, useSurveyResponses, useSurveyResults,
} from "@/hooks/useSurveys";
import { StatsCard, Summary } from "@/components/survey/results/Summary";
import { ByQuestion } from "@/components/survey/results/ByQuestion";
import { PerPerson } from "@/components/survey/results/PerPerson";
import { RewardDialog } from "@/components/survey/results/RewardDialog";

type Tab = "summary" | "question" | "person";
const TABS: [Tab, string][] = [["summary", "요약"], ["question", "질문별"], ["person", "한 명씩"]];
const ANON_NOTE = {
    ANON: "익명 설문 — 이름 대신 \"응답 1, 응답 2…\"로 보여요.",
    ANON_STRICT: "완전 익명 설문 — 운영진도 누가 무엇을 골랐는지 볼 수 없어요. 낸 사람 수와 안 낸 사람만 보여요.",
} as const;

const btn = "h-11 rounded-xl border border-[var(--color-border)] bg-white px-4 text-sm hover:bg-[var(--color-hover)] disabled:opacity-50";

export default function SurveyResults() {
    const id = Number(useParams().id);
    const nav = useNavigate();
    const [sp, setSp] = useSearchParams();
    const tab = (TABS.find(([t]) => t === sp.get("tab"))?.[0] ?? "summary") as Tab;
    const setTab = (t: Tab) => setSp(t === "summary" ? {} : { tab: t }, { replace: true });
    const { data: s, error: sErr } = useSurvey(id);
    const { data: r, error: rErr } = useSurveyResults(id);
    const { data: resp } = useSurveyResponses(id);
    const close = useSurveyAction(id, "close");
    const [rewardOpen, setRewardOpen] = useState(false);
    const [menuOpen, setMenuOpen] = useState(false);

    if (sErr || rErr) return <div className="p-10 text-center text-sm text-[var(--color-text-muted)]">{apiErrorMessage(sErr ?? rErr, "설문을 불러오지 못했어요")}</div>;
    if (!s || !r) return <div className="p-10 text-center text-sm text-[var(--color-text-muted)]">불러오는 중…</div>;

    const trashed = !!s.deleted_at;
    const canClose = !trashed && (r.status === "OPEN" || r.status === "PAUSED");
    const excel = () => { setMenuOpen(false); downloadSurveyExcel(id, s.title).catch((e) => toast.error(apiErrorMessage(e))); };
    const closeNow = () => {
        setMenuOpen(false);
        if (!confirm("지금 마감할까요? 더 이상 응답을 받지 않아요.")) return;
        close.mutate(undefined, { onSuccess: () => toast.success("마감했어요") });
    };
    const names = resp?.names ?? { members: {}, users: {} };
    const items = resp?.items ?? [];
    const anon = r.anonymity !== "NAMED";

    return (
        <div className="min-h-dvh bg-[var(--color-base)]">
            <header className="sticky top-0 z-20 border-b border-[var(--color-border-subtle)] bg-white/90 backdrop-blur-md">
                <div className="mx-auto flex min-h-[56px] max-w-[1280px] items-center gap-2 px-1 md:min-h-[64px] md:gap-3 md:px-6">
                    <button type="button" onClick={() => nav("/announcements?tab=survey")} aria-label="설문 목록으로"
                        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg hover:bg-[var(--color-hover)]">
                        <ChevronLeft className="h-5 w-5" />
                    </button>
                    <span className="hidden min-w-0 flex-1 truncate text-base font-bold md:block">{s.title || "제목 없는 설문"}</span>
                    <div role="tablist" aria-label="보기" className="mx-auto flex rounded-lg bg-[var(--color-muted)] p-1 md:mx-0">
                        <Link to={`/surveys/${id}/edit`} role="tab" aria-selected={false}
                            className="flex h-8 items-center rounded-md px-3.5 text-sm text-[var(--color-text-secondary)] md:h-9">편집</Link>
                        <span role="tab" aria-selected className="flex h-8 items-center rounded-md bg-white px-3.5 text-sm font-bold shadow-sm md:h-9">결과</span>
                    </div>
                    <Popover open={menuOpen} onOpenChange={setMenuOpen}>
                        <PopoverTrigger asChild>
                            <button type="button" aria-label="더보기 — 엑셀로 받기, 지금 마감"
                                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg hover:bg-[var(--color-hover)] md:hidden">
                                <MoreHorizontal className="h-5 w-5" />
                            </button>
                        </PopoverTrigger>
                        <PopoverContent align="end" className="flex w-48 flex-col p-1.5">
                            <button type="button" onClick={excel} className="h-11 rounded-md px-3 text-left text-sm hover:bg-[var(--color-hover)]">엑셀로 받기</button>
                            {canClose && <button type="button" onClick={closeNow} className="h-11 rounded-md px-3 text-left text-sm hover:bg-[var(--color-hover)]">지금 마감</button>}
                        </PopoverContent>
                    </Popover>
                </div>
            </header>

            <main className="mx-auto flex w-full max-w-[960px] flex-col gap-3 px-3.5 pb-16 pt-3.5 md:gap-4 md:px-6 md:pt-7">
                <h1 className="break-words text-lg font-bold md:hidden">{s.title || "제목 없는 설문"}</h1>
                {trashed && <p role="status" className="rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900">휴지통에 있는 설문이에요. 설문 목록의 휴지통에서 되살릴 수 있어요.</p>}
                <StatsCard s={s} r={r} />
                <div role="tablist" aria-label="결과 보기" className="flex gap-1.5">
                    {TABS.map(([t, label]) => (
                        <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)}
                            className={cn("h-10 rounded-full px-4 text-sm", tab === t ? "bg-gray-900 font-semibold text-white" : "border border-[var(--color-border)] bg-white text-gray-700")}>
                            {label}
                        </button>
                    ))}
                </div>
                {anon && <p className="text-[13px] text-[var(--color-text-secondary)]">{ANON_NOTE[r.anonymity as keyof typeof ANON_NOTE]}</p>}

                {tab === "summary" && <Summary s={s} r={r} />}
                {tab === "question" && <ByQuestion s={s} r={r} items={items} names={names} />}
                {tab === "person" && <PerPerson s={s} items={items} names={names} anon={anon} />}

                <div className="flex flex-wrap justify-end gap-2 pt-1">
                    <button type="button" onClick={excel} className={cn(btn, "hidden md:block")}>엑셀로 받기</button>
                    {canClose && <button type="button" onClick={closeNow} disabled={close.isPending}
                        className="hidden h-11 rounded-xl bg-gray-900 px-4 text-sm font-bold text-white hover:opacity-90 disabled:opacity-50 md:block">지금 마감</button>}
                    <button type="button" onClick={() => setRewardOpen(true)} disabled={r.status !== "CLOSED" || trashed}
                        className="flex h-11 w-full items-center justify-center rounded-xl bg-[var(--color-accent)] px-4 text-sm font-bold text-white hover:opacity-90 disabled:opacity-40 md:w-auto">
                        상점 주기{r.status !== "CLOSED" && <span className="ml-1.5 text-xs font-normal">(마감 후)</span>}
                    </button>
                </div>
            </main>
            {r.status === "CLOSED" && <RewardDialog s={s} r={r} open={rewardOpen} onOpenChange={setRewardOpen} />}
        </div>
    );
}
