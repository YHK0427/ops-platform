/* eslint-disable react-refresh/only-export-components, react-hooks/refs -- 헬퍼를 한 파일에 둔다 · dnd-kit useSortable 의 ref 콜백을 린트가 렌더 중 접근으로 오탐 */
import { useRef, useState, type ReactNode } from "react";
import { useSortable } from "@dnd-kit/sortable";
import { ArrowDown, ArrowUp, Copy, EyeOff, MoreHorizontal, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import type { SurveyPage, SurveyQuestion, SurveySchema } from "@/types/survey";
import { registry } from "@/components/survey/questions/registry";
import { BRANCH_TYPES, QuestionCard, type QuestionCardProps } from "./QuestionCard";
import type { EditorAction } from "./useEditorState";

export const pageKey = (id: string) => `page:${id}`;
export const pageLabel = (p: SurveyPage, i: number) => `페이지 ${i + 1}${p.title?.trim() ? ` · ${p.title.trim()}` : ""}`;

/** 페이지 i 의 질문 중 답에 따라 이동이 하나라도 정해졌나 */
export const pageBranches = (p: SurveyPage) =>
    p.questions.some((q) => !q.hidden && BRANCH_TYPES.includes(q.type) && q.config.options?.some((o) => o.goto && !o.deleted));

/** goto 가 비었을 때(=페이지 끝 설정) 가는 곳 */
export function pageDefaultDest(s: SurveySchema, i: number): string {
    const nx = s.pages[i].next ?? { type: "next" };
    if (nx.type === "submit") return "바로 제출";
    if (nx.type === "page") {
        const j = s.pages.findIndex((p) => p.id === nx.page_id);
        return j >= 0 ? pageLabel(s.pages[j], j) : "다음 페이지";
    }
    return i === s.pages.length - 1 ? "제출" : "다음 페이지";
}

/**
 * 분기가 돌고 돌게 만드는 페이지 id — 서버 validate_schema 순환 검사와 같은 그래프(페이지 끝 이동 + 숨기지 않은 하나 고르기·목록의 선택지 이동).
 * 고리에 든 페이지 중 앞쪽(자기 포함)으로 되돌아가는 이동이 있는 페이지만 — 거기를 고치면 된다.
 */
export function cyclePages(s: SurveySchema): Set<string> {
    const edges = new Map(s.pages.map((p, i) => {
        const nx = p.next ?? { type: "next" };
        const to = [nx.type === "page" ? nx.page_id : nx.type === "submit" ? "submit" : s.pages[i + 1]?.id ?? "submit"];
        for (const q of p.questions) {
            if (q.hidden || !BRANCH_TYPES.includes(q.type)) continue;
            for (const o of q.config.options ?? []) if (o.goto && !o.deleted) to.push(o.goto);
        }
        return [p.id, to] as const;
    }));
    const out = new Set<string>();
    // 페이지마다 자기에게 돌아오나 — 페이지는 많아야 수십 개라 단순하게
    for (const start of edges.keys()) {
        const seen = new Set<string>();
        const stack = [...edges.get(start)!];
        while (stack.length) {
            const n = stack.pop()!;
            if (n === start) { out.add(start); break; }
            if (seen.has(n) || !edges.has(n)) continue;
            seen.add(n);
            stack.push(...edges.get(n)!);
        }
    }
    const at = new Map(s.pages.map((p, i) => [p.id, i]));
    return new Set([...out].filter((id) => edges.get(id)!.some((t) => out.has(t) && at.get(t)! <= at.get(id)!)));
}

/** 편집 화면 전체가 페이지 묶음에 내려주는 것 */
export interface EditorUI {
    mobile: boolean;
    schema: SurveySchema;
    dispatch: (a: EditorAction) => void;
    activeId: string | null;
    setActive: (id: string | null) => void;
    focusId: string | null;
    clearFocus: () => void;
    focusPageId: string | null;
    clearPageFocus: () => void;
    /** pageId 의 afterQid 뒤(없으면 맨 앞)에 새 질문 */
    addQuestion: (pageId: string, afterQid: string | null) => void;
    removeQuestion: (q: SurveyQuestion) => void;
    removePage: (pageId: string, mode: "merge" | "delete") => void;
    branchForced: Set<string>;
    setBranch: (q: SurveyQuestion, on: boolean) => void;
    dropHint: { id: string; where: "before" | "after" } | null;
    draggingId: string | null;
    /** 질문 번호 (전체 기준) */
    numberOf: Map<string, number>;
    /** 여러 개 선택 — 컴퓨터 Shift+클릭, 휴대폰 길게 눌러 선택 모드 */
    selected: Set<string>;
    selecting: boolean;
    toggleSelect: (id: string) => void;
    startSelect: (id: string) => void;
    /** 분기가 돌고 도는 페이지 (cyclePages) */
    cycle: Set<string>;
}

const NOT_TEXT = ["checkbox", "radio", "button", "submit", "reset", "range", "color", "file", "image"];
/** 글 쓰는 칸 안인가 — 체크박스·라디오·버튼은 아니다 (단축키·Shift+클릭을 막지 않게) */
export const typing = (t: EventTarget | null) => t instanceof HTMLElement && (!!t.closest("textarea, select, [contenteditable=true]")
    || (t instanceof HTMLInputElement && !NOT_TEXT.includes(t.type)));

/** 길게 눌러 선택 모드에 들어간 시각 — 손을 뗄 때 오는 click 이 새로 그려진 줄을 바로 다시 끄지 않게 */
let longPressAt = 0;

/** 카드 둘레 — Shift+클릭(컴퓨터) / 길게 누르기(휴대폰) 로 선택 */
function Selectable({ id, ui, children }: { id: string; ui: EditorUI; children: ReactNode }) {
    const timer = useRef<number | null>(null);
    const start = useRef<{ x: number; y: number } | null>(null);
    const fired = useRef(false);
    const stop = () => { if (timer.current) clearTimeout(timer.current); timer.current = null; };
    const on = ui.selected.has(id);
    return (
        <div
            className={cn("rounded-2xl transition-shadow", on && "ring-2 ring-[var(--color-accent)] ring-offset-2 ring-offset-[var(--color-base)]",
                ui.mobile && ui.activeId !== id && "select-none [-webkit-touch-callout:none]")}
            onMouseDownCapture={(e) => { if (e.shiftKey && !ui.mobile && !typing(e.target)) e.preventDefault(); /* 글자 긁힘 막기 */ }}
            onClickCapture={(e) => {
                if (fired.current) { fired.current = false; e.stopPropagation(); e.preventDefault(); return; }
                if (!ui.mobile && e.shiftKey && !typing(e.target)) { e.stopPropagation(); e.preventDefault(); ui.toggleSelect(id); }
            }}
            onContextMenu={(e) => { if (ui.mobile && !typing(e.target)) e.preventDefault(); }}
            onPointerDown={(e) => {
                if (!ui.mobile || e.pointerType === "mouse" || typing(e.target) || (e.target as HTMLElement).closest("[data-drag-handle]")) return;
                start.current = { x: e.clientX, y: e.clientY };
                stop();
                timer.current = window.setTimeout(() => {
                    fired.current = true;
                    longPressAt = Date.now();
                    // 카드가 선택 줄로 바뀌어 이 div 는 손 떼는 걸 못 본다 — 창에서 받아 그 뒤 click 을 걸러낸다
                    window.addEventListener("pointerup", () => { longPressAt = Date.now(); }, { once: true, capture: true });
                    navigator.vibrate?.(15);
                    ui.startSelect(id);
                }, 500);
            }}
            onPointerMove={(e) => { if (start.current && Math.hypot(e.clientX - start.current.x, e.clientY - start.current.y) > 8) stop(); }}
            onPointerUp={stop} onPointerCancel={stop}>
            {children}
        </div>
    );
}

/** 휴대폰 선택 모드 한 줄 */
function SelectRow({ q, ui }: { q: SurveyQuestion; ui: EditorUI }) {
    const on = ui.selected.has(q.id);
    return (
        <label className={cn("flex min-h-[52px] cursor-pointer items-center gap-2.5 rounded-xl px-3 text-sm",
            on ? "border-2 border-[var(--color-accent)] bg-rose-50" : "border border-[var(--color-border)] bg-white")}>
            <input type="checkbox" checked={on} onChange={() => { if (Date.now() - longPressAt > 400) ui.toggleSelect(q.id); }} className="h-5 w-5 shrink-0 accent-[var(--color-accent-hover)]" />
            <span className={cn("min-w-0 flex-1 truncate", on && "font-bold", !q.title && "text-[var(--color-text-muted)]")}>{q.title || "제목 없는 질문"}</span>
            <span className="shrink-0 text-xs text-[var(--color-text-secondary)]">{registry[q.type].label}</span>
        </label>
    );
}

/** 응답이 있어 지우지 않고 숨긴 질문 — 자리만 보이고 되살릴 수 있다 */
function HiddenRow({ q, ui }: { q: SurveyQuestion; ui: EditorUI }) {
    return (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-xl border border-dashed border-[var(--color-border-highlight)] px-3 py-2 text-xs text-[var(--color-text-secondary)]">
            <EyeOff className="h-3.5 w-3.5 shrink-0" aria-hidden />
            <span className="min-w-0 flex-1 truncate">숨긴 질문 · <b className="font-semibold">{q.title || "제목 없는 질문"}</b> — 받은 답은 결과에 남아 있어요</span>
            {!ui.selecting && (
                <button type="button" className="h-8 rounded-md px-2 font-semibold text-[var(--color-text-primary)] hover:bg-[var(--color-hover)]"
                    onClick={() => ui.dispatch({ type: "patchQuestion", qid: q.id, patch: { hidden: false } })}>
                    다시 보이기
                </button>
            )}
        </div>
    );
}

function SortableCard(props: Omit<QuestionCardProps, "handle" | "dragging">) {
    const s = useSortable({ id: props.q.id });
    return (
        <div ref={s.setNodeRef}>
            <QuestionCard {...props} dragging={s.isDragging}
                handle={{ ref: s.setActivatorNodeRef, props: { ...s.attributes, ...s.listeners, ...{ "data-drag-handle": "" } } }} />
        </div>
    );
}

/** 질문 사이 마우스를 올리면 나오는 "+" (컴퓨터) */
function Inserter({ onAdd }: { onAdd: () => void }) {
    return (
        <div className="group relative -my-1.5 flex h-3 items-center justify-center">
            <button type="button" onClick={onAdd} aria-label="여기에 질문 추가"
                className="z-[1] flex h-7 w-7 items-center justify-center rounded-full border border-[var(--color-border-highlight)] bg-white text-[var(--color-text-secondary)] opacity-0 shadow-sm transition-opacity hover:text-[var(--color-accent)] focus-visible:opacity-100 group-hover:opacity-100">
                <Plus className="h-4 w-4" />
            </button>
            <span aria-hidden className="absolute inset-x-6 top-1/2 h-px bg-[var(--color-accent)] opacity-0 group-hover:opacity-40" />
        </div>
    );
}

function PageHead({ page, i, ui }: { page: SurveyPage; i: number; ui: EditorUI }) {
    const n = ui.schema.pages.length;
    const [menu, setMenu] = useState(false);
    const [ask, setAsk] = useState(false);
    const s = useSortable({ id: pageKey(page.id), disabled: { draggable: true, droppable: false } });
    const hint = ui.dropHint?.id === pageKey(page.id);
    const item = "flex min-h-[44px] w-full items-center gap-2 rounded-md px-3 text-left text-sm hover:bg-[var(--color-hover)] disabled:opacity-40";
    const del = () => {
        setMenu(false);
        if (page.questions.length) setAsk(true);
        else ui.removePage(page.id, "delete");
    };
    return (
        <div ref={s.setNodeRef} id={`page-${page.id}`} className={cn("relative mt-2 space-y-1", hint && "rounded-lg ring-2 ring-[var(--color-accent)] ring-offset-4")}>
            <div className="flex items-center gap-2">
                <span className="shrink-0 rounded-lg bg-violet-700 px-2.5 py-1 text-[13px] font-bold text-white tabular-nums">페이지 {i + 1} / {n}</span>
                <input aria-label={`페이지 ${i + 1} 제목`} placeholder="페이지 제목 (안 써도 돼요)" value={page.title ?? ""}
                    autoFocus={ui.focusPageId === page.id} onFocus={() => ui.focusPageId === page.id && ui.clearPageFocus()}
                    onChange={(e) => ui.dispatch({ type: "updatePage", pageId: page.id, patch: { title: e.target.value } })}
                    className="h-10 min-w-0 flex-1 rounded-md border border-transparent bg-transparent px-2 text-base font-bold outline-none hover:border-[var(--color-border)] focus:border-[var(--color-border-highlight)] focus:bg-white" />
                <Popover open={menu} onOpenChange={setMenu}>
                    <PopoverTrigger asChild>
                        <button type="button" aria-label={`페이지 ${i + 1} 메뉴 — 복제, 순서, 삭제`}
                            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md hover:bg-[var(--color-hover)]">
                            <MoreHorizontal className="h-5 w-5" />
                        </button>
                    </PopoverTrigger>
                    <PopoverContent align="end" className="w-52 p-1" role="menu">
                        <button type="button" role="menuitem" className={item} onClick={() => { ui.dispatch({ type: "duplicatePage", pageId: page.id }); setMenu(false); }}>
                            <Copy className="h-4 w-4" />페이지 복제
                        </button>
                        <button type="button" role="menuitem" className={item} disabled={i === 0}
                            onClick={() => { ui.dispatch({ type: "movePage", pageId: page.id, dir: -1 }); setMenu(false); }}>
                            <ArrowUp className="h-4 w-4" />앞으로 옮기기
                        </button>
                        <button type="button" role="menuitem" className={item} disabled={i === n - 1}
                            onClick={() => { ui.dispatch({ type: "movePage", pageId: page.id, dir: 1 }); setMenu(false); }}>
                            <ArrowDown className="h-4 w-4" />뒤로 옮기기
                        </button>
                        <button type="button" role="menuitem" className={cn(item, "text-rose-600")} onClick={del}>
                            <Trash2 className="h-4 w-4" />페이지 삭제
                        </button>
                    </PopoverContent>
                </Popover>
            </div>
            {(!ui.mobile || page.description) && (
                <input aria-label={`페이지 ${i + 1} 설명`} placeholder="페이지 설명 (안 써도 돼요)" value={page.description ?? ""}
                    onChange={(e) => ui.dispatch({ type: "updatePage", pageId: page.id, patch: { description: e.target.value } })}
                    className="h-9 w-full rounded-md border border-transparent bg-transparent px-2 text-base text-[var(--color-text-secondary)] outline-none hover:border-[var(--color-border)] focus:border-[var(--color-border-highlight)] focus:bg-white sm:text-sm" />
            )}
            <Dialog open={ask} onOpenChange={setAsk}>
                <DialogContent className="max-w-sm">
                    <DialogHeader>
                        <DialogTitle>페이지 {i + 1} 삭제</DialogTitle>
                        <DialogDescription>
                            이 페이지에 질문이 {page.questions.length}개 있어요. 질문을 {i > 0 ? "앞" : "다음"} 페이지로 옮길까요, 같이 지울까요?
                        </DialogDescription>
                    </DialogHeader>
                    <DialogFooter className="flex-col gap-2 sm:flex-col sm:space-x-0">
                        <Button className="h-11" onClick={() => { setAsk(false); ui.removePage(page.id, "merge"); }}>
                            질문은 {i > 0 ? "앞" : "다음"} 페이지로 옮기기
                        </Button>
                        <Button variant="destructive" className="h-11" onClick={() => { setAsk(false); ui.removePage(page.id, "delete"); }}>
                            질문도 같이 지우기
                        </Button>
                        <Button variant="ghost" className="h-11" onClick={() => setAsk(false)}>취소</Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </div>
    );
}

/** 페이지 사이 — "페이지 n이 끝나면 [답에 따라 / 다음 페이지 / 페이지 k / 바로 제출]" */
function PageEnd({ page, i, ui }: { page: SurveyPage; i: number; ui: EditorUI }) {
    const pages = ui.schema.pages;
    const branchQ = page.questions.find((q) => !q.hidden && BRANCH_TYPES.includes(q.type));
    const branching = pageBranches(page) || page.questions.some((q) => ui.branchForced.has(q.id));
    const nx = page.next ?? { type: "next" };
    const value = branching ? "branch" : nx.type === "page" ? `page:${nx.page_id}` : nx.type;
    const later = pages.slice(i + 2); // 바로 다음은 "다음 페이지"와 같다
    const pageBack = isPageBack(ui.schema, i);
    const loop = ui.cycle.has(page.id);
    function change(v: string) {
        if (v === "branch") {
            if (branchQ) { ui.setBranch(branchQ, true); ui.setActive(branchQ.id); }
            return;
        }
        // 답에 따라 → 다른 규칙: 이 페이지 선택지 이동을 지운다 (Ctrl+Z 로 되돌리기)
        for (const q of page.questions) if (branching && (ui.branchForced.has(q.id) || q.config.options?.some((o) => o.goto))) ui.setBranch(q, false);
        ui.dispatch({ type: "updatePage", pageId: page.id, patch: { next: v.startsWith("page:") ? { type: "page", page_id: v.slice(5) } : { type: v as "next" | "submit" } } });
    }
    return (
        <div className="px-1 py-1">
        <div className="flex items-center gap-2 text-[13px] text-[var(--color-text-secondary)]">
            <span aria-hidden className="h-px flex-1 bg-[var(--color-border-highlight)]" />
            <label className="flex min-w-0 flex-wrap items-center justify-center gap-2">
                <span className="shrink-0">페이지 {i + 1}이 끝나면</span>
                <select value={value} onChange={(e) => change(e.target.value)}
                    aria-invalid={loop || pageBack || undefined}
                    className={cn("h-9 min-w-0 max-w-[230px] rounded-lg border border-violet-200 bg-violet-50 px-2 text-[13px] font-medium text-violet-800", (pageBack || loop) && "border-2 border-red-500")}>
                    <option value="branch" disabled={!branchQ}>답에 따라 (질문에서 정함){branchQ ? "" : " — 하나 고르기 질문 필요"}</option>
                    <option value="next">{i === pages.length - 1 ? "제출" : "다음 페이지"}</option>
                    {later.map((p, k) => <option key={p.id} value={pageKey(p.id)}>{pageLabel(p, i + 2 + k)}(으)로</option>)}
                    {pageBack && <option value={value}>앞쪽 페이지 (고쳐주세요)</option>}
                    <option value="submit">바로 제출</option>
                </select>
            </label>
            <span aria-hidden className="h-px flex-1 bg-[var(--color-border-highlight)]" />
        </div>
            {loop && (
                <p role="alert" className="mt-1 text-center text-xs font-medium text-red-600">
                    이 페이지에서 가는 곳이 다시 이 페이지로 돌아와요 — {branching ? "선택지 이동" : "가는 곳"}을 뒤쪽 페이지나 제출로 바꿔주세요
                </p>
            )}
        </div>
    );
}

/** 페이지 끝 이동이 자기나 앞 페이지를 가리키나 (페이지 순서를 바꾸면 생긴다) */
const isPageBack = (s: SurveySchema, i: number) => {
    const nx = s.pages[i].next;
    return nx?.type === "page" && s.pages.findIndex((p) => p.id === nx.page_id) <= i;
};

export function PageBlock({ page, i, ui }: { page: SurveyPage; i: number; ui: EditorUI }) {
    const s = ui.schema;
    const multi = s.pages.length > 1;
    const labels = s.pages.map((p, k) => ({ id: p.id, label: pageLabel(p, k) }));
    const gotoTargets = labels.slice(i + 1);
    const defaultDest = pageDefaultDest(s, i);
    if (ui.selecting) {
        return (
            <section aria-label={pageLabel(page, i)} className="space-y-2">
                {multi && <p className="px-0.5 pt-1.5 text-xs font-bold text-violet-700">{pageLabel(page, i)}</p>}
                {page.questions.map((q) => (q.hidden ? <HiddenRow key={q.id} q={q} ui={ui} /> : <SelectRow key={q.id} q={q} ui={ui} />))}
            </section>
        );
    }
    return (
        <section aria-label={pageLabel(page, i)} className="space-y-3">
            {multi && <PageHead page={page} i={i} ui={ui} />}
            {!page.questions.length && multi && (
                <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-[var(--color-border-highlight)] px-4 py-6 text-sm text-[var(--color-text-secondary)]">
                    이 페이지에 질문이 없어요
                    <Button variant="outline" className="h-10" onClick={() => ui.addQuestion(page.id, null)}>
                        <Plus className="mr-1 h-4 w-4" />질문 추가
                    </Button>
                </div>
            )}
            {page.questions.map((q, k) => {
                if (q.hidden) return <HiddenRow key={q.id} q={q} ui={ui} />;
                const prev = page.questions.map((x, j) => (j < k && !x.hidden ? j : -1)).reduce((m, j) => Math.max(m, j), -1); // 바로 앞의 보이는 질문
                return (
                <div key={q.id} className="space-y-3">
                    {!ui.mobile && prev >= 0 && <Inserter onAdd={() => ui.addQuestion(page.id, page.questions[prev].id)} />}
                    <Selectable id={q.id} ui={ui}>
                    <SortableCard q={q} no={ui.numberOf.get(q.id) ?? k + 1} active={ui.activeId === q.id} mobile={ui.mobile}
                        focusTitle={ui.focusId === q.id} onFocused={ui.clearFocus}
                        onActivate={() => ui.setActive(q.id)} dispatch={ui.dispatch}
                        onNextQuestion={() => ui.addQuestion(page.id, q.id)} onRemove={() => ui.removeQuestion(q)}
                        pageId={page.id} pages={labels} gotoTargets={gotoTargets} defaultGotoLabel={defaultDest}
                        canBranch={multi && BRANCH_TYPES.includes(q.type)}
                        branchOn={ui.branchForced.has(q.id) || !!q.config.options?.some((o) => o.goto && !o.deleted)}
                        onBranchToggle={(on) => ui.setBranch(q, on)}
                        dropHint={ui.dropHint?.id === q.id ? ui.dropHint.where : null} />
                    </Selectable>
                </div>
                );
            })}
            {/* 마지막 페이지는 보통 끝 규칙이 없다 — 순서를 바꿔 앞쪽을 가리키게 됐을 때만 보여 고칠 수 있게 */}
            {multi && (i < s.pages.length - 1 || ui.cycle.has(page.id) || isPageBack(s, i)) && <PageEnd page={page} i={i} ui={ui} />}
        </section>
    );
}
