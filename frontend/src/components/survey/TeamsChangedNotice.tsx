import { toast } from "sonner";
import { useSurveyAction } from "@/hooks/useSurveys";
import type { Survey } from "@/types/survey";

/**
 * 명세 10장 — 시작 뒤 세션 팀이 바뀌면 운영진에게 알린다. 응답이 없으면 다시 불러오기, 있으면 막는다(받은 표가 엉켜서).
 * 편집기·결과 화면 공통. manage=false(열람 전용)면 버튼 없이 안내만.
 */
export function TeamsChangedNotice({ s, manage = true }: { s: Survey; manage?: boolean }) {
    const act = useSurveyAction(s.id, "refresh-snapshot");
    if (!s.teams_changed) return null;
    const n = s.response_count ?? 0;
    return (
        <div role="status" className="flex flex-col gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 md:flex-row md:items-center">
            <p className="min-w-0 flex-1 leading-relaxed">
                <b>팀 구성이 바뀌었어요.</b>{" "}
                {n ? `응답이 ${n}개 있어 이 설문은 시작할 때 팀 그대로 가요.` : "다시 불러오면 지금 팀대로 바뀌어요."}
            </p>
            {manage && !n && (
                <button type="button" disabled={act.isPending}
                    onClick={() => act.mutate(undefined, { onSuccess: () => toast.success("지금 팀 구성으로 다시 불러왔어요") })}
                    className="h-11 shrink-0 rounded-lg border border-amber-300 bg-white px-4 text-sm font-semibold hover:bg-amber-100 disabled:opacity-50">
                    {act.isPending ? "불러오는 중…" : "다시 불러오기"}
                </button>
            )}
        </div>
    );
}
