/* eslint-disable react-hooks/refs -- dnd-kit useSortable 의 ref 콜백을 린트가 렌더 중 접근으로 오탐 */
import { useMemo } from "react";
import {
    DndContext, KeyboardSensor, PointerSensor, TouchSensor, closestCenter, useSensor, useSensors, type DragEndEvent,
} from "@dnd-kit/core";
import {
    SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { GripVertical, X } from "lucide-react";
import { cn } from "@/lib/utils";
import type { PeopleConfig } from "@/types/survey";
import {
    ErrorText, NoResult, NumField, OptionsEditor, ToggleRow, cfgSetter, peopleNames,
    type AnswerProps, type EditorProps, type ResultProps,
} from "./common";
import { PeopleConfigEditor, RewardEditor } from "./people";

type Key = string | number;

export function Editor({ q, onChange }: EditorProps) {
    const set = cfgSetter(q, onChange);
    const people = !!q.config.people_source;
    return (
        <div className="space-y-2">
            <ToggleRow label="보기를 사람 명단에서 가져오기" checked={people}
                onChange={(v) => set({ people_source: v ? { source: "COHORT", exclude_self: true } : null, reward: v ? q.config.reward : null })} />
            {people
                ? <PeopleConfigEditor withCount={false} cfg={q.config.people_source as PeopleConfig}
                    onChange={(p) => set({ people_source: { ...(q.config.people_source as PeopleConfig), ...p } })} />
                : <OptionsEditor q={q} onChange={onChange} noun="보기" />}
            <NumField label="몇 위까지 매기기 (비우면 전부)" value={q.config.top_n} min={1} onChange={(n) => set({ top_n: n })} />
            {people && (q.config.people_source as PeopleConfig).source !== "STAFF" && <RewardEditor q={q} onChange={onChange} withCount />}
        </div>
    );
}

function Chosen({ id, rank, label, onRemove }: { id: Key; rank: number; label: string; onRemove: () => void }) {
    const s = useSortable({ id });
    return (
        <li ref={s.setNodeRef} style={{ transform: CSS.Transform.toString(s.transform), transition: s.transition }}
            className={cn("flex min-h-[44px] items-center gap-2 rounded-md border border-[var(--color-accent)] bg-background px-2",
                s.isDragging && "z-10 shadow-lg")}>
            <button type="button" ref={s.setActivatorNodeRef} {...s.attributes} {...s.listeners}
                aria-label={`${label} 순서 바꾸기 (손잡이를 끌거나 키보드 스페이스 후 방향키)`}
                className="flex h-11 w-9 shrink-0 touch-none items-center justify-center text-[var(--color-text-muted)]">
                <GripVertical className="h-4 w-4" />
            </button>
            <span className="w-8 shrink-0 font-semibold tabular-nums text-[var(--color-accent)]">{rank}위</span>
            <span className="min-w-0 flex-1 break-words text-base sm:text-sm">{label}</span>
            <button type="button" onClick={onRemove} aria-label={`${label} 빼기`} className="flex h-11 w-11 shrink-0 items-center justify-center">
                <X className="h-4 w-4" />
            </button>
        </li>
    );
}

export function Answer({ q, value, onChange, candidates = [], error }: AnswerProps) {
    const people = !!q.config.people_source;
    const items = useMemo<{ id: Key; label: string }[]>(
        () => people ? candidates.map((c) => ({ id: c.id, label: c.name }))
            : (q.config.options ?? []).filter((o) => !o.deleted).map((o) => ({ id: o.id, label: o.label })),
        [people, candidates, q.config.options]);
    const order = (value && "order" in value ? value.order : []) as Key[];
    // 서버 rank_top_n 과 같게 — 사람 명단이면 후보 수(숨은 기본 보기 무시), 몇 위까지는 후보 수를 넘지 않는다
    const cap = Math.min(q.config.top_n || items.length, items.length);
    const full = order.length >= cap;
    const label = (id: Key) => items.find((i) => i.id === id)?.label ?? String(id);
    const set = (next: Key[]) => onChange(next.length ? { order: next } : undefined);
    const sensors = useSensors(
        useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
        useSensor(TouchSensor, { activationConstraint: { delay: 150, tolerance: 6 } }),
        useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }));
    const onDragEnd = (e: DragEndEvent) => {
        if (!e.over || e.active.id === e.over.id) return;
        set(arrayMove(order, order.indexOf(e.active.id as Key), order.indexOf(e.over.id as Key)));
    };
    return (
        <div className="space-y-3">
            <p className="text-sm text-[var(--color-text-muted)]">
                누르는 순서대로 순위가 매겨져요. 다시 누르면 빠지고, 손잡이를 끌면 순서가 바뀌어요 ·{" "}
                <span className="font-medium tabular-nums text-[var(--color-text)]">{order.length} / {cap}</span>
            </p>
            {!!order.length && (
                <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
                    <SortableContext items={order} strategy={verticalListSortingStrategy}>
                        <ol className="space-y-1" aria-label="내 순위">
                            {order.map((id, i) => <Chosen key={id} id={id} rank={i + 1} label={label(id)} onRemove={() => set(order.filter((x) => x !== id))} />)}
                        </ol>
                    </SortableContext>
                </DndContext>
            )}
            <ul className="space-y-1">
                {items.map((it) => {
                    const pos = order.indexOf(it.id);
                    return (
                        <li key={it.id}>
                            <button type="button" aria-pressed={pos >= 0} disabled={pos < 0 && full}
                                onClick={() => set(pos >= 0 ? order.filter((x) => x !== it.id) : [...order, it.id])}
                                className={cn("flex min-h-[44px] w-full items-center gap-3 rounded-md border px-3 text-left text-base disabled:cursor-not-allowed disabled:opacity-40 sm:text-sm",
                                    pos >= 0 ? "border-[var(--color-accent)]" : "border-[var(--color-border)]")}>
                                <span className={cn("flex h-7 w-7 shrink-0 items-center justify-center rounded-full border text-xs font-semibold",
                                    pos >= 0 ? "border-[var(--color-accent)] bg-[var(--color-accent)] text-white" : "border-[var(--color-border)]")}>
                                    {pos >= 0 ? pos + 1 : ""}
                                </span>
                                <span className="min-w-0 break-words">{it.label}</span>
                            </button>
                        </li>
                    );
                })}
            </ul>
            <ErrorText error={error} />
        </div>
    );
}

