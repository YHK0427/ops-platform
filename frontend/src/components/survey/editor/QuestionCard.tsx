/* eslint-disable react-refresh/only-export-components -- 컴포넌트와 헬퍼를 한 파일에 둔다 (HMR 경고일 뿐) */
import { useEffect, useId, useRef, useState, type HTMLAttributes, type Ref } from "react";
import { toast } from "sonner";
import { Check, Copy, GripHorizontal, GripVertical, ImagePlus, MoreHorizontal, Trash2, X } from "lucide-react";
import api from "@/lib/api";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { newId, type SurveyQuestion } from "@/types/survey";
import { registry } from "@/components/survey/questions/registry";
import { QuestionEditorContext, pastedLines } from "@/components/survey/questions/common";
import { SOURCE_LABELS } from "@/components/survey/questions/people";
import { TypeButton } from "./TypeMenu";
import type { EditorAction } from "./useEditorState";

/** 기존 공지 이미지 올리기 재사용 */
async function uploadImage(file: File): Promise<string> {
    const fd = new FormData();
    fd.append("file", file);
    const { data } = await api.post<{ url: string }>("/notifications/manage/upload-image", fd, { headers: { "Content-Type": undefined } });
    return data.url;
}

const OPTION_TYPES = ["single", "multi", "dropdown", "rank"];
export const BRANCH_TYPES = ["single", "dropdown"];

export interface DragHandle {
    ref: Ref<HTMLButtonElement>;
    props: HTMLAttributes<HTMLButtonElement>;
}

export interface QuestionCardProps {
    q: SurveyQuestion;
    no: number;
    active: boolean;
    mobile: boolean;
    /** 막 만든 질문 — 제목 칸에 커서 */
    focusTitle: boolean;
    onFocused: () => void;
    onActivate: () => void;
    dispatch: (a: EditorAction) => void;
    onNextQuestion: () => void;
    onRemove: () => void;
    pageId: string;
    pages: { id: string; label: string }[];
    gotoTargets: { id: string; label: string }[];
    defaultGotoLabel: string;
    /** 답에 따라 이동을 쓸 수 있나 (하나 고르기·목록, 페이지 2개 이상) */
    canBranch: boolean;
    branchOn: boolean;
    onBranchToggle: (on: boolean) => void;
    handle?: DragHandle;
    dragging?: boolean;
    dropHint?: "before" | "after" | null;
}

/** 한 줄 요약 — 접힌 카드·목차 */
export function questionSummary(q: SurveyQuestion): string {
    const k = registry[q.type];
    if (q.type === "people") {
        const src = SOURCE_LABELS.find(([v]) => v === (q.config.source ?? "COHORT"))?.[1] ?? "";
        const mode = { EXACT: "", MAX: "최대 ", MIN: "최소 " }[q.config.count_mode ?? "EXACT"];
        return `${k.label} · ${src.replace(/ \(.*\)/, "")} 중 ${mode}${q.config.count ?? 1}명`;
    }
    return k.label;
}

