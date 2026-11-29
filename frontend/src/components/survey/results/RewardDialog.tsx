import { useState } from "react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { useCancelReward, useGiveRewards, useRewardPreview } from "@/hooks/useSurveys";
import type { RewardPreview, RewardPreviewItem, RewardRow, Survey, SurveyResults } from "@/types/survey";
import { questionsOf } from "./Summary";

type Key = number[];
const cmp = (a: Key, b: Key) => { for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i]; return 0; };

/** 상위 n 명 — n 번째와 같은 사람(경계 동점)은 모두 넣고 tie 표시. rows 는 서버가 이미 많은 순으로 정렬해 둔다. */
function pickTop(rows: RewardRow[], n: number, key: (r: RewardRow) => Key) {
    if (!rows.length) return { checked: new Set<number>(), tie: new Set<number>() };
    const cut = key(rows[Math.min(Math.max(1, n), rows.length) - 1]);
    const inc = rows.filter((r) => cmp(key(r), cut) >= 0);
    return {
        checked: new Set(inc.map((r) => r.member_id)),
        tie: new Set(inc.length > n ? rows.filter((r) => cmp(key(r), cut) === 0).map((r) => r.member_id) : []),
    };
}

interface ItemState { on: boolean; picked: Set<number>; tie: Set<number>; n: number; score: string; reason: string }

const box = "h-5 w-5 shrink-0 accent-[var(--color-accent)]";
const field = "h-10 rounded-lg border border-[var(--color-border)] px-2.5 text-base outline-none focus:border-[var(--color-border-highlight)] sm:text-sm";

