import { useState } from "react";
import { ChevronLeft, Loader2 } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { useManageSurveys, useSurvey } from "@/hooks/useSurveys";
import type { SurveyQuestion } from "@/types/survey";
import { questionSummary } from "./QuestionCard";

/** 다른 설문에서 질문 가져오기 — 설문 고르기 → 질문 체크 → 지금 자리에 붙여넣기 (다른 기기에서 만든 설문도 된다) */
export function ImportDialog({ open, onOpenChange, currentId, onImport }: {
    open: boolean; onOpenChange: (v: boolean) => void; currentId: number;
    onImport: (qs: SurveyQuestion[]) => void;
}) {
    const [from, setFrom] = useState<number | null>(null);
    const [picked, setPicked] = useState<Set<string>>(new Set());
    const { data: list = [], isLoading } = useManageSurveys();
    const { data: src, isLoading: loadingSrc } = useSurvey(from ?? undefined);
    const others = list.filter((s) => s.id !== currentId);
    const qs = (src?.schema?.pages ?? []).flatMap((p) => p.questions).filter((q) => !q.hidden && q.type !== "name");
    const close = (v: boolean) => { onOpenChange(v); if (!v) { setFrom(null); setPicked(new Set()); } };
    const toggle = (id: string, on: boolean) => setPicked((s) => { const n = new Set(s); if (on) n.add(id); else n.delete(id); return n; });
    const row = "flex min-h-[48px] w-full items-center gap-3 rounded-lg px-3 text-left text-sm hover:bg-[var(--color-hover)]";
    return (
        <Dialog open={open} onOpenChange={close}>
            <DialogContent className="flex max-h-[88dvh] max-w-[520px] flex-col gap-3 rounded-2xl bg-white p-5">
                <div className="flex items-center gap-1">
                    {from && (
                        <button type="button" aria-label="설문 다시 고르기" onClick={() => { setFrom(null); setPicked(new Set()); }}
                            className="-ml-2 flex h-10 w-10 items-center justify-center rounded-lg hover:bg-[var(--color-hover)]">
                            <ChevronLeft className="h-5 w-5" />
                        </button>
                    )}
                    <DialogTitle className="truncate">{from ? (src?.title || "제목 없는 설문") : "다른 설문에서 질문 가져오기"}</DialogTitle>
                </div>
                <DialogDescription>{from ? "가져올 질문을 체크하세요. 지금 고르고 있는 자리에 들어가요." : "질문을 가져올 설문을 고르세요."}</DialogDescription>
                <div className="-mx-2 min-h-[120px] flex-1 overflow-y-auto">
                    {!from ? (
                        isLoading ? <Loader2 className="mx-auto my-8 h-5 w-5 animate-spin text-[var(--color-text-muted)]" />
                            : others.length ? others.map((s) => (
                                <button key={s.id} type="button" className={row} onClick={() => setFrom(s.id)}>
                                    <span className="min-w-0 flex-1 truncate font-medium">{s.title || "제목 없는 설문"}</span>
                                    <span className="shrink-0 text-xs text-[var(--color-text-secondary)]">{new Date(s.created_at).toLocaleDateString("ko-KR", { month: "numeric", day: "numeric" })}</span>
                                </button>
                            )) : <p className="py-8 text-center text-sm text-[var(--color-text-muted)]">다른 설문이 없어요</p>
                    ) : loadingSrc ? <Loader2 className="mx-auto my-8 h-5 w-5 animate-spin text-[var(--color-text-muted)]" />
                        : qs.length ? (
                            <>
                                <label className={row}>
                                    <Checkbox checked={picked.size === qs.length} onCheckedChange={(c) => setPicked(c === true ? new Set(qs.map((q) => q.id)) : new Set())} />
                                    <span className="font-medium">모두</span>
                                </label>
                                {qs.map((q) => (
                                    <label key={q.id} className={row}>
                                        <Checkbox checked={picked.has(q.id)} onCheckedChange={(c) => toggle(q.id, c === true)} />
                                        <span className="min-w-0 flex-1 truncate">{q.title || "제목 없는 질문"}</span>
                                        <span className="shrink-0 text-xs text-[var(--color-text-secondary)]">{questionSummary(q)}</span>
                                    </label>
                                ))}
                            </>
                        ) : <p className="py-8 text-center text-sm text-[var(--color-text-muted)]">질문이 없는 설문이에요</p>}
                </div>
                {from && (
                    <button type="button" disabled={!picked.size}
                        onClick={() => { onImport(qs.filter((q) => picked.has(q.id))); close(false); }}
                        className="h-12 rounded-xl bg-[var(--color-text-primary)] text-[15px] font-bold text-white disabled:opacity-40">
                        {picked.size ? `질문 ${picked.size}개 가져오기` : "질문을 체크하세요"}
                    </button>
                )}
            </DialogContent>
        </Dialog>
    );
}