/** 종합 순위표 — 점수 > 1위 표 수 > 평균 순위, 셋 다 같으면 동점 */
export function Result({ q, data, names }: ResultProps) {
    const rows = data?.ranking ?? [];
    if (!rows.length) return <NoResult />;
    const nm = peopleNames(q, names);
    // 동점은 같은 순위 번호 (1, 1, 3 …)
    const same = (a: typeof rows[number], b: typeof rows[number]) => a.score === b.score && a.first === b.first && a.avg === b.avg;
    const no: number[] = [];
    rows.forEach((r, i) => no.push(i > 0 && same(rows[i - 1], r) ? no[i - 1] : i + 1));
    const opt = new Map((q.config.options ?? []).map((o) => [o.id, o.label]));
    const k = data?.top_n ?? q.config.top_n ?? (q.config.options ?? []).filter((o) => !o.deleted).length;
    const how = k <= 1 ? "1위만 1점" : k === 2 ? "1위 2점, 2위 1점" : `1위 ${k}점 … ${k}위 1점`;
    return (
        <div className="max-w-[720px] space-y-2">
            <p className="text-xs text-[var(--color-text-secondary)]">점수 = {how}을 더한 값이에요. 같으면 1위 표, 평균 순위 순.</p>
            <div className="overflow-x-auto">
            <table className="w-full text-sm">
                <thead>
                    <tr className="text-left text-[var(--color-text-muted)]">
                        <th className="py-1 pl-2 pr-2 font-normal">순위</th><th className="pr-2 font-normal">이름</th>
                        <th className="pr-2 text-right font-normal">점수</th><th className="pr-2 text-right font-normal">1위 표</th>
                        <th className="pr-2 text-right font-normal">평균 순위</th>
                    </tr>
                </thead>
                <tbody>
                    {rows.map((r, i) => (
                        <tr key={r.key} className={cn("border-t border-[var(--color-border)]", no[i] === 1 && "bg-[var(--color-accent-dim)] font-semibold")}>
                            <td className={cn("py-2 pl-2 pr-2 tabular-nums", no[i] === 1 && "text-[var(--color-accent-hover)]")}>{no[i]}</td>
                            <td className="pr-2 break-words">
                                {r.label ?? opt.get(String(r.key)) ?? nm[String(r.key)] ?? r.key}
                                {r.tie && <span className="ml-1 text-xs text-amber-600">동점</span>}
                            </td>
                            <td className="pr-2 text-right tabular-nums">{r.score}</td>
                            <td className="pr-2 text-right tabular-nums">{r.first}</td>
                            <td className="pr-2 text-right tabular-nums">{r.avg.toFixed(1)}</td>
                        </tr>
                    ))}
                </tbody>
            </table>
            </div>
        </div>
    );
}
