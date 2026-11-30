import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import api from "@/lib/api";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { apiErrorMessage, useCreateSurvey, useManageSurveys } from "@/hooks/useSurveys";
import { useSessions } from "@/hooks/useSessions";
import type { Survey, SurveySaveBody } from "@/types/survey";
import { settingsOf } from "./editor/useEditorState";

type Key = "blank" | "best_cooperation" | "people_pick" | "schedule" | "satisfaction" | "copy";

const PRESETS: { key: Key; title: string; desc: string; tags?: string[]; example: string }[] = [
    { key: "blank", title: "빈 설문", desc: "처음부터 자유롭게. 모든 질문 종류를 쓸 수 있어요", example: "예: 12월 MT 참가 조사" },
    {
        key: "best_cooperation", title: "베스트협력상",
        desc: "\"사람 고르기 · 같은 팀원 · 1명\" 질문 하나 + 익명. 세션이나 팀빌딩을 고르면 팀이 자동으로 들어와요",
        tags: ["팀별", "익명"], example: "예: 11주차 베스트협력상",
    },
    { key: "people_pick", title: "사람 뽑기", desc: "명단에서 몇 명 고르기. 발전왕(2명)처럼 기수 전체나 세션 출석자 중에서", example: "예: 이번 달 발전왕" },
    { key: "schedule", title: "일정 조사", desc: "가능한 날짜 여러 개 고르기. 결과는 날짜별 가능 인원", example: "예: 종강 모임 날짜 정하기" },
    { key: "satisfaction", title: "만족도 조사", desc: "1~5점 질문 몇 개 + 하고 싶은 말", example: "예: 11주차 세션 만족도" },
    { key: "copy", title: "지난 설문 복제", desc: "이전 설문의 질문·설정을 그대로 가져와 제목만 바꾸기", example: "" },
];

const md = (d: string) => { const [, m, day] = d.split("-"); return `${Number(m)}/${Number(day)}`; };

