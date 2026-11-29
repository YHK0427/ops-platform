import { useNavigate } from "react-router-dom";
import { motion } from "framer-motion";
import { BarChart3, Wallet, ChevronRight, MessageSquareHeart, Megaphone, CalendarCheck, Vote, ClipboardCheck } from "lucide-react";
import { useMySummary } from "@/hooks/useMemberLedger";
import { useOpenFeedbackBoard } from "@/hooks/useLiveFeedback";
import { useUnreadAnnouncements } from "@/hooks/useMemberAnnouncements";
import { HoldSplash } from "@/lib/bootSplash";
import { useMemberOpenVotes } from "@/hooks/useSessionVotes";
import { useMySurveys } from "@/hooks/useSurveys";
import { closeLabel, closesSoon } from "@/components/survey/answer/SurveyAnswerFlow";

export default function MemberHome() {
    const navigate = useNavigate();
    const { data: summary, isLoading } = useMySummary();
    const { data: openBoard } = useOpenFeedbackBoard();
    const { unread, unreadCount } = useUnreadAnnouncements();
    const { data: openVotes } = useMemberOpenVotes();
    const { data: surveys } = useMySurveys();
    // 배너 = 지금 응답 받는 중인 것만 (멈춤 제외 — 서버 pending_count 와 같은 기준)
    // 마감 가까운 것부터 (마감 없는 건 뒤로)
    const liveSurveys = (surveys?.pending ?? []).filter((s) => s.status === "OPEN")
        .sort((a, b) => (a.closes_at ?? "9999").localeCompare(b.closes_at ?? "9999"));
    const vote = openVotes?.[0];
    const voteDone = !!vote && Object.keys(vote.candidates).every((c) => vote.my[c as keyof typeof vote.my]);

    const menu = [
        {
            to: "/member/announcements",
            icon: Megaphone,
            title: "공지사항",
            desc: "공지 · 자료 · 설문",
            color: "from-rose-500 to-pink-600",
        },
        {
            to: "/member/reports",
            icon: BarChart3,
            title: "성장 리포트",
            desc: "초기·후기 평가",
            color: "from-violet-500 to-purple-600",
        },
        {
            to: "/member/feedback",
            icon: MessageSquareHeart,
            title: "실시간 피드백",
            desc: "발표 피드백 보드",
            color: "from-amber-500 to-orange-500",
        },
        {
            to: "/member/ledger",
            icon: Wallet,
            title: "내 점수·장부",
            desc: "상·벌점·디파짓",
            color: "from-sky-500 to-indigo-500",
        },
        {
            to: "/member/attendance",
            icon: CalendarCheck,
            title: "내 출결 · 사유서",
            desc: "출석 현황 · 사유서 제출",
            color: "from-emerald-500 to-teal-600",
        },
    ];

    return (
        <motion.main
            initial={false}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.4, ease: "easeOut" }}
            className="mx-auto w-full max-w-lg px-4 py-6 space-y-5"
        >
            {/* 첫 접속이면 숫자가 '—' 로 비어 보이지 않게 받을 때까지 로고 화면 유지 */}
            {isLoading && <HoldSplash />}
            {/* 오프·오피 투표 — 열리면 새로고침 없이 맨 위에 뜬다(MemberLayout 실시간 신호) */}
            {vote && (
                <motion.button
                    initial={{ opacity: 0, y: -6 }}
                    animate={{ opacity: 1, y: 0 }}
                    whileTap={{ scale: 0.98 }}
                    onClick={() => navigate("/member/vote")}
                    className="w-full flex items-center gap-4 rounded-2xl border border-violet-200 bg-gradient-to-br from-violet-50 to-fuchsia-50 p-4 shadow-sm text-left"
                >
                    <div className="shrink-0 w-11 h-11 rounded-xl bg-gradient-to-br from-violet-500 to-fuchsia-600 flex items-center justify-center text-white">
                        <Vote className="w-5 h-5" />
                    </div>
                    <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-1.5">
                            {!voteDone && (
                                <span className="relative flex h-2 w-2">
                                    <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-violet-400 opacity-75" />
                                    <span className="relative inline-flex h-2 w-2 rounded-full bg-violet-500" />
                                </span>
                            )}
                            <p className="text-sm font-bold text-violet-700">오프·오피 {vote.round > 1 ? "재투표" : "투표"} {voteDone ? "완료" : "진행 중"}</p>
                        </div>
                        <p className="text-xs text-violet-500/80 mt-0.5 [word-break:keep-all] truncate">
                            {voteDone ? "마감 전까지 바꿀 수 있습니다" : "오늘의 프레젠터·PPT에 한 표씩 던져주세요"}
                        </p>
                    </div>
                    <ChevronRight className="w-5 h-5 text-violet-300 shrink-0" />
                </motion.button>
            )}
            {/* 응답할 설문 — 있을 때만. 마감 24시간 안이면 마감 시각이 빨갛게 */}
            {liveSurveys.length > 0 && (
                <motion.button
                    initial={{ opacity: 0, scale: 0.97 }}
                    animate={{ opacity: 1, scale: 1 }}
                    whileTap={{ scale: 0.98 }}
                    onClick={() => navigate("/member/announcements?tab=survey")}
                    className="w-full flex items-start gap-3 rounded-2xl border border-violet-200 bg-violet-50 p-4 shadow-sm text-left"
                >
                    <div className="shrink-0 w-10 h-10 rounded-xl bg-violet-600 flex items-center justify-center text-white">
                        <ClipboardCheck className="w-5 h-5" />
                    </div>
                    <div className="flex-1 min-w-0 space-y-1.5">
                        <p className="text-[15px] font-bold text-violet-800">응답할 설문 {liveSurveys.length}개</p>
                        {liveSurveys.slice(0, 2).map((s) => (
                            <p key={s.id} className="flex justify-between gap-2 text-[13px] text-gray-700">
                                <span className="truncate">{s.title}</span>
                                {s.closes_at && (
                                    <span className={`shrink-0 ${closesSoon(s.closes_at) ? "font-bold text-rose-700" : "text-gray-500"}`}>
                                        {closeLabel(s.closes_at)} 마감
                                    </span>
                                )}
                            </p>
                        ))}
                        {liveSurveys.length > 2 && <p className="text-xs text-gray-500">외 {liveSurveys.length - 2}개</p>}
                    </div>
                </motion.button>
            )}
            {/* 안 읽은 공지 — 있을 때만. 누르면 공지 목록으로 */}
            {unreadCount > 0 && (
                <motion.button
                    initial={{ opacity: 0, scale: 0.97 }}
                    animate={{ opacity: 1, scale: 1 }}
                    whileTap={{ scale: 0.98 }}
                    onClick={() => navigate("/member/announcements")}
                    className="w-full flex items-center gap-4 rounded-2xl border border-amber-200 bg-gradient-to-br from-amber-50 to-orange-50 p-4 shadow-sm text-left"
                >
                    <div className="shrink-0 w-11 h-11 rounded-xl bg-gradient-to-br from-amber-500 to-orange-500 flex items-center justify-center text-white">
                        <Megaphone className="w-5 h-5" />
                    </div>
                    <div className="flex-1 min-w-0">
                        <p className="text-sm font-bold text-amber-800">
                            안 읽은 공지·자료 {unreadCount}개
                        </p>
                        <p className="text-xs text-amber-600/80 mt-0.5 [word-break:keep-all] truncate">
                            {unread[0].title}
                            {unreadCount > 1 ? ` 외 ${unreadCount - 1}개` : ""}
                        </p>
                    </div>
                    <ChevronRight className="w-5 h-5 text-amber-300 shrink-0" />
                </motion.button>
            )}

            {/* 실시간 피드백 진행 중 (보드 공개 시에만 노출) */}
            {openBoard && (
                <motion.button
                    initial={{ opacity: 0, scale: 0.97 }}
                    animate={{ opacity: 1, scale: 1 }}
                    whileTap={{ scale: 0.98 }}
                    onClick={() => navigate(`/member/feedback/${openBoard.id}`)}
                    className="w-full flex items-center gap-4 rounded-2xl border border-rose-200 bg-gradient-to-br from-rose-50 to-pink-50 p-4 shadow-sm text-left"
                >
                    <div className="shrink-0 w-11 h-11 rounded-xl bg-gradient-to-br from-rose-500 to-pink-600 flex items-center justify-center text-white">
                        <MessageSquareHeart className="w-5 h-5" />
                    </div>
                    <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-1.5">
                            <span className="relative flex h-2 w-2">
                                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-rose-400 opacity-75" />
                                <span className="relative inline-flex h-2 w-2 rounded-full bg-rose-500" />
                            </span>
                            <p className="text-sm font-bold text-rose-700">실시간 피드백 진행 중</p>
                        </div>
                        <p className="text-xs text-rose-500/80 mt-0.5 [word-break:keep-all] truncate">
                            {openBoard.title} · 발표자에게 익명으로 남겨보세요
                        </p>
                    </div>
                    <ChevronRight className="w-5 h-5 text-rose-300 shrink-0" />
                </motion.button>
            )}

            {/* 한눈에 보기 */}
            <div className="rounded-2xl border border-gray-200 bg-white p-4 shadow-sm">
                <p className="text-xs font-semibold text-gray-400 mb-3">한눈에 보기</p>
                <div className="grid grid-cols-3 gap-2 text-center">
                    <div>
                        <p className="text-[11px] text-gray-400 mb-0.5">총점</p>
                        <p className="text-lg font-extrabold text-gray-900 tabular-nums">{isLoading ? "—" : summary?.net_score ?? 0}</p>
                    </div>
                    <div>
                        <p className="text-[11px] text-gray-400 mb-0.5">상점/벌점</p>
                        <p className="text-lg font-extrabold tabular-nums">
                            <span className="text-emerald-600">{isLoading ? "—" : summary?.total_plus_score ?? 0}</span>
                            <span className="text-gray-300 mx-0.5">/</span>
                            <span className="text-rose-600">{isLoading ? "—" : summary?.total_minus_score ?? 0}</span>
                        </p>
                    </div>
                    <div>
                        <p className="text-[11px] text-gray-400 mb-0.5">디파짓</p>
                        <p className="text-lg font-extrabold text-gray-900 tabular-nums">{isLoading ? "—" : `${((summary?.current_deposit ?? 0) / 10000).toFixed(1)}만`}</p>
                    </div>
                </div>
            </div>

            {/* 메뉴 보드 */}
            <div>
                <p className="text-xs font-semibold text-gray-400 mb-2 px-1">메뉴</p>
                <div className="grid grid-cols-2 gap-3">
                    {menu.map(({ to, icon: Icon, title, desc, color }) => (
                        <motion.button
                            key={to}
                            whileTap={{ scale: 0.97 }}
                            onClick={() => navigate(to)}
                            className="flex flex-col items-start gap-2.5 rounded-2xl border border-gray-200 bg-white p-4 shadow-sm text-left hover:border-gray-300 hover:shadow-md transition-all"
                        >
                            <div className={`w-11 h-11 rounded-xl bg-gradient-to-br ${color} flex items-center justify-center text-white shadow-sm`}>
                                <Icon className="w-5 h-5" />
                            </div>
                            <div className="min-w-0">
                                <p className="text-sm font-bold text-gray-900">{title}</p>
                                <p className="text-[11px] text-gray-400 mt-0.5 [word-break:keep-all]">{desc}</p>
                            </div>
                        </motion.button>
                    ))}
                </div>
            </div>
        </motion.main>
    );
}
