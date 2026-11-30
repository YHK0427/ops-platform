import { TeamsChangedNotice } from "@/components/survey/TeamsChangedNotice";
import { useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { ChevronLeft, Info, MoreHorizontal } from "lucide-react";
import { isAxiosError } from "axios";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
    AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
    apiErrorMessage, downloadSurveyExcel, useCanManage, useSurvey, useSurveyAction, useSurveyResponses, useSurveyResults,
} from "@/hooks/useSurveys";
import type { Anonymity, SurveyStatus } from "@/types/survey";
import { StatsCard, Summary, useRemind } from "@/components/survey/results/Summary";
import { ByQuestion } from "@/components/survey/results/ByQuestion";
import { PerPerson } from "@/components/survey/results/PerPerson";
import { RewardDialog } from "@/components/survey/results/RewardDialog";

type Tab = "summary" | "question" | "person";
const TABS: [Tab, string][] = [["summary", "요약"], ["question", "질문별"], ["person", "한 명씩"]];
const STATUS: Record<SurveyStatus, [string, string]> = {
    DRAFT: ["작성 중", "bg-gray-100 text-gray-600"],
    SCHEDULED: ["예약됨", "bg-sky-50 text-sky-700"],
    OPEN: ["응답 받는 중", "bg-emerald-50 text-emerald-700"],
    PAUSED: ["잠시 멈춤", "bg-amber-50 text-amber-700"],
    CLOSED: ["마감", "bg-gray-100 text-gray-600"],
};
const ANON: Record<Anonymity, [string, string | null]> = {
    NAMED: ["실명", null],
    ANON: ["익명", "이름 대신 \"응답 1, 응답 2…\"로 보여요."],
    ANON_STRICT: ["완전 익명", "답과 사람을 잇지 않아 한 명씩 보기는 없어요. 낸 사람 수와 안 낸 사람만 보여요."],
};
const chip = "inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 text-xs font-semibold";