/** 새 설문 — 시작 틀 고르기 → 제목(+ 세션) → 만들고 편집하기 */
export function NewSurveyDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
    const nav = useNavigate();
    const qc = useQueryClient();
    const create = useCreateSurvey();
    const [key, setKey] = useState<Key | null>(null);
    const [title, setTitle] = useState("");
    const [teamSrc, setTeamSrc] = useState(""); // "s:세션id" | "b:팀빌딩 보드id"
    const [copyFrom, setCopyFrom] = useState<number | null>(null);
    const [busy, setBusy] = useState(false);
    const { data: sessions = [] } = useSessions();
    const { data: surveys = [] } = useManageSurveys();
    const teamSessions = sessions.filter((s) => s.type === "TEAM").sort((a, b) => b.date.localeCompare(a.date));
    const { data: boards = [] } = useQuery<{ id: number; name: string }[]>({
        queryKey: ["tb-boards"], enabled: key === "best_cooperation",
        queryFn: async () => (await api.get("/team-building/boards")).data,
    });
    const preset = PRESETS.find((p) => p.key === key);
    const needSession = key === "best_cooperation" && (teamSessions.length > 0 || boards.length > 0);
    const ready = !!key && !!title.trim() && (!needSession || !!teamSrc) && (key !== "copy" || !!copyFrom);

    const pick = (k: Key) => { setKey(k); setTeamSrc(""); setCopyFrom(null); };
    const close = (v: boolean) => {
        if (busy) return;
        onOpenChange(v);
        if (!v) { setKey(null); setTitle(""); setTeamSrc(""); setCopyFrom(null); }
    };

    async function submit() {
        if (!ready || busy) return;
        setBusy(true);
        try {
            const s: Survey = await create.mutateAsync(key === "copy" ? { copy_from: copyFrom! } : { preset_key: key! });
            // 만들 때 정한 제목·세션을 바로 넣어 둔다 (프리셋은 제목을 비워 두게 되어 있다)
            const schema = structuredClone(s.schema);
            if (teamSrc) {
                const [k, id] = teamSrc.split(":");
                for (const p of schema.pages) for (const q of p.questions) {
                    if (q.type === "people" && q.config.source === "SAME_TEAM") {
                        q.config.session_id = k === "s" ? Number(id) : null;
                        q.config.board_id = k === "b" ? Number(id) : null;
                    }
                }
            }
            const body: SurveySaveBody = {
                base_version: s.schema_version, title: title.trim(), description: s.description ?? "",
                schema, settings: settingsOf(s), acks: [],
            };
            // 제목 넣기가 실패해도 설문은 만들어졌으니 편집 화면으로 간다 (거기서 다시 쓰면 된다)
            await api.put(`/surveys/manage/${s.id}`, body).catch(() => toast.error("제목을 넣지 못했어요. 편집 화면에서 다시 써주세요"));
            await qc.invalidateQueries({ queryKey: ["surveys"] });
            onOpenChange(false);
            nav(`/surveys/${s.id}/edit`);
        } catch (e) {
            toast.error(apiErrorMessage(e, "설문을 만들지 못했어요"));
        } finally {
            setBusy(false);
        }
    }

    return (
        <Dialog open={open} onOpenChange={close}>
            <DialogContent className="max-h-[92vh] max-w-2xl overflow-y-auto p-5 sm:p-6">
                <DialogHeader>
                    <DialogTitle className="text-xl">새 설문</DialogTitle>
                    <DialogDescription>
                        시작 틀은 질문과 설정을 미리 채운 빈 설문이에요. 만든 뒤엔 질문 추가·삭제·설정 전부 자유롭게 고쳐요.
                    </DialogDescription>
                </DialogHeader>
                <div role="radiogroup" aria-label="시작 틀" className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {PRESETS.map((p) => {
                        const on = key === p.key;
                        const disabled = p.key === "copy" && !surveys.length;
                        return (
                            <button key={p.key} type="button" role="radio" aria-checked={on} disabled={disabled} onClick={() => pick(p.key)}
                                className={cn("flex min-h-[76px] flex-col items-start gap-1 rounded-xl border px-4 py-3 text-left transition-colors disabled:opacity-40",
                                    on ? "border-2 border-[var(--color-accent)] bg-[var(--color-accent-dim)] px-[15px] py-[11px]" : "border-[var(--color-border)] hover:border-[var(--color-border-highlight)]")}>
                                <span className="flex items-center gap-2 text-[15px] font-bold">
                                    {p.title}
                                    {p.tags?.map((t) => <span key={t} className="rounded bg-violet-100 px-1.5 py-0.5 text-[11px] font-semibold text-violet-700">{t}</span>)}
                                </span>
                                <span className="text-[13px] leading-snug text-[var(--color-text-secondary)]">{disabled ? "복제할 설문이 아직 없어요" : p.desc}</span>
                            </button>
                        );
                    })}
                </div>

                {preset && (
                    <form className="space-y-3 rounded-xl bg-[var(--color-muted)] p-4" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
                        <p className="text-sm font-bold">고른 틀 · {preset.title}</p>
                        {key === "copy" && (
                            <label className="block space-y-1 text-sm">
                                <span className="font-medium">복제할 설문 <span className="text-[var(--color-accent)]">필수</span></span>
                                <select value={copyFrom ?? ""} className="h-11 w-full rounded-md border border-input bg-background px-2 text-base sm:text-sm"
                                    onChange={(e) => {
                                        setCopyFrom(Number(e.target.value) || null);
                                    }}>
                                    <option value="">설문을 고르세요</option>
                                    {surveys.map((x) => <option key={x.id} value={x.id}>{x.title || "제목 없는 설문"}</option>)}
                                </select>
                            </label>
                        )}
                        <label className="block space-y-1 text-sm">
                            <span className="font-medium">제목 <span className="text-[var(--color-accent)]">필수</span></span>
                            <Input autoFocus className="h-11 bg-white text-base sm:text-sm" placeholder={(key === "copy" && surveys.find((x) => x.id === copyFrom)?.title) || preset.example || "제목"} maxLength={200}
                                value={title} onChange={(e) => setTitle(e.target.value)} />
                        </label>
                        {key === "best_cooperation" && (
                            <label className="block space-y-1 text-sm">
                                <span className="font-medium">팀을 가져올 곳 {needSession && <span className="text-[var(--color-accent)]">필수</span>}</span>
                                {needSession ? (
                                    <select value={teamSrc} onChange={(e) => setTeamSrc(e.target.value)}
                                        className="h-11 w-full min-w-0 rounded-md border border-input bg-white px-2 text-base sm:text-sm">
                                        <option value="">세션이나 팀빌딩을 고르세요</option>
                                        {!!teamSessions.length && (
                                            <optgroup label="세션 팀">
                                                {teamSessions.map((s) => (
                                                    <option key={s.id} value={`s:${s.id}`}>{s.title} · {md(s.date)}{s.teams?.length ? ` (${s.teams.length}팀)` : ""}</option>
                                                ))}
                                            </optgroup>
                                        )}
                                        {!!boards.length && (
                                            <optgroup label="팀빌딩 (세션 만들기 전)">
                                                {boards.map((b) => <option key={b.id} value={`b:${b.id}`}>{b.name}</option>)}
                                            </optgroup>
                                        )}
                                    </select>
                                ) : (
                                    <p className="text-[13px] text-amber-700">팀 세션도 팀빌딩도 아직 없어요. 만든 뒤 편집 화면에서 골라도 돼요.</p>
                                )}
                            </label>
                        )}
                        <div className="flex justify-end gap-2 pt-1">
                            <Button type="button" variant="ghost" className="h-11" onClick={() => close(false)}>취소</Button>
                            <Button type="submit" className="h-11 px-5 font-bold" disabled={!ready || busy}>
                                {busy && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}만들고 편집하기
                            </Button>
                        </div>
                    </form>
                )}
            </DialogContent>
        </Dialog>
    );
}
