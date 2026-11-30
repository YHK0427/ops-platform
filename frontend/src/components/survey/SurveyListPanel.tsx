import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { ChevronRight, RotateCcw, Trash2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { useCanManage, useDeleteSurvey, useManageSurveys, useSurveyAction } from "@/hooks/useSurveys";
import type { Anonymity, SurveyListItem, SurveyStatus } from "@/types/survey";

type Filter = "open" | "draft" | "closed" | "trash";
const GROUPS: Record<Exclude<Filter, "trash">, SurveyStatus[]> = {
    open: ["OPEN", "PAUSED"], draft: ["DRAFT", "SCHEDULED"], closed: ["CLOSED"],
};
const FILTER_LABEL: Record<Filter, string> = { open: "응답 받는 중", draft: "작성 중", closed: "마감", trash: "휴지통" };
const STATUS: Record<SurveyStatus, [string, string]> = {
    DRAFT: ["작성 중", "bg-gray-100 text-gray-600"],
    SCHEDULED: ["예약됨", "bg-sky-50 text-sky-700"],
    OPEN: ["응답 받는 중", "bg-emerald-50 text-emerald-700"],
    PAUSED: ["잠시 멈춤", "bg-amber-50 text-amber-700"],
    CLOSED: ["마감", "bg-gray-100 text-gray-500"],
};
const ANON: Record<Anonymity, string> = { NAMED: "실명", ANON: "익명", ANON_STRICT: "완전 익명" };
const DOW = "일월화수목금토";
function when(iso: string | null) {
    if (!iso) return null;
    const d = new Date(iso), now = new Date();
    const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
    if (d.toDateString() === now.toDateString()) return `오늘 ${hm}`;
    return `${d.getMonth() + 1}/${d.getDate()}(${DOW[d.getDay()]}) ${hm}`;
}

function Row({ s, trash }: { s: SurveyListItem; trash: boolean }) {
    const nav = useNavigate();
    const del = useDeleteSurvey();
    const restore = useSurveyAction(s.id, "restore");
    const manage = useCanManage();
    // 휴지통 설문은 상태와 상관없이 응답을 안 받는다 — "응답 받는 중"처럼 보이지 않게
    const [label, cls] = trash ? ["휴지통", "bg-gray-100 text-gray-500"] : STATUS[s.status];
    const title = s.title || "제목 없는 설문";
    const responses = s.target_count ? <><b className="tabular-nums">{s.response_count}</b> / {s.target_count}명</>
        : <><b className="tabular-nums">{s.response_count}</b>명 응답</>;
    const close = s.status === "SCHEDULED" ? `${when(s.opens_at)} 시작` : s.closes_at ? `${when(s.closes_at)} 마감` : "마감 없음";
    const remove = () => {
        const msg = s.response_count
            ? `'${title}'에 응답이 ${s.response_count}개 있어요. 휴지통으로 옮길까요? (30일 뒤 완전히 지워져요)`
            : `'${title}'을(를) 지울까요?`;
        if (!confirm(msg)) return;
        del.mutate(s.id, { onSuccess: () => toast.success(s.response_count ? "휴지통으로 옮겼어요" : "지웠어요") });
    };
    // 응답을 받기 시작한 설문은 결과로, 작성 중·예약은 편집으로 (viewer 는 결과만)
    const started = !manage || s.status === "OPEN" || s.status === "PAUSED" || s.status === "CLOSED";
    const open = () => { if (!trash) nav(`/surveys/${s.id}/${started ? "results" : "edit"}`); };
    return (
        <li className="flex items-stretch rounded-2xl border border-gray-200 bg-white shadow-sm transition-colors hover:border-gray-300">
            <button type="button" onClick={open} disabled={trash} aria-label={`${title} 열기`}
                className="flex min-w-0 flex-1 flex-col gap-1 px-4 py-3 text-left md:grid md:grid-cols-[minmax(0,1fr)_120px_120px_120px_150px] md:items-center md:gap-4">
                <span className="flex min-w-0 items-center gap-2">
                    <span className={cn("min-w-0 truncate font-bold", !s.title && "font-normal text-gray-400")}>{title}</span>
                </span>
                <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-gray-500 md:contents">
                    <span className={cn("w-fit rounded-full px-2 py-0.5 text-[11px] font-semibold", cls)}>{label}</span>
                    <span className="md:text-sm">{s.team_based ? "팀별" : "일반"} · {ANON[s.anonymity]}</span>
                    <span className="md:text-sm">{responses}</span>
                    <span className="md:text-sm">{trash ? `${when(s.deleted_at)} 지움` : close}</span>
                </span>
            </button>
            {!manage ? (
                <div className="hidden shrink-0 items-center pl-11 pr-1 md:flex"><ChevronRight className="mr-2 h-4 w-4 text-gray-300" aria-hidden /></div>
            ) : trash ? (
                <button type="button" onClick={() => restore.mutate(undefined, { onSuccess: () => toast.success("되살렸어요") })}
                    className="flex shrink-0 items-center gap-1 px-4 text-sm font-semibold text-[var(--color-accent)] hover:bg-gray-50">
                    <RotateCcw className="h-4 w-4" />되살리기
                </button>
            ) : (
                <div className="flex shrink-0 items-center pr-1">
                    <button type="button" onClick={remove} aria-label={`${title} 지우기`} title="지우기"
                        className="flex h-11 w-11 items-center justify-center rounded-lg text-gray-400 hover:bg-rose-50 hover:text-rose-600">
                        <Trash2 className="h-4 w-4" />
                    </button>
                    <ChevronRight className="mr-2 hidden h-4 w-4 text-gray-300 md:block" aria-hidden />
                </div>
            )}
        </li>
    );
}

/** 공지 화면의 "설문" 탭 — 상태별 목록 */
export function SurveyListPanel({ onNew }: { onNew: () => void }) {
    const { data: all = [], isLoading } = useManageSurveys();
    const { data: trash = [] } = useManageSurveys("TRASH");
    const manage = useCanManage();
    const count = (f: Exclude<Filter, "trash">) => all.filter((s) => GROUPS[f].includes(s.status)).length;
    const [picked, setPicked] = useState<Filter | null>(null);
    // 처음엔 받는 중 → 작성 중 → 마감 순으로 비어 있지 않은 칸
    const filter: Filter = picked ?? ((["open", "draft", "closed"] as const).find((f) => count(f) > 0) ?? "draft");
    const rows = filter === "trash" ? trash : all.filter((s) => GROUPS[filter].includes(s.status));

    return (
        <div>
            {!isLoading && !!(all.length || trash.length) && <div role="tablist" aria-label="설문 상태" className="mb-3 flex flex-wrap gap-2">
                {(["open", "draft", "closed", "trash"] as Filter[]).map((f) => {
                    const n = f === "trash" ? trash.length : count(f);
                    if (f === "trash" && !n) return null;
                    return (
                        <button key={f} type="button" role="tab" aria-selected={filter === f} onClick={() => setPicked(f)}
                            className={cn("h-10 rounded-full border px-4 text-sm font-semibold transition-colors",
                                filter === f ? "border-gray-900 bg-gray-900 text-white" : "border-gray-200 bg-white text-gray-600 hover:border-gray-300",
                                f === "trash" && filter !== f && "text-gray-400")}>
                            {FILTER_LABEL[f]} <span className="tabular-nums">{n}</span>
                        </button>
                    );
                })}
            </div>}
            {isLoading ? (
                <div className="py-20 text-center text-sm text-gray-400">불러오는 중…</div>
            ) : !rows.length ? (
                <div className="flex flex-col items-center gap-3 py-16 text-center text-sm text-gray-400">
                    {filter === "trash" ? "휴지통이 비어 있어요" : !all.length ? (
                        <>
                            아직 만든 설문이 없어요. 구글폼 대신 여기서 만들고 응답을 모아요.
                            {manage && <button type="button" onClick={onNew}
                                className="h-10 rounded-xl bg-[var(--color-accent)] px-4 text-sm font-semibold text-white hover:opacity-90">
                                새 설문 만들기
                            </button>}
                        </>
                    ) : `${FILTER_LABEL[filter]} 설문이 없어요`}
                </div>
            ) : (
                <>
                    <div className="hidden px-4 pb-1.5 text-xs text-gray-400 md:grid md:grid-cols-[minmax(0,1fr)_120px_120px_120px_150px_56px] md:gap-4">
                        <span>제목</span><span>상태</span><span>방식</span><span>응답</span><span>{filter === "trash" ? "지운 날" : "마감"}</span><span />
                    </div>
                    <ul className="space-y-2">{rows.map((s) => <Row key={s.id} s={s} trash={filter === "trash"} />)}</ul>
                </>
            )}
        </div>
    );
}
