import { useMemo } from "react";
import { Link, Navigate, useParams } from "react-router-dom";
import { LogIn } from "lucide-react";
import { SurveyAnswerFlow } from "@/components/survey/answer/SurveyAnswerFlow";
import { SurveyFileContext } from "@/components/survey/questions/common";
import { apiErrorMessage, uploadPublicSurveyFile, usePublicSurvey, useSubmitPublicResponse } from "@/hooks/useSurveys";
import { getMemberToken } from "@/lib/memberApi";
import { getToken } from "@/lib/api";

/** /f/:token — 링크로 여는 설문. 로그인돼 있으면 그 계정 응답 화면으로, 아니면 계정 없이(이 기기 토큰) 응답. */
export default function PublicSurvey() {
    const { token = "" } = useParams<{ token: string }>();
    const q = usePublicSurvey(token);
    const submit = useSubmitPublicResponse(token);
    const file = useMemo(() => ({ upload: (qid: string, f: File) => uploadPublicSurveyFile(token, qid, f) }), [token]);
    const d = q.data;

    if (q.isLoading) return <div className="flex min-h-dvh items-center justify-center bg-gray-50 text-sm text-gray-400">불러오는 중…</div>;
    if (!d) {
        return <p className="min-h-dvh bg-gray-50 px-6 py-24 text-center text-sm text-gray-500">{apiErrorMessage(q.error, "설문을 찾을 수 없어요.")}</p>;
    }
    // 로그인한 사람은 계정으로 답한다 (이름 자동·팀 찾기·1인 1회)
    if (getMemberToken()) return <Navigate to={`/member/surveys/${d.id}`} replace />;
    if (getToken()) return <Navigate to={`/surveys/${d.id}/answer`} replace />;
    if ("login_required" in d) {
        return (
            <div className="flex min-h-dvh flex-col items-center justify-center gap-4 bg-gray-50 px-6 text-center">
                <span className="flex h-14 w-14 items-center justify-center rounded-full bg-rose-50 text-rose-600"><LogIn className="h-6 w-6" /></span>
                <h1 className="text-lg font-bold">{d.title || "설문"}</h1>
                <p className="text-sm leading-relaxed text-gray-500">로그인해야 답할 수 있는 설문이에요.<br />OPS 계정으로 로그인해 주세요.</p>
                <Link to={`/login?next=${encodeURIComponent(`/f/${token}`)}`}
                    className="flex h-12 w-full max-w-xs items-center justify-center rounded-2xl bg-rose-600 font-bold text-white">
                    로그인하고 답하기
                </Link>
            </div>
        );
    }
    return (
        <SurveyFileContext.Provider value={file}>
            <SurveyAnswerFlow
                survey={d}
                onSubmit={(answers, guest_name) => submit.mutateAsync({ answers, guest_name })}
                onReload={() => q.refetch()}
                draftKey={`survey_draft:g:${token}`}
            />
        </SurveyFileContext.Provider>
    );
}
