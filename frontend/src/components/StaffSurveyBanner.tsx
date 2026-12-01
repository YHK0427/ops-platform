import { useNavigate } from "react-router-dom";
import { ChevronRight, ClipboardCheck } from "lucide-react";
import { useMySurveys } from "@/hooks/useSurveys";
import { closeLabel, closesSoon } from "@/components/survey/answer/SurveyAnswerFlow";

/** 대시보드 — 운영진을 대상으로 고른 설문(기수원+운영진·고른 사람) 중 아직 안 한 것. 없으면 안 보임.
 *  "링크 있는 누구나"는 운영진에게 받으려는 게 아니라서 뺀다 */
export function StaffSurveyBanner() {
    const navigate = useNavigate();
    const { data } = useMySurveys(true);
    // 기수원 홈 배너와 같은 기준: 받는 중(멈춤 제외), 마감 가까운 것부터
    const live = (data?.pending ?? []).filter((s) => s.status === "OPEN" && s.audience !== "ANYONE")
        .sort((a, b) => (a.closes_at ?? "9999").localeCompare(b.closes_at ?? "9999"));
    if (!live.length) return null;
    return (
        <section className="rounded-2xl border border-violet-200 bg-violet-50 p-4">
            <p className="mb-2 flex items-center gap-2 text-[15px] font-bold text-violet-800">
                <ClipboardCheck className="h-5 w-5 shrink-0" />내가 응답할 설문 {live.length}개
            </p>
            <ul className="space-y-1.5">
                {live.map((s) => (
                    <li key={s.id}>
                        <button type="button" onClick={() => navigate(`/surveys/${s.id}/answer`)}
                            className="flex min-h-11 w-full min-w-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-xl bg-white px-3 py-2 text-left text-sm shadow-sm hover:bg-violet-100/60">
                            <span className="min-w-0 flex-1 font-semibold text-gray-900 [overflow-wrap:anywhere]">{s.title || "(제목 없음)"}</span>
                            {s.closes_at && (
                                <span className={`shrink-0 text-[13px] ${closesSoon(s.closes_at) ? "font-bold text-rose-700" : "text-gray-500"}`}>
                                    {closeLabel(s.closes_at)} 마감
                                </span>
                            )}
                            <span className="flex shrink-0 items-center font-semibold text-violet-700">응답하기<ChevronRight className="h-4 w-4" /></span>
                        </button>
                    </li>
                ))}
            </ul>
        </section>
    );
}