function Body({ s, r, data, onClose, reload }: {
    s: Survey; r: SurveyResults; data: RewardPreview; onClose: () => void;
    /** 지급·취소 뒤(실패 포함) 미리보기를 다시 받아 새로 그린다 — 그동안 버튼은 꺼 둔다 */
    reload: () => Promise<void>;
}) {
    const [busy, setBusy] = useState(false);
    const after = { onSettled: () => { setBusy(true); void reload(); } };
    const give = useGiveRewards(s.id);
    const cancel = useCancelReward(s.id);
    const qmap = new Map(questionsOf(s).map((q) => [q.id, q]));

    const keyFor = (it: RewardPreviewItem) => {
        const rank = new Map((r.questions[it.question_id]?.ranking ?? []).map((x) => [String(x.key), x]));
        return (row: RewardRow): Key => {
            const x = rank.get(String(row.member_id));
            return qmap.get(it.question_id)?.type === "rank" && x ? [x.score, x.first, -x.avg] : [row.votes];
        };
    };
    const defaultN = (it: RewardPreviewItem) => {
        const q = qmap.get(it.question_id);
        return (q?.type === "rank" ? q.config.reward?.count : q?.config.count) || 1;
    };

    const [st, setSt] = useState<Record<string, ItemState>>(() => Object.fromEntries(data.items.map((it) => {
        const n = defaultN(it);
        // 처음엔 서버가 정한 체크·동점 그대로 — 상위 N 을 바꿀 때만 화면에서 다시 계산
        const picked = new Set(it.rows.filter((x) => x.checked).map((x) => x.member_id));
        const tie = new Set(it.rows.filter((x) => x.tie).map((x) => x.member_id));
        return [it.question_id, { on: !it.given && picked.size > 0, picked, tie, n, score: String(it.default_score), reason: it.default_reason }];
    })));
    const set = (qid: string, p: Partial<ItemState>) => setSt((o) => ({ ...o, [qid]: { ...o[qid], ...p } }));
    const toggle = (qid: string, mid: number, on: boolean) => {
        const picked = new Set(st[qid].picked);
        if (on) picked.add(mid); else picked.delete(mid);
        set(qid, { picked, on: on || (picked.size > 0 && st[qid].on) });
    };

    const chosen = data.items.filter((it) => !it.given && st[it.question_id].on && st[it.question_id].picked.size);
    const total = chosen.reduce((a, it) => a + st[it.question_id].picked.size, 0);

    const submit = () => {
        const items = chosen.map((it) => {
            const x = st[it.question_id];
            return { question_id: it.question_id, member_ids: [...x.picked], score: Number(x.score), reason: x.reason.trim() };
        });
        const bad = items.find((x) => !Number.isInteger(x.score) || x.score < 1 || x.score > 100 || !x.reason);
        if (bad) return toast.error("점수는 1~100, 사유는 비울 수 없어요");
        give.mutate(items, { ...after, onSuccess: () => toast.success(`상점을 줬어요 · ${total}명`) });
    };
    const undo = (it: RewardPreviewItem) => {
        if (!it.given || !confirm(`'${it.title}' 상점을 취소할까요? ${it.given.member_ids.length}명의 +${it.given.score}점을 장부에서 되돌려요.`)) return;
        cancel.mutate(it.given.reward_id, { ...after, onSuccess: () => toast.success("상점 지급을 취소했어요") });
    };

    const teamName = new Map(r.teams.map((t) => [t.id, t.name]));

    return (
        <>
            {!data.items.length && <p className="rounded-xl bg-[var(--color-muted)] p-4 text-sm text-[var(--color-text-secondary)]">
                상점을 줄 수 있는 질문이 없어요. 사람 고르기나 사람 순위 매기기 질문에서만 줄 수 있어요.
            </p>}
            {data.items.map((it) => {
                const x = st[it.question_id];
                const title = (it.title || "제목 없는 질문") + (it.hidden ? " (지운 질문)" : "");
                if (it.given) return (
                    <div key={it.question_id} className="flex flex-wrap items-center gap-2.5 rounded-2xl border border-[var(--color-border)] bg-gray-50 px-3.5 py-3 text-sm text-[var(--color-text-secondary)]">
                        <span className="rounded-md bg-green-100 px-2 py-0.5 text-[11px] font-bold text-green-700">지급됨</span>
                        <span className="min-w-0 flex-1 break-words">{title} · {it.given.member_ids.length}명 +{it.given.score}</span>
                        <button type="button" onClick={() => undo(it)} disabled={cancel.isPending || busy}
                            className="h-9 rounded-lg border border-[var(--color-border)] bg-white px-3 text-[13px] text-gray-900 disabled:opacity-50">지급 취소</button>
                    </div>
                );
                const empty = !it.rows.length;
                const tie = x.tie;
                const key = keyFor(it);
                const pos = (row: RewardRow) => 1 + it.rows.filter((y) => cmp(key(y), key(row)) > 0).length;
                const tieCount = it.rows.filter((y) => tie.has(y.member_id) && x.picked.has(y.member_id)).length;
                const label = (row: RewardRow) => {
                    const t = tie.has(row.member_id);
                    return (
                        <label key={`${row.team_id ?? ""}-${row.member_id}`} className={cn("flex min-h-[44px] items-center gap-2 rounded-xl border px-2.5 text-[13px]",
                            t ? "border-amber-200 bg-amber-50" : "border-[var(--color-border)]")}>
                            <input type="checkbox" className="h-4 w-4 shrink-0 accent-[var(--color-accent)]" checked={x.picked.has(row.member_id)}
                                onChange={(e) => toggle(it.question_id, row.member_id, e.target.checked)} />
                            {it.kind === "team"
                                ? <span className={t ? "text-amber-800" : "text-[var(--color-text-secondary)]"}>{teamName.get(row.team_id!) ?? `${row.team_id}팀`}{t ? " 동점" : ""}</span>
                                : <span className={cn("w-8", t ? "text-amber-800" : "text-[var(--color-text-secondary)]")}>{pos(row)}위</span>}
                            <b className="min-w-0 break-words">{row.name}</b>
                            {it.kind === "top" && <span className={cn("ml-auto shrink-0", t ? "text-amber-800" : "text-[var(--color-text-secondary)]")}>
                                {row.votes}{qmap.get(it.question_id)?.type === "rank" ? "점" : "표"}{t ? " · 동점" : ""}
                            </span>}
                        </label>
                    );
                };
                const noVoteTeams = it.kind === "team" ? r.teams.filter((t) => !it.rows.some((y) => y.team_id === t.id)) : [];
                return (
                    <div key={it.question_id} className={cn("flex flex-col gap-2.5 rounded-2xl border p-3.5", x.on ? "border-[var(--color-accent)] ring-1 ring-[var(--color-accent)]" : "border-[var(--color-border)]")}>
                        <div className="flex flex-wrap items-center gap-2.5">
                            <label className="flex min-w-0 items-center gap-2.5">
                                <input type="checkbox" className={box} checked={x.on} disabled={empty || !x.picked.size}
                                    onChange={(e) => set(it.question_id, { on: e.target.checked })} aria-label={`${title} 지급`} />
                                <b className="min-w-0 break-words text-[15px]">{title}</b>
                            </label>
                            {it.kind === "team" ? (
                                <span className="rounded-md bg-violet-100 px-2 py-0.5 text-[11px] font-bold text-violet-700">같은 팀원 · 팀마다 1등</span>
                            ) : (
                                <span className="flex items-center gap-1.5 text-[13px]">
                                    <span className="rounded-md bg-[var(--color-muted)] px-2 py-0.5 text-[11px] font-bold text-gray-700">상위</span>
                                    <input type="number" min={1} max={99} value={x.n} aria-label="상위 몇 명" className={cn(field, "h-8 w-14 px-1.5")}
                                        onChange={(e) => {
                                            const n = Math.max(1, Math.min(99, Number(e.target.value) || 1));
                                            const { checked: picked, tie } = pickTop(it.rows, n, key);
                                            set(it.question_id, { n, picked, tie, on: x.on && picked.size > 0 });
                                        }} />명
                                </span>
                            )}
                        </div>
                        {empty ? <p className="text-[13px] text-[var(--color-text-muted)]">받을 사람 없음{r.questions[it.question_id]?.n ? " — 표를 받은 사람이 없어요" : " — 응답이 없어요"}</p> : (
                            <div className={it.kind === "team" ? "grid grid-cols-[repeat(auto-fill,minmax(160px,1fr))] gap-1.5" : "flex flex-col gap-1.5"}>
                                {it.rows.map(label)}
                                {noVoteTeams.map((t) => (
                                    <span key={t.id} className="flex min-h-[44px] items-center rounded-xl border border-dashed border-[var(--color-border)] px-2.5 text-[13px] text-[var(--color-text-muted)]">
                                        {t.name} · 받을 사람 없음
                                    </span>
                                ))}
                            </div>
                        )}
                        {it.kind === "top" && tieCount > 0 && x.picked.size > x.n && (
                            <p className="text-xs text-amber-800">
                                {x.n}명 뽑는데 동점이라 {x.picked.size}명이 체크됐어요. 빼고 싶은 사람은 체크를 풀어도 되고, 그대로 다 줘도 돼요.
                            </p>
                        )}
                        {!empty && (
                            <div className="flex flex-wrap items-center gap-2 text-[13px]">
                                <span className="font-bold">점수</span>
                                <input type="number" min={1} max={100} value={x.score} aria-label="점수" className={cn(field, "w-16")}
                                    onChange={(e) => set(it.question_id, { score: e.target.value })} />
                                <span className="ml-1.5 font-bold">사유</span>
                                <input value={x.reason} maxLength={200} aria-label="사유" className={cn(field, "min-w-0 flex-[1_1_180px]")}
                                    onChange={(e) => set(it.question_id, { reason: e.target.value })} />
                            </div>
                        )}
                    </div>
                );
            })}
            <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[13px] text-[var(--color-text-secondary)]">
                    {data.can_give ? `합계 ${total}명 · 장부에 기록돼요` : "마감한 뒤에 줄 수 있어요"}
                </span>
                <span className="flex gap-2">
                    <button type="button" onClick={onClose} className="h-12 rounded-xl border border-[var(--color-border)] px-[18px] text-[15px]">닫기</button>
                    <button type="button" onClick={submit} disabled={!data.can_give || !chosen.length || give.isPending || busy}
                        className="h-12 rounded-xl bg-[var(--color-accent)] px-[22px] text-[15px] font-bold text-white hover:opacity-90 disabled:opacity-40">
                        체크한 질문 지급
                    </button>
                </span>
            </div>
        </>
    );
}

