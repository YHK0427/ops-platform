import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import type { QuestionType } from "@/types/survey";
import { GROUP_LABELS, registry, type QuestionGroup } from "@/components/survey/questions/registry";

/** 고를 수 있는 종류 — "이름" 칸은 실명 설문이 알아서 붙여서 목록에서 뺀다 */
const PICKABLE = (Object.keys(registry) as QuestionType[]).filter((t) => t !== "name");
const byGroup = (g: QuestionGroup) => PICKABLE.filter((t) => registry[t].group === g);

/** 종류 목록 — 고르기·쓰기는 예시까지 한 줄씩, 점수·날짜·기타는 작은 칸으로 */
export function TypeList({ value, onPick }: { value: QuestionType; onPick: (t: QuestionType) => void }) {
    return (
        <div role="listbox" aria-label="질문 종류" className="space-y-1">
            {(["choose", "write", "etc"] as QuestionGroup[]).map((g) => (
                <div key={g}>
                    <p className="px-2 pb-1 pt-2 text-xs font-semibold text-[var(--color-text-secondary)]">{GROUP_LABELS[g]}</p>
                    <div className={cn(g === "etc" ? "grid grid-cols-3 gap-1" : "space-y-0.5")}>
                        {byGroup(g).map((t) => {
                            const k = registry[t];
                            const on = t === value;
                            return (
                                <button key={t} type="button" role="option" aria-selected={on} onClick={() => onPick(t)}
                                    className={cn("flex w-full items-center gap-3 rounded-lg text-left transition-colors hover:bg-[var(--color-hover)]",
                                        g === "etc" ? "min-h-[64px] flex-col justify-center gap-1 px-1 py-2 text-center" : "min-h-[48px] px-2 py-1.5",
                                        on && "bg-[var(--color-accent-dim)] text-[var(--color-accent-hover)]")}>
                                    <k.icon className={cn("h-5 w-5 shrink-0", !on && "text-[var(--color-text-secondary)]")} aria-hidden />
                                    {g === "etc" ? <span className="text-xs font-semibold">{t === "scale" ? "점수 1~5" : k.label}</span> : (
                                        <span className="min-w-0">
                                            <b className="block text-sm">{k.label}</b>
                                            <span className="block truncate text-xs text-[var(--color-text-secondary)]">{k.example}</span>
                                        </span>
                                    )}
                                </button>
                            );
                        })}
                    </div>
                </div>
            ))}
        </div>
    );
}

/** 카드 오른쪽 위 종류 버튼 = 아이콘 + 이름 + ▾. 컴퓨터는 아래로 펼침, 휴대폰은 아래에서 올라오는 시트. */
export function TypeButton({ value, onPick, mobile, className }: {
    value: QuestionType; onPick: (t: QuestionType) => void; mobile: boolean; className?: string;
}) {
    const [open, setOpen] = useState(false);
    const k = registry[value];
    const pick = (t: QuestionType) => { setOpen(false); if (t !== value) onPick(t); };
    const btn = (
        <button type="button" aria-haspopup="listbox" aria-expanded={open} aria-label={`질문 종류: ${k.label} — 바꾸기`}
            onClick={mobile ? () => setOpen(true) : undefined}
            className={cn("inline-flex h-10 shrink-0 items-center gap-2 rounded-lg border-[1.5px] border-[var(--color-text-primary)] px-3 text-sm font-bold", className)}>
            <k.icon className="h-[18px] w-[18px]" aria-hidden />{k.label}<ChevronDown className="h-4 w-4" aria-hidden />
        </button>
    );
    if (mobile) {
        return (
            <>
                {btn}
                <TypeSheet open={open} onOpenChange={setOpen} value={value} onPick={pick} />
            </>
        );
    }
    return (
        <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>{btn}</PopoverTrigger>
            <PopoverContent align="end" collisionPadding={12} className="max-h-[min(70vh,var(--radix-popover-content-available-height))] w-[min(340px,calc(100vw-24px))] overflow-y-auto p-2">
                <TypeList value={value} onPick={pick} />
            </PopoverContent>
        </Popover>
    );
}

/** 휴대폰 종류 시트 (카드 버튼·키보드 위 막대가 같이 쓴다) */
export function TypeSheet({ open, onOpenChange, value, onPick }: {
    open: boolean; onOpenChange: (v: boolean) => void; value: QuestionType; onPick: (t: QuestionType) => void;
}) {
    return (
        <Sheet open={open} onOpenChange={onOpenChange}>
            <SheetContent side="bottom" className="max-h-[85vh] overflow-y-auto rounded-t-2xl px-3 pb-[max(16px,env(safe-area-inset-bottom))] pt-3">
                <div aria-hidden className="mx-auto mb-1 h-1 w-10 rounded-full bg-[var(--color-border-highlight)]" />
                <SheetTitle className="px-2 text-base">질문 종류</SheetTitle>
                <SheetDescription className="sr-only">질문 종류를 고르면 바로 바뀌어요. 쓴 글과 선택지는 최대한 남아요.</SheetDescription>
                <TypeList value={value} onPick={onPick} />
            </SheetContent>
        </Sheet>
    );
}
