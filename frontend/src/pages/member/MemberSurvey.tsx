import { useMemo } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { X } from "lucide-react";
import { SurveyAnswerFlow, memberDraftKey } from "@/components/survey/answer/SurveyAnswerFlow";
import { SurveyFileContext } from "@/components/survey/questions/common";
import { apiErrorMessage, uploadSurveyFile, useMySurvey, useSubmitResponse } from "@/hooks/useSurveys";
import { useMemberAuth } from "@/context/MemberAuthContext";
import { useAuth } from "@/context/AuthContext";

interface PageProps {
    staff: boolean;
    draftKey: (surveyId: number) => string;
    name?: string;
    onLogout: () => void;
    home: string;
    list: string;
}

function SurveyAnswerPage({ staff, draftKey, name, onLogout, home, list }: PageProps) {
    const { id } = useParams<{ id: string }>();
    const sid = Number(id);
    const nav = useNavigate();
    const from = useSearchParams()[0].get("from");
    const q = useMySurvey(sid, staff);
    const submit = useSubmitResponse(sid, staff);
    const file = useMemo(() => ({ upload: (qid: string, f: File) => uploadSurveyFile(sid, qid, f, staff) }), [sid, staff]);
    // 앱 안에서 들어왔으면 뒤로, 링크·푸시로 바로 열었으면 목록으로
    const close = () => ((window.history.state?.idx ?? 0) > 0 ? nav(-1) : nav(list));

    if (q.isLoading) return <div className="flex min-h-dvh items-center justify-center bg-gray-50 text-sm text-gray-400">불러오는 중…</div>;
    if (!q.data) {
        return (
            <div className="flex min-h-dvh flex-col bg-gray-50">
                <header className="flex h-14 items-center border-b border-gray-200 bg-white pl-1">
                    <button type="button" aria-label="닫기" onClick={close} className="flex h-11 w-11 items-center justify-center"><X className="h-5 w-5" /></button>
                </header>
                <p className="px-6 pt-24 text-center text-sm text-gray-500">{apiErrorMessage(q.error, "설문을 불러오지 못했어요.")}</p>
                {/* 누구나 링크(/f/…)로 왔는데 이 계정으로는 못 여는 설문(다른 기수·대상 아님) — 계정 없이 답하기 */}
                {from && (
                    <button type="button" onClick={() => nav(`/f/${encodeURIComponent(from)}?guest=1`, { replace: true })}
                        className="mx-auto mt-5 h-12 rounded-2xl bg-rose-600 px-6 font-bold text-white">
                        링크로 답하기
                    </button>
                )}
            </div>
        );
    }
    return (
        <SurveyFileContext.Provider value={file}>
            <SurveyAnswerFlow
                key={sid}
                survey={q.data}
                onSubmit={(a) => submit.mutateAsync(a)}
                onReload={() => q.refetch()}
                draftKey={draftKey(sid)}
                nameField={name ? { name, onLogout } : null}
                onClose={close}
                onHome={() => nav(home)}
            />
        </SurveyFileContext.Provider>
    );
}

/** /member/surveys/:id — 기수원 응답 화면 */
export default function MemberSurvey() {
    const { member, logout } = useMemberAuth();
    const nav = useNavigate();
    return (
        <SurveyAnswerPage staff={false} draftKey={(sid) => memberDraftKey(member?.member_id, sid)} name={member?.name}
            onLogout={() => { logout(); nav("/login", { replace: true }); }}
            home="/member" list="/member/announcements?tab=survey" />
    );
}

/** /surveys/:id/answer — 운영진이 응답 대상인 설문에 답하는 화면 (같은 응답 API, 운영진 토큰) */
export function StaffSurveyAnswer() {
    const { user, logout } = useAuth();
    const nav = useNavigate();
    return (
        <SurveyAnswerPage staff draftKey={(sid) => `survey_draft:u${user?.username}:${sid}`} name={user?.display_name}
            onLogout={() => { logout(); nav("/login", { replace: true }); }}
            home="/announcements?tab=survey" list="/announcements?tab=survey" />
    );
}