export function QuestionCard(p: QuestionCardProps) {
    const { q, dispatch } = p;
    const kind = registry[q.type];
    const cardRef = useRef<HTMLDivElement>(null);
    const titleRef = useRef<HTMLInputElement>(null);
    const fileRef = useRef<HTMLInputElement>(null);
    const [descOn, setDescOn] = useState(!!q.description);
    const [menuOpen, setMenuOpen] = useState(false);
    const [uploading, setUploading] = useState(false);
    const uid = useId();
    const update = (patch: Partial<SurveyQuestion>) => dispatch({ type: "updateQuestion", q: { ...q, ...patch } });
    const isInfo = q.type === "info";
    const showDesc = descOn || !!q.description || isInfo;

    useEffect(() => {
        if (p.active && p.focusTitle) {
            titleRef.current?.focus();
            cardRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
            p.onFocused();
        }
    }, [p.active, p.focusTitle]); // eslint-disable-line react-hooks/exhaustive-deps -- 한 번만

    async function pickImage(f?: File) {
        if (!f) return;
        setUploading(true);
        try {
            const image = await uploadImage(f);
            // 올리는 동안 고친 글이 덮이지 않게 이미지 칸만
            dispatch({ type: "patchQuestion", qid: q.id, patch: { image } });
        } catch {
            toast.error("이미지를 올리지 못했어요");
        } finally {
            setUploading(false);
            if (fileRef.current) fileRef.current.value = "";
        }
    }

    const gripCls = "flex touch-none items-center justify-center text-[var(--color-text-muted)] hover:text-[var(--color-text-secondary)] cursor-grab active:cursor-grabbing";
    const hint = p.dropHint && (
        <span aria-hidden className={cn("pointer-events-none absolute inset-x-2 h-1 rounded-full bg-[var(--color-accent)]",
            p.dropHint === "before" ? "-top-2" : "-bottom-2")} />
    );

    // ── 접힌 카드 ─────────────────────────────────────────────
    if (!p.active) {
        const opts = OPTION_TYPES.includes(q.type) && !q.config.people_source ? (q.config.options ?? []).filter((o) => !o.deleted) : [];
        const goLabel = (g?: string | null) => (g === "submit" ? "바로 제출" : p.gotoTargets.find((t) => t.id === g)?.label);
        return (
            <div ref={cardRef} id={`q-${q.id}`} role="button" tabIndex={0} aria-label={`${p.no}번 질문 ${q.title || "제목 없음"} — 눌러서 고치기`}
                onClick={p.onActivate} onKeyDown={(e) => { if (e.key === "Enter" && e.target === e.currentTarget) p.onActivate(); }}
                className={cn("group relative flex cursor-pointer items-start gap-2 rounded-xl border border-[var(--color-border)] bg-white px-3 py-3 text-left transition-colors hover:border-[var(--color-border-highlight)] md:px-4",
                    p.dragging && "opacity-40")}>
                {hint}
                {p.handle && (
                    <button type="button" ref={p.handle.ref} {...p.handle.props} aria-label={`${p.no}번 질문 끌어서 옮기기`}
                        onClick={(e) => e.stopPropagation()} className={cn(gripCls, "-ml-1 h-8 w-6 shrink-0")}>
                        <GripVertical className="h-4 w-4" />
                    </button>
                )}
                <div className="min-w-0 flex-1">
                    <div className="flex items-start gap-2">
                        <b className={cn("min-w-0 flex-1 break-words text-[15px]", !q.title && "font-normal text-[var(--color-text-muted)]")}>
                            {q.title || (isInfo ? "안내 글" : "제목 없는 질문")}
                        </b>
                        <span className="flex shrink-0 items-center gap-1 pt-0.5 text-xs text-[var(--color-text-secondary)]">
                            <kind.icon className="h-3.5 w-3.5" aria-hidden />
                            <span className={cn(p.mobile && "sr-only")}>{questionSummary(q)}{!isInfo && (q.required ? " · 필수" : " · 선택")}</span>
                        </span>
                    </div>
                    {!p.mobile && !!opts.length && (
                        <ul className="mt-1.5 space-y-0.5 text-sm text-[var(--color-text-secondary)]">
                            {opts.slice(0, 6).map((o, i) => (
                                <li key={o.id} className="flex justify-between gap-3">
                                    <span className="min-w-0 truncate">{q.type === "multi" ? "□" : q.type === "single" ? "○" : `${i + 1}.`} {o.label || `선택지 ${i + 1}`}</span>
                                    {p.canBranch && o.goto && <span className="shrink-0 text-xs text-violet-700">→ {goLabel(o.goto) ?? "앞쪽 페이지 (고쳐주세요)"}</span>}
                                </li>
                            ))}
                            {q.config.allow_other && <li>{q.type === "multi" ? "□" : "○"} 기타</li>}
                            {opts.length > 6 && <li className="text-xs">… {opts.length - 6}개 더</li>}
                        </ul>
                    )}
                </div>
            </div>
        );
    }

    // ── 펼친 카드 ─────────────────────────────────────────────
    const Editor = kind.Editor;
    const menuItem = "flex min-h-[44px] w-full items-center justify-between gap-3 rounded-md px-3 text-left text-sm hover:bg-[var(--color-hover)]";
    return (
        <div ref={cardRef} id={`q-${q.id}`} data-active-card
            className={cn("relative flex flex-col gap-3 rounded-2xl border-2 border-[var(--color-text-primary)] bg-white px-4 pb-3 pt-1 shadow-sm md:px-5",
                p.dragging && "opacity-40")}>
            {hint}
            {p.handle ? (
                <button type="button" ref={p.handle.ref} {...p.handle.props} aria-label={`${p.no}번 질문 끌어서 옮기기`}
                    className={cn(gripCls, "h-6 self-center px-4")}>
                    <GripHorizontal className="h-4 w-4" />
                </button>
            ) : <span className="h-2" />}
            <div className="flex flex-wrap items-center gap-2">
                <Input ref={titleRef} aria-label={isInfo ? "안내 제목" : `${p.no}번 질문`}
                    placeholder={isInfo ? "안내 제목 (안 써도 돼요)" : "질문을 쓰세요"}
                    className="h-11 min-w-0 flex-1 basis-56 border-0 border-b border-transparent bg-[var(--color-muted)] px-3 text-[17px] font-bold shadow-none focus-visible:border-[var(--color-accent)] focus-visible:ring-0"
                    value={q.title}
                    onChange={(e) => update({ title: e.target.value })}
                    onKeyDown={(e) => {
                        if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
                        e.preventDefault();
                        cardRef.current?.querySelector<HTMLInputElement>("[data-option-input]")?.focus();
                    }}
                    onPaste={(e) => {
                        // 여러 줄 붙여넣기: 첫 줄은 질문, 나머지는 선택지
                        if (!OPTION_TYPES.includes(q.type) || q.config.people_source) return;
                        const lines = pastedLines(e.clipboardData.getData("text"));
                        if (lines.length < 2) return;
                        e.preventDefault();
                        const old = (q.config.options ?? []).filter((o) => o.label.trim());
                        update({
                            title: q.title + lines[0],
                            config: { ...q.config, options: [...old, ...lines.slice(1).map((label) => ({ id: newId("o"), label, goto: null, deleted: false }))] },
                        });
                    }} />
                <TypeButton value={q.type} mobile={p.mobile} onPick={(t) => dispatch({ type: "changeType", qid: q.id, qtype: t })} />
            </div>
            {showDesc && (
                <Textarea aria-label={isInfo ? "안내 본문" : "질문 설명"} rows={isInfo ? 3 : 1}
                    placeholder={isInfo ? "안내할 내용을 쓰세요" : "설명 (안 써도 돼요)"}
                    className="min-h-[40px] resize-y border-0 bg-transparent px-3 text-base shadow-none focus-visible:ring-1 sm:text-sm"
                    value={q.description ?? ""} onChange={(e) => update({ description: e.target.value })} />
            )}
            {q.image && (
                <div className="relative self-start">
                    <img src={q.image} alt="질문에 넣은 이미지" className="max-h-64 rounded-lg border border-[var(--color-border)] object-contain" />
                    <button type="button" aria-label="이미지 빼기" onClick={() => update({ image: null })}
                        className="absolute right-1 top-1 flex h-9 w-9 items-center justify-center rounded-full bg-black/60 text-white">
                        <X className="h-4 w-4" />
                    </button>
                </div>
            )}
            <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={(e) => pickImage(e.target.files?.[0])} />
            {uploading && <p className="text-sm text-[var(--color-text-secondary)]">이미지 올리는 중…</p>}
            <QuestionEditorContext.Provider value={{
                branching: p.canBranch && p.branchOn, gotoTargets: p.gotoTargets,
                defaultGotoLabel: `${p.defaultGotoLabel} (기본)`, onOptionsDone: p.onNextQuestion,
            }}>
                {!isInfo && <Editor q={q} onChange={(nq) => dispatch({ type: "updateQuestion", q: nq })} />}
            </QuestionEditorContext.Provider>
            <div className="-mx-1 flex flex-wrap items-center justify-end gap-1 border-t border-[var(--color-border-subtle)] pt-2 text-sm">
                <button type="button" onClick={() => dispatch({ type: "duplicate", ids: [q.id] })}
                    className="inline-flex h-10 items-center gap-1.5 rounded-md px-2.5 hover:bg-[var(--color-hover)]">
                    <Copy className="h-4 w-4" aria-hidden />복제
                </button>
                <button type="button" onClick={p.onRemove}
                    className="inline-flex h-10 items-center gap-1.5 rounded-md px-2.5 hover:bg-rose-50 hover:text-rose-600">
                    <Trash2 className="h-4 w-4" aria-hidden />삭제
                </button>
                {!isInfo && (
                    <label htmlFor={`${uid}req`} className="ml-1 inline-flex h-10 cursor-pointer items-center gap-2 border-l border-[var(--color-border)] pl-3 pr-1">
                        필수 <Switch id={`${uid}req`} checked={!!q.required} onCheckedChange={(v) => update({ required: v })} />
                    </label>
                )}
                <Popover open={menuOpen} onOpenChange={setMenuOpen}>
                    <PopoverTrigger asChild>
                        <button type="button" aria-label="질문 옵션 더보기"
                            className="ml-1 flex h-10 w-10 items-center justify-center rounded-md bg-[var(--color-muted)] hover:bg-[var(--color-hover)]">
                            <MoreHorizontal className="h-5 w-5" />
                        </button>
                    </PopoverTrigger>
                    <PopoverContent align="end" className="w-64 p-1" role="menu" aria-label="질문 옵션">
                        {!isInfo && (
                            <button type="button" role="menuitemcheckbox" aria-checked={showDesc} className={menuItem}
                                onClick={() => { if (showDesc) update({ description: "" }); setDescOn(!showDesc); setMenuOpen(false); }}>
                                설명 넣기 {showDesc && <Check className="h-4 w-4 text-[var(--color-accent)]" />}
                            </button>
                        )}
                        <button type="button" role="menuitem" className={menuItem} onClick={() => { setMenuOpen(false); fileRef.current?.click(); }}>
                            {q.image ? "이미지 바꾸기" : "이미지 넣기"} <ImagePlus className="h-4 w-4 text-[var(--color-text-muted)]" />
                        </button>
                        {p.canBranch && (
                            <button type="button" role="menuitemcheckbox" aria-checked={p.branchOn} className={menuItem}
                                onClick={() => { p.onBranchToggle(!p.branchOn); setMenuOpen(false); }}>
                                답에 따라 다른 페이지로 {p.branchOn && <Check className="h-4 w-4 text-[var(--color-accent)]" />}
                            </button>
                        )}
                        {p.pages.length > 1 && (
                            <div className="border-t border-[var(--color-border-subtle)] pt-1">
                                <p className="px-3 pb-1 pt-1 text-xs text-[var(--color-text-secondary)]">다른 페이지로 옮기기</p>
                                {p.pages.filter((pg) => pg.id !== p.pageId).map((pg) => (
                                    <button key={pg.id} type="button" role="menuitem" className={menuItem}
                                        onClick={() => { dispatch({ type: "move", ids: [q.id], toPageId: pg.id, index: 9999 }); setMenuOpen(false); }}>
                                        {pg.label}
                                    </button>
                                ))}
                            </div>
                        )}
                    </PopoverContent>
                </Popover>
            </div>
        </div>
    );
}
