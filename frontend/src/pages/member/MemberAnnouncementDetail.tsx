import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import memberApi from "@/lib/memberApi";
import { useQueryClient } from "@tanstack/react-query";
import { memberAnnKeys } from "@/hooks/useMemberAnnouncements";
import RichContent from "@/components/RichContent";
import AnnouncementReactions from "@/components/AnnouncementReactions";
import AnnouncementComments from "@/components/AnnouncementComments";
import { ArrowLeft, Megaphone } from "lucide-react";
import ShareButton from "@/components/ShareButton";
import { SurveyAnswerFlow, closeLabel, memberDraftKey } from "@/components/survey/answer/SurveyAnswerFlow";
import { SurveyFileContext } from "@/components/survey/questions/common";
import { uploadSurveyFile, useMySurvey, useSubmitResponse } from "@/hooks/useSurveys";
import { useMemberAuth } from "@/context/MemberAuthContext";
import type { AttachedSurvey } from "@/types/survey";

interface Announcement {
    id: number;
    title: string;
    content: string;
    created_by: string | null;
    created_at: string;
    tags?: string[] | null;
    reactions?: Record<string, number>;
    my_reactions?: string[];
    share_path?: string | null;
    view_count?: number;
    survey?: AttachedSurvey | null;
}

function formatDate(iso: string) {
    const d = new Date(iso);
    return `${d.getFullYear()}년 ${d.getMonth() + 1}월 ${d.getDate()}일 ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export default function MemberAnnouncementDetail() {
    const { id } = useParams<{ id: string }>();
    const navigate = useNavigate();
    const [ann, setAnn] = useState<Announcement | null>(null);
    const [loading, setLoading] = useState(true);
    const [notFound, setNotFound] = useState(false);

    const qc = useQueryClient();

    useEffect(() => {
        setLoading(true);
        memberApi
            .get<Announcement>(`/notifications/announcements/${id}`)
            .then(({ data }) => {
                setAnn(data);
                // 이 GET 으로 서버에 읽음이 기록된다 — 목록 캐시를 무효화해야
                // 홈 배너·탭 뱃지·목록의 안읽음 표시가 같이 사라진다.
                qc.invalidateQueries({ queryKey: memberAnnKeys.list() });
            })
            .catch(() => setNotFound(true))
            .finally(() => setLoading(false));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [id]);

    return (
        <main className="mx-auto max-w-lg px-4 py-4">
            <button
                onClick={() => navigate("/member/announcements")}
                className="inline-flex items-center gap-1 text-sm text-gray-500 hover:text-gray-800 mb-3"
            >
                <ArrowLeft className="w-4 h-4" /> 공지 목록
            </button>

            {loading ? (
                <div className="py-20 text-center text-sm text-gray-400">불러오는 중…</div>
            ) : notFound || !ann ? (
                <div className="py-20 text-center text-sm text-gray-400">공지를 찾을 수 없어요</div>
            ) : (
                <article className="rounded-2xl border border-gray-200 bg-white p-5 shadow-sm">
                    <div className="flex items-center gap-1.5 text-rose-500 text-xs font-semibold mb-2">
                        <Megaphone className="w-4 h-4" /> 공지
                        {ann.share_path && (
                            <ShareButton className="ml-auto" compact path={ann.share_path} title={ann.title} />
                        )}
                    </div>
                    <h1 className="text-xl font-bold text-gray-900 break-words">{ann.title}</h1>
                    <p className="text-[12px] text-gray-400 mt-1.5">
                        {formatDate(ann.created_at)}
                        {ann.created_by ? ` · ${ann.created_by}` : ""}
                        {ann.view_count != null ? ` · 조회 ${ann.view_count}` : ""}
                    </p>
                    {ann.tags && ann.tags.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 mt-2">
                            {ann.tags.map((t) => (
                                <span key={t} className="px-2 py-0.5 rounded-full bg-rose-50 text-rose-500 text-xs font-medium">#{t}</span>
                            ))}
                        </div>
                    )}
                    <div className="pb-4 border-b border-gray-100" />
                    <RichContent html={ann.content} className="mt-4 text-[15px]" />
                    {ann.survey && <AttachedSurveyBox s={ann.survey} />}
                    <div className="mt-5 pt-4 border-t border-gray-100">
                        <p className="text-xs text-gray-400 mb-2">이 공지에 반응 남기기</p>
                        <AnnouncementReactions
                            announcementId={ann.id}
                            reactions={ann.reactions || {}}
                            myReactions={ann.my_reactions || []}
                        />
                    </div>
                    <div className="mt-5 pt-4 border-t border-gray-100">
                        <AnnouncementComments announcementId={ann.id} />
                    </div>
                </article>
            )}
        </main>
    );
}

/** 공지에 붙은 설문 — 질문 1개면 여기서 바로 답하고, 여러 개면 설문 화면으로 */
function AttachedSurveyBox({ s }: { s: AttachedSurvey }) {
    const navigate = useNavigate();
    const { member, logout } = useMemberAuth();
    const inline = s.is_target && s.question_count === 1;
    const q = useMySurvey(inline ? s.id : undefined);
    const submit = useSubmitResponse(s.id);
    const file = useMemo(() => ({ upload: (qid: string, f: File) => uploadSurveyFile(s.id, qid, f) }), [s.id]);
    const head = (
        <p className="text-xs font-bold text-violet-700">
            설문{s.closes_at && !s.deleted ? ` · ${closeLabel(s.closes_at)} 마감` : ""}
        </p>
    );
    if (s.deleted || !s.is_target) {
        const why = s.deleted ? "삭제된 설문이에요" : s.status === "DRAFT" || s.status === "SCHEDULED" ? "아직 응답을 받기 전이에요" : "응답 대상이 아니에요";
        return (
            <section aria-label="설문" className="mt-5 rounded-2xl border border-dashed border-gray-300 p-4">
                {!s.deleted && <p className="font-bold text-[15px] text-gray-900 break-words">{s.title}</p>}
                <p className="mt-1 text-sm text-gray-500">{why}</p>
            </section>
        );
    }
    if (!inline) {
        return (
            <section aria-label="설문" className="mt-5 flex items-center justify-between gap-3 rounded-2xl border border-violet-200 bg-violet-50/50 p-4">
                <span className="min-w-0 space-y-1">
                    {head}
                    <span className="block font-bold text-[15px] text-gray-900 break-words">{s.title}</span>
                    <span className="block text-xs text-gray-500">질문 {s.question_count}개</span>
                </span>
                <button onClick={() => navigate(`/member/surveys/${s.id}`)}
                    className="h-11 shrink-0 rounded-xl bg-gray-900 px-4 text-sm font-bold text-white">
                    설문 열기
                </button>
            </section>
        );
    }
    return (
        <section aria-label="설문" className="mt-5 space-y-2.5 rounded-2xl border-[1.5px] border-violet-300 bg-violet-50/40 p-3">
            <div className="px-1">{head}</div>
            {q.data ? (
                <SurveyFileContext.Provider value={file}>
                    <SurveyAnswerFlow compact survey={q.data}
                        onSubmit={(a) => submit.mutateAsync(a)} onReload={() => q.refetch()}
                        draftKey={memberDraftKey(member?.member_id, s.id)}
                        nameField={member ? { name: member.name, onLogout: () => { logout(); navigate("/login", { replace: true }); } } : null} />
                </SurveyFileContext.Provider>
            ) : (
                <p className="py-6 text-center text-sm text-gray-400">{q.isError ? "설문을 불러오지 못했어요" : "불러오는 중…"}</p>
            )}
        </section>
    );
}
