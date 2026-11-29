/* eslint-disable react-refresh/only-export-components, react-hooks/refs -- 헬퍼를 한 파일에 둔다 · dnd-kit useSortable 의 ref 콜백을 린트가 렌더 중 접근으로 오탐 */
import {
    DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent,
} from "@dnd-kit/core";
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { GripVertical } from "lucide-react";
import { cn } from "@/lib/utils";
import type { SurveyQuestion, SurveySchema } from "@/types/survey";
import { registry } from "@/components/survey/questions/registry";
import { pageKey, pageLabel } from "./PageBlock";

/** 페이지 머리와 질문을 한 줄로 편 목록 — 끌어 놓은 자리의 바로 위 페이지 머리가 옮길 페이지 */
export const flatIds = (s: SurveySchema) => s.pages.flatMap((p) => [pageKey(p.id), ...p.questions.map((q) => q.id)]);

/** activeId 를 overId 자리로 끌어 놓으면 → {toPageId, index}. 못 옮기면 null */
export function dropTarget(s: SurveySchema, activeId: string, overId: string): { toPageId: string; index: number } | null {
    const flat = flatIds(s);
    const from = flat.indexOf(activeId), to = flat.indexOf(overId);
    if (from < 0 || to < 0 || from === to || activeId.startsWith("page:")) return null;
    const moved = [...flat];
    moved.splice(from, 1);
    moved.splice(to, 0, activeId);
    let page = s.pages[0].id, idx = 0;
    for (const x of moved) {
        if (x === activeId) return { toPageId: page, index: idx };
        if (x.startsWith("page:")) { page = x.slice(5); idx = 0; } else idx++;
    }
    return null;
}

function Item({ q, active, onClick }: { q: SurveyQuestion; active: boolean; onClick: () => void }) {
    const s = useSortable({ id: q.id });
    const Icon = registry[q.type].icon;
    return (
        <li ref={s.setNodeRef} style={{ transform: CSS.Translate.toString(s.transform), transition: s.transition }}
            className={cn("flex items-center rounded-lg text-[13px]", s.isDragging && "relative z-10 bg-white shadow-md",
                active ? "bg-[var(--color-accent-dim)] font-bold text-[var(--color-accent-hover)]" : "text-[var(--color-text-primary)]")}>
            <button type="button" ref={s.setActivatorNodeRef} {...s.attributes} {...s.listeners}
                aria-label={`${q.title || "제목 없는 질문"} 끌어서 옮기기`}
                className="flex h-9 w-6 shrink-0 cursor-grab touch-none items-center justify-center text-[var(--color-text-muted)] active:cursor-grabbing">
                <GripVertical className="h-3.5 w-3.5" />
            </button>
            <button type="button" onClick={onClick} className="flex min-h-[36px] min-w-0 flex-1 items-center gap-1.5 pr-2 text-left">
                <Icon className="h-3.5 w-3.5 shrink-0 opacity-60" aria-hidden />
                <span className={cn("truncate", !q.title && "font-normal text-[var(--color-text-muted)]")}>{q.title || "제목 없는 질문"}</span>
            </button>
        </li>
    );
}

function Head({ id, label, multi, onClick }: { id: string; label: string; multi: boolean; onClick: () => void }) {
    const s = useSortable({ id: pageKey(id), disabled: { draggable: true, droppable: false } });
    return (
        <li ref={s.setNodeRef} style={{ transform: CSS.Translate.toString(s.transform), transition: s.transition }}>
            {multi && (
                <button type="button" onClick={onClick} className="w-full truncate px-1.5 pb-0.5 pt-2.5 text-left text-xs font-bold text-violet-700">
                    {label}
                </button>
            )}
        </li>
    );
}

/** 왼쪽 목차 — 페이지 묶음, 끌어서 순서·페이지 옮기기 */
export function Outline({ schema, activeId, onPick, onPickPage, onMove, onAddQuestion, onAddPage }: {
    schema: SurveySchema;
    activeId: string | null;
    onPick: (qid: string) => void;
    onPickPage: (pageId: string) => void;
    onMove: (qid: string, toPageId: string, index: number) => void;
    onAddQuestion: () => void;
    onAddPage: () => void;
}) {
    const sensors = useSensors(
        useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
        useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }));
    const multi = schema.pages.length > 1;
    const onDragEnd = (e: DragEndEvent) => {
        if (!e.over) return;
        const t = dropTarget(schema, String(e.active.id), String(e.over.id));
        if (t) onMove(String(e.active.id), t.toPageId, t.index);
    };
    const total = schema.pages.reduce((n, p) => n + p.questions.length, 0);
    return (
        <nav aria-label="목차" className="flex flex-col rounded-2xl border border-[var(--color-border)] bg-white p-3">
            <p className="px-1.5 pb-1 text-xs font-bold text-[var(--color-text-secondary)]">목차 · 끌어서 순서 바꾸기</p>
            {!total && !multi && <p className="px-1.5 py-2 text-xs text-[var(--color-text-muted)]">아직 질문이 없어요</p>}
            <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
                <SortableContext items={flatIds(schema)} strategy={verticalListSortingStrategy}>
                    <ul className="space-y-0.5">
                        {schema.pages.map((p, i) => [
                            <Head key={p.id} id={p.id} label={pageLabel(p, i)} multi={multi} onClick={() => onPickPage(p.id)} />,
                            ...p.questions.filter((q) => !q.hidden).map((q) => <Item key={q.id} q={q} active={activeId === q.id} onClick={() => onPick(q.id)} />),
                        ])}
                    </ul>
                </SortableContext>
            </DndContext>
            <div className="mt-3 flex gap-1.5">
                <button type="button" onClick={onAddQuestion}
                    className="h-9 flex-1 rounded-lg border border-dashed border-[var(--color-border-highlight)] text-xs text-[var(--color-text-primary)] hover:bg-[var(--color-hover)]">
                    + 질문
                </button>
                <button type="button" onClick={onAddPage}
                    className="h-9 flex-1 rounded-lg border border-dashed border-violet-300 text-xs text-violet-700 hover:bg-violet-50">
                    + 페이지
                </button>
            </div>
        </nav>
    );
}
