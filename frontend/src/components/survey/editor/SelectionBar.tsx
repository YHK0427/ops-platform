import { useState, type ReactNode } from "react";
import { ArrowDown, ArrowDownToLine, ArrowUp, ArrowUpDown, Copy, CopyPlus, Scissors, Trash2, X } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

export interface SelectionActions {
    count: number;
    pages: { id: string; label: string }[];
    onCopy: () => void;
    onCut: () => void;
    onDuplicate: () => void;
    onMoveTo: (pageId: string) => void;
    onMove: (dir: -1 | 1) => void;
    onDelete: () => void;
    onClear: () => void;
    onSelectAll: () => void;
}

const menuItem = "flex min-h-[44px] w-full items-center gap-2 rounded-md px-3 text-left text-sm hover:bg-[var(--color-hover)]";

function PagesMenu({ pages, onPick, children }: { pages: SelectionActions["pages"]; onPick: (id: string) => void; children: ReactNode }) {
    const [open, setOpen] = useState(false);
    return (
        <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>{children}</PopoverTrigger>
            <PopoverContent align="center" className="w-56 p-1" role="menu" aria-label="옮길 페이지">
                <p className="px-3 pb-1 pt-1.5 text-xs text-[var(--color-text-secondary)]">이 페이지 끝으로 옮겨요</p>
                {pages.map((p) => (
                    <button key={p.id} type="button" role="menuitem" className={menuItem} onClick={() => { setOpen(false); onPick(p.id); }}>{p.label}</button>
                ))}
            </PopoverContent>
        </Popover>
    );
}

/** 컴퓨터 — 위쪽에 뜨는 막대 [복사 · 잘라내기 · 복제 · 다른 페이지로 · 삭제] */
export function SelectionBar({ top = 76, ...a }: SelectionActions & { top?: number }) {
    const b = "flex h-10 items-center gap-1.5 rounded-lg px-3 text-sm font-medium hover:bg-white/10 disabled:opacity-40";
    return (
        <div role="toolbar" aria-label="선택한 질문" style={{ top }}
            className="fixed left-1/2 z-30 flex -translate-x-1/2 items-center gap-0.5 rounded-xl bg-[var(--color-text-primary)] px-2 py-1.5 text-white shadow-xl">
            <span className="px-2 text-sm font-bold tabular-nums">{a.count}개 선택됨</span>
            <span aria-hidden className="mx-1 h-5 w-px bg-white/20" />
            <button type="button" className={b} onClick={a.onCopy} title="Ctrl+C"><Copy className="h-4 w-4" aria-hidden />복사</button>
            <button type="button" className={b} onClick={a.onCut} title="Ctrl+X"><Scissors className="h-4 w-4" aria-hidden />잘라내기</button>
            <button type="button" className={b} onClick={a.onDuplicate} title="Ctrl+D"><CopyPlus className="h-4 w-4" aria-hidden />복제</button>
            {a.pages.length > 1 && (
                <PagesMenu pages={a.pages} onPick={a.onMoveTo}>
                    <button type="button" className={b}><ArrowDownToLine className="h-4 w-4" aria-hidden />다른 페이지로</button>
                </PagesMenu>
            )}
            <button type="button" className={cn(b, "text-rose-300")} onClick={a.onDelete} title="Delete"><Trash2 className="h-4 w-4" aria-hidden />삭제</button>
            <button type="button" aria-label="선택 끝내기 (Esc)" className="ml-1 flex h-10 w-10 items-center justify-center rounded-lg hover:bg-white/10" onClick={a.onClear}>
                <X className="h-4 w-4" />
            </button>
        </div>
    );
}

/** 휴대폰 — 길게 눌러 들어오는 선택 모드: 위 [✕ · N개 선택됨 · 전체 선택], 아래 [복사·잘라내기·복제·페이지로·순서·삭제] */
export function MobileSelection(a: SelectionActions) {
    const [order, setOrder] = useState(false);
    const b = "flex h-14 flex-col items-center justify-center gap-1 rounded-lg text-xs disabled:opacity-35";
    const none = !a.count;
    return (
        <>
            <div className="fixed inset-x-0 top-0 z-40 flex h-14 items-center justify-between bg-[var(--color-text-primary)] pl-1 pr-2 text-white">
                <button type="button" aria-label="선택 끝내기" onClick={a.onClear} className="flex h-11 w-11 items-center justify-center"><X className="h-5 w-5" /></button>
                <span className="text-[15px] font-bold tabular-nums" aria-live="polite">{a.count}개 선택됨</span>
                <button type="button" onClick={a.onSelectAll} className="h-10 px-2.5 text-[13px]">전체 선택</button>
            </div>
            <div role="toolbar" aria-label="선택한 질문"
                className="fixed inset-x-0 bottom-0 z-40 grid grid-cols-6 gap-0.5 border-t border-[var(--color-border)] bg-white px-2 pt-2"
                style={{ paddingBottom: "max(12px, env(safe-area-inset-bottom))" }}>
                <button type="button" className={b} disabled={none} onClick={a.onCopy}><Copy className="h-5 w-5" aria-hidden />복사</button>
                <button type="button" className={b} disabled={none} onClick={a.onCut}><Scissors className="h-5 w-5" aria-hidden />잘라내기</button>
                <button type="button" className={b} disabled={none} onClick={a.onDuplicate}><CopyPlus className="h-5 w-5" aria-hidden />복제</button>
                {a.pages.length > 1 ? (
                    <PagesMenu pages={a.pages} onPick={a.onMoveTo}>
                        <button type="button" className={b} disabled={none}><ArrowDownToLine className="h-5 w-5" aria-hidden />페이지로</button>
                    </PagesMenu>
                ) : <button type="button" className={b} disabled><ArrowDownToLine className="h-5 w-5" aria-hidden />페이지로</button>}
                <Popover open={order} onOpenChange={setOrder}>
                    <PopoverTrigger asChild>
                        <button type="button" className={b} disabled={none}><ArrowUpDown className="h-5 w-5" aria-hidden />순서</button>
                    </PopoverTrigger>
                    {/* 열어 둔 채로 여러 번 누를 수 있게 */}
                    <PopoverContent align="center" side="top" className="flex w-auto gap-1 p-1">
                        <button type="button" className={cn(menuItem, "w-auto")} onClick={() => a.onMove(-1)}><ArrowUp className="h-4 w-4" />위로</button>
                        <button type="button" className={cn(menuItem, "w-auto")} onClick={() => a.onMove(1)}><ArrowDown className="h-4 w-4" />아래로</button>
                    </PopoverContent>
                </Popover>
                <button type="button" className={cn(b, "text-rose-700")} disabled={none} onClick={a.onDelete}><Trash2 className="h-5 w-5" aria-hidden />삭제</button>
            </div>
        </>
    );
}