/** 상태·익명 배지 — 익명 배지는 누르거나(모바일) 올리면(컴퓨터) 안내가 나온다 */
function Badges({ status, anonymity }: { status: SurveyStatus; anonymity: Anonymity }) {
    const [open, setOpen] = useState(false);
    const [label, cls] = STATUS[status];
    const [anon, note] = ANON[anonymity];
    return (
        <span className="flex shrink-0 items-center gap-1.5">
            <span className={cn(chip, cls)}>
                {status === "OPEN" && <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" aria-hidden />}{label}
            </span>
            {note ? (
                <Popover open={open} onOpenChange={setOpen}>
                    <PopoverTrigger asChild>
                        <button type="button" aria-label={`${anon} 설문 — 안내 보기`}
                            onPointerEnter={(e) => e.pointerType === "mouse" && setOpen(true)}
                            onPointerLeave={(e) => e.pointerType === "mouse" && setOpen(false)}
                            // 마우스는 올리면 이미 열려 있다 — 눌러도 닫히지 않게 (터치·키보드는 눌러서 여닫기)
                            onClick={(e) => { if ((e.nativeEvent as PointerEvent).pointerType === "mouse") { e.preventDefault(); setOpen(true); } }}
                            className={cn(chip, "relative bg-violet-50 text-violet-700 after:absolute after:-inset-2.5 after:content-['']")}>
                            {anon}<Info className="h-3 w-3" aria-hidden />
                        </button>
                    </PopoverTrigger>
                    <PopoverContent align="start" className="w-64 p-3 text-[13px] leading-relaxed">
                        <b className="mb-1 block">{anon} 설문</b>{note}
                    </PopoverContent>
                </Popover>
            ) : <span className={cn(chip, "bg-gray-100 text-gray-600")}>{anon}</span>}
        </span>
    );
}

/** blob 으로 받은 오류 본문({detail})에서 메시지 꺼내기 */
async function blobError(e: unknown) {
    const d = isAxiosError(e) ? e.response?.data : null;
    if (d instanceof Blob) {
        try { const j = JSON.parse(await d.text()); if (typeof j.detail === "string") return j.detail; } catch { /* JSON 아님 */ }
    }
    return apiErrorMessage(e, "엑셀을 받지 못했어요. 잠시 뒤 다시 해주세요.");
}

const btn = "flex h-10 shrink-0 items-center rounded-xl border border-[var(--color-border)] bg-white px-3.5 text-sm font-semibold hover:bg-[var(--color-hover)] disabled:opacity-50";
const primary = "flex shrink-0 items-center justify-center rounded-xl bg-[var(--color-accent-hover)] px-4 text-sm font-bold text-white hover:bg-rose-700 disabled:opacity-50";
const item = "flex h-11 items-center rounded-md px-3 text-left text-sm hover:bg-[var(--color-hover)] disabled:opacity-50";

export default function SurveyResults() {
    const id = Number(useParams().id);
    const nav = useNavigate();
    const [sp, setSp] = useSearchParams();
    const picked = (TABS.find(([t]) => t === sp.get("tab"))?.[0] ?? "summary") as Tab;
    const setTab = (t: Tab) => setSp(t === "summary" ? {} : { tab: t }, { replace: true });
    const { data: s, error: sErr } = useSurvey(id);
    const { data: r, error: rErr } = useSurveyResults(id);
    const { data: resp } = useSurveyResponses(id);
    const close = useSurveyAction(id, "close");
    const reenable = useSurveyAction(id, "guest-uploads");
    const remind = useRemind(id);
    const [rewardOpen, setRewardOpen] = useState(false);
    const [askClose, setAskClose] = useState(false);
    const [menuOpen, setMenuOpen] = useState(false);
    const [excelBusy, setExcelBusy] = useState(false);
    const manage = useCanManage();  // viewer 는 결과만 — 편집·마감·다시 받기·상점·알림·응답 지우기 없음

    if (sErr || rErr) return <div className="p-10 text-center text-sm text-[var(--color-text-muted)]">{apiErrorMessage(sErr ?? rErr, "설문을 불러오지 못했어요")}</div>;
    if (!s || !r) return <div className="p-10 text-center text-sm text-[var(--color-text-muted)]">불러오는 중…</div>;

    const trashed = !!s.deleted_at;
    const canClose = manage && !trashed && (r.status === "OPEN" || r.status === "PAUSED");
    const canReward = manage && !trashed && r.status === "CLOSED";
    const non = r.target_count ? r.nonrespondents.length : 0;
    // 모바일 아래 고정 주 버튼 — 받는 중: 알림 / 마감: 상점 주기
    const bar = canReward ? "reward" : manage && r.status === "OPEN" && non > 0 ? "remind" : null;
    const excel = async () => {
        setMenuOpen(false);
        if (excelBusy) return;
        setExcelBusy(true);
        try { await downloadSurveyExcel(id, s.title); } catch (e) { toast.error(await blobError(e)); } finally { setExcelBusy(false); }
    };
    const strict = r.anonymity === "ANON_STRICT";
    const tabs = strict ? TABS.filter(([t]) => t !== "person") : TABS;
    const tab: Tab = strict && picked === "person" ? "summary" : picked;
    const closeNow = () => close.mutate(undefined, { onSuccess: () => { setAskClose(false); toast.success("마감했어요"); } });
    const openReward = canReward ? () => setRewardOpen(true) : undefined;
    const names = resp?.names ?? { members: {}, users: {} };
    const items = resp?.items ?? [];
    const anon = r.anonymity !== "NAMED";
    const title = s.title || "제목 없는 설문";

    return (
        <div className="min-h-dvh bg-[var(--color-base)]">
            <header className="sticky top-0 z-20 border-b border-[var(--color-border-subtle)] bg-white/90 backdrop-blur-md">
                <div className="mx-auto flex min-h-[56px] max-w-[1280px] items-center gap-2 px-1 md:min-h-[64px] md:gap-3 md:px-6">
                    <button type="button" onClick={() => nav("/announcements?tab=survey")} aria-label="설문 목록으로"
                        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg hover:bg-[var(--color-hover)]">
                        <ChevronLeft className="h-5 w-5" />
                    </button>
                    <div className="hidden min-w-0 flex-1 items-center gap-3 md:flex">
                        <span className="min-w-0 truncate text-base font-bold" title={title}>{title}</span>
                        <Badges status={r.status} anonymity={r.anonymity} />
                    </div>
                    <div className="hidden shrink-0 items-center gap-2 md:flex">
                        <button type="button" onClick={excel} disabled={excelBusy} className={btn}>{excelBusy ? "받는 중…" : "엑셀"}</button>
                        {canClose && <button type="button" onClick={() => setAskClose(true)} className={btn}>지금 마감</button>}
                        {canReward && <Link to={`/surveys/${id}/edit`} className={btn}>다시 받기</Link>}
                        {canReward && <button type="button" onClick={() => setRewardOpen(true)} className={cn(primary, "h-10")}>상점 주기</button>}
                        {manage && <span className="mx-1 h-6 w-px bg-[var(--color-border)]" aria-hidden />}
                    </div>
                    {manage ? (
                        <div role="tablist" aria-label="보기" className="mx-auto flex rounded-lg bg-[var(--color-muted)] p-1 md:mx-0">
                            <Link to={`/surveys/${id}/edit`} role="tab" aria-selected={false}
                                className="flex h-9 items-center rounded-md px-3.5 text-sm text-[var(--color-text-secondary)]">편집</Link>
                            <span role="tab" aria-selected className="flex h-9 items-center rounded-md bg-white px-3.5 text-sm font-bold shadow-sm">결과</span>
                        </div>
                    ) : <span className="mx-auto text-sm font-bold md:hidden">결과</span>}
                    <Popover open={menuOpen} onOpenChange={setMenuOpen}>
                        <PopoverTrigger asChild>
                            <button type="button" aria-label={canClose ? "더보기 — 엑셀로 받기, 마감" : "더보기 — 엑셀로 받기"}
                                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg hover:bg-[var(--color-hover)] md:hidden">
                                <MoreHorizontal className="h-5 w-5" />
                            </button>
                        </PopoverTrigger>
                        <PopoverContent align="end" className="flex w-48 flex-col p-1.5">
                            <button type="button" onClick={excel} disabled={excelBusy} className={item}>{excelBusy ? "받는 중…" : "엑셀로 받기"}</button>
                            {canClose && <button type="button" onClick={() => { setMenuOpen(false); setAskClose(true); }} className={item}>지금 마감</button>}
                            {canReward && <Link to={`/surveys/${id}/edit`} className={item}>다시 받기</Link>}
                        </PopoverContent>
                    </Popover>
                </div>
            </header>

            <main className={cn("mx-auto flex w-full max-w-[1120px] flex-col gap-4 px-4 pt-4 md:px-6 md:pb-16 md:pt-8",
                bar ? "pb-[calc(96px+env(safe-area-inset-bottom))]" : "pb-16")}>
                <div className="flex flex-col gap-2 md:hidden">
                    <h1 className="break-words text-lg font-bold">{title}</h1>
                    <Badges status={r.status} anonymity={r.anonymity} />
                </div>
                {trashed && <p role="status" className="rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900">휴지통에 있는 설문이에요. 설문 목록의 휴지통에서 되살릴 수 있어요.</p>}
                {!trashed && <TeamsChangedNotice s={s} manage={manage} />}
                {/* 명세 14장 12번 — 계정 없는 업로드가 한도(1시간 300개 · 5GB)를 넘어 자동으로 멈춤. 확인 뒤 운영진이 다시 켠다 */}
                {s.guest_uploads_blocked && !trashed && (
                    <div role="alert" className="flex flex-col gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 md:flex-row md:items-center">
                        <p className="min-w-0 flex-1 leading-relaxed">
                            <b>계정 없는 사람의 파일 올리기를 자동으로 멈췄어요.</b> 한 시간에 300개 또는 5GB를 넘었어요.
                            이상한 파일이 없는지 확인한 뒤 다시 켜 주세요. 로그인한 사람은 그대로 올릴 수 있어요.
                        </p>
                        {manage && (
                            <button type="button" disabled={reenable.isPending} className={btn}
                                onClick={() => reenable.mutate(undefined, { onSuccess: () => toast.success("파일 올리기를 다시 켰어요") })}>
                                {reenable.isPending ? "켜는 중…" : "다시 켜기"}
                            </button>
                        )}
                    </div>
                )}
                <StatsCard s={s} r={r} />
                <div role="tablist" aria-label="결과 보기" className="flex gap-2">
                    {tabs.map(([t, label]) => (
                        <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)}
                            className={cn("h-11 rounded-full px-4 text-sm md:h-10", tab === t ? "bg-gray-900 font-semibold text-white" : "border border-[var(--color-border)] bg-white text-gray-700")}>
                            {label}
                        </button>
                    ))}
                </div>

                {tab === "summary" && <Summary s={s} r={r} onReward={openReward} />}
                {tab === "question" && <ByQuestion s={s} r={r} items={items} names={names} strict={strict} files={resp?.files ?? {}} onReward={openReward} />}
                {tab === "person" && !strict && <PerPerson s={s} items={items} names={names} anon={anon} files={resp?.files ?? {}} />}
            </main>

            {bar && (
                <div className="fixed inset-x-0 bottom-0 z-20 border-t border-[var(--color-border-subtle)] bg-white/95 px-4 pb-[calc(8px+env(safe-area-inset-bottom))] pt-2 backdrop-blur-md md:hidden">
                    {bar === "reward"
                        ? <button type="button" onClick={() => setRewardOpen(true)} className={cn(primary, "h-12 w-full text-[15px]")}>상점 주기</button>
                        : <button type="button" onClick={remind.send} disabled={remind.pending} className={cn(primary, "h-12 w-full text-[15px]")}>{non}명에게 알림 보내기</button>}
                </div>
            )}

            <AlertDialog open={askClose} onOpenChange={(v) => !close.isPending && setAskClose(v)}>
                <AlertDialogContent className="max-w-sm">
                    <AlertDialogHeader>
                        <AlertDialogTitle>지금 마감할까요?</AlertDialogTitle>
                        <AlertDialogDescription>더는 응답을 받지 않아요. 마감한 뒤에도 다시 열 수 있어요.</AlertDialogDescription>
                    </AlertDialogHeader>
                    <p className="rounded-xl border border-[var(--color-border)] bg-white px-4 py-3 text-sm">
                        응답 <b className="tabular-nums">{r.response_count}명</b>
                        {!!r.target_count && <> · 아직 안 한 사람 <b className="tabular-nums">{non}명</b></>}
                    </p>
                    <AlertDialogFooter>
                        <AlertDialogCancel className="h-11" disabled={close.isPending}>취소</AlertDialogCancel>
                        <button type="button" onClick={closeNow} disabled={close.isPending}
                            className="flex h-11 items-center justify-center rounded-md bg-red-600 px-4 text-sm font-bold text-white hover:bg-red-700 disabled:opacity-50">
                            마감하기
                        </button>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
            {r.status === "CLOSED" && <RewardDialog s={s} r={r} open={rewardOpen} onOpenChange={setRewardOpen} />}
        </div>
    );
}