export function RewardDialog({ s, r, open, onOpenChange }: { s: Survey; r: SurveyResults; open: boolean; onOpenChange: (v: boolean) => void }) {
    const { data, isLoading, refetch } = useRewardPreview(s.id, open);
    // 창 포커스 같은 뒤쪽 새로고침에는 고치던 점수·사유·체크를 지키고, 지급·취소 뒤에만 새로 그린다
    const [gen, setGen] = useState(0);
    const reload = async () => { await refetch(); setGen((g) => g + 1); };
    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="flex max-h-[calc(100dvh-32px)] max-w-[620px] flex-col gap-4 overflow-y-auto rounded-[20px] bg-white p-5 sm:p-[26px]">
                <div>
                    <DialogTitle className="text-xl font-bold">상점 주기</DialogTitle>
                    <DialogDescription className="mt-1.5 text-sm text-[var(--color-text-secondary)]">
                        사람이 결과로 나오는 질문마다 따로 줘요. 받을 사람은 미리 체크해뒀어요.
                    </DialogDescription>
                </div>
                {isLoading || !data ? <p className="py-8 text-center text-sm text-[var(--color-text-muted)]">불러오는 중…</p>
                    : <Body key={gen} s={s} r={r} data={data} reload={reload} onClose={() => onOpenChange(false)} />}
            </DialogContent>
        </Dialog>
    );
}
