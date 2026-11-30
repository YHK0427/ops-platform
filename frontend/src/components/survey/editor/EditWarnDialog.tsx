import { useState, type ReactNode } from "react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import type { Anonymity, Audience, Blocked, NeedsAck, Survey, SurveyQuestion } from "@/types/survey";
import { cloneQuestion, hasPeopleQuestion, reduce, type EditorDoc } from "./useEditorState";
import { ANON_LABEL, AUD_LABEL } from "./SettingsSheet";
import { fmtWhen } from "./PublishDialog";

/** 받침 있으면 을, 없으면 를 */
const eul = (w: string) => {
    const t = w.replace(/[\s)\]'"」』.]+$/, "");
    const last = t.slice(-1);
    if (/[0-9]/.test(last)) return "013678".includes(last) ? "을" : "를"; // 영·일·삼·육·칠·팔
    const c = last.charCodeAt(0);
    return c >= 0xac00 && c <= 0xd7a3 && (c - 0xac00) % 28 ? "을" : "를";
};
const q = (t: unknown) => `'${String(t || "제목 없는 질문")}'`;

// ── 서버(마지막 저장)에 있던 것으로 되돌리기 — 순수 함수 ────────────────────────

const findQ = (d: { schema: EditorDoc["schema"] }, id: string) => {
    for (const p of d.schema.pages) {
        const index = p.questions.findIndex((x) => x.id === id);
        if (index >= 0) return { q: p.questions[index], pageId: p.id, index };
    }
    return null;
};
const replaceQ = (d: EditorDoc, nq: SurveyQuestion) => reduce(d, { type: "updateQuestion", q: nq });
/** 서버의 그 질문을 지금 문서에 — 있으면 바꾸고 없으면 원래 자리에 */
function putBack(d: EditorDoc, server: Survey, qid: string): EditorDoc {
    const sv = findQ(server, qid);
    if (!sv) return d;
    return findQ(d, qid) ? replaceQ(d, sv.q) : reduce(d, { type: "restore", items: [sv] });
}

/** 확인이 필요한 변경 하나를 "안 하기"로 되돌린다. rename 은 지운 선택지를 그 이름으로 되살린다 */
function revertNeed(d: EditorDoc, n: NeedsAck, server: Survey, rename?: string): EditorDoc {
    const [qid, oid] = n.ref.split("/");
    switch (n.kind) {
        case "option_removed": {
            const sv = findQ(server, qid), cur = findQ(d, qid);
            const i = sv?.q.config.options?.findIndex((o) => o.id === oid) ?? -1;
            if (!sv || !cur || i < 0) return d;
            const opts = [...(cur.q.config.options ?? [])];
            opts.splice(Math.min(i, opts.length), 0, { ...sv.q.config.options![i], label: rename?.trim() || sv.q.config.options![i].label });
            return replaceQ(d, { ...cur.q, config: { ...cur.q.config, options: opts } });
        }
        case "question_removed":
            return putBack(d, server, qid);
        case "made_required": {
            const cur = findQ(d, qid);
            return cur ? replaceQ(d, { ...cur.q, required: false }) : d;
        }
        case "count_reduced": {
            const sv = findQ(server, qid), cur = findQ(d, qid);
            if (!sv || !cur) return d;
            const keys = ["exact", "min", "max", "count", "count_mode", "top_n"] as const;
            const config = { ...cur.q.config };
            for (const k of keys) (config as Record<string, unknown>)[k] = sv.q.config[k];
            return replaceQ(d, { ...cur.q, config });
        }
        case "closes_earlier":
            return reduce(d, { type: "settings", patch: { closes_at: server.closes_at } });
        case "audience_reduced":
            return reduce(d, { type: "settings", patch: { audience: server.audience, audience_member_ids: server.audience_member_ids, audience_user_ids: server.audience_user_ids } });
        case "anonymity_strengthened":
            return reduce(d, { type: "settings", patch: { anonymity: server.anonymity } });
        default:
            return d;
    }
}

type Choice = [title: string, desc: string];
/** 항목별 [제목, 하기, 안 하기] */
function needText(n: NeedsAck): { head: string; sub?: string; yes: Choice; no: Choice } {
    const d = n.detail as unknown as Record<string, unknown>;
    const k = n.affected;
    switch (n.kind) {
        case "option_removed": {
            const label = String(d.label || "선택지");
            if (!k) {
                return {
                    head: `'${label}' 선택지를 지워요`, sub: `${q(d.title)} 질문 · 아직 고른 사람이 없어요`,
                    yes: ["지우기", "결과에는 \"지운 선택지\"로 남아요."],
                    no: ["이름만 바꾸기", "오타였다면 이걸로. 같은 선택지로 이어져요."],
                };
            }
            return {
                head: `'${label}'${eul(label)} 이미 ${k}명이 골랐어요`, sub: `${q(d.title)} 질문`,
                yes: [`지우기 — ${k}명의 답은 결과에 남겨두기`, "결과에 \"지운 선택지\"로 따로 보여요. 새로 답하는 사람에겐 안 보여요."],
                no: ["이름만 바꾸기", `오타였다면 이걸로. ${k}명의 답은 새 이름으로 그대로 이어져요.`],
            };
        }
        case "question_removed":
            return {
                head: k ? `${q(d.title)} 질문에 ${k}명이 답했어요` : `${q(d.title)} 질문을 지워요 · 아직 답한 사람이 없어요`,
                yes: ["지우기 — 답은 숨겨서 보관", "결과의 \"지운 질문\"에 남아 있어 다시 볼 수 있어요."],
                no: ["지우지 않기", "질문을 원래 자리로 되돌려요."],
            };
        case "made_required":
            return {
                head: `${q(d.title)}${eul(String(d.title || "질문"))} 필수로 바꿔요`,
                yes: ["필수로 바꾸기", `이미 낸 ${k}명은 그대로예요. 새로 답하는 사람부터 꼭 답해야 해요.`],
                no: ["그대로 두기", "필수가 아닌 채로 둬요."],
            };
        case "count_reduced":
            return {
                head: `${q(d.title)} 고르는 개수를 줄여요`,
                yes: ["줄이기", `${k ? `이미 답한 ${k}명의 답은 그대로 남아요. ` : ""}새로 답하는 사람부터 바뀐 개수를 따라요.`],
                no: ["원래대로", "고르는 개수를 되돌려요."],
            };
        case "closes_earlier":
            return {
                head: `마감을 ${d.new ? fmtWhen(String(d.new)) : ""}로 앞당겨요`,
                yes: ["앞당기기", k ? `아직 안 낸 ${k}명은 그때까지만 낼 수 있어요.` : "아직 안 낸 사람은 그때까지만 낼 수 있어요."],
                no: ["원래대로", d.old ? `${fmtWhen(String(d.old))} 마감으로 둬요` : "마감 없이 둬요"],
            };
        case "audience_reduced": {
            const from = AUD_LABEL[d.old as Audience] ?? String(d.old), to = AUD_LABEL[d.new as Audience] ?? String(d.new);
            const names = (d.dropped as string[] | undefined) ?? [];
            const who = names.length ? `${names.slice(0, 3).join(", ")}${k > 3 ? ` 외 ${k - 3}명` : ""}` : "";
            return {
                head: k ? `응답 대상에서 ${k}명이 빠져요` : `응답 대상을 '${to}'(으)로 줄여요`,
                sub: from !== to ? `'${from}' → '${to}'` : undefined,
                yes: ["줄이기", `${who ? `${who} 님은 더 못 내요. ` : d.old === "ANYONE" ? "계정 없는 사람은 더 못 내요. " : ""}이미 받은 답은 그대로 남아요.`],
                no: ["원래대로", from !== to ? `'${from}'(으)로 둬요` : "명단을 원래대로 되돌려요"],
            };
        }
        case "anonymity_strengthened": {
            const to = ANON_LABEL[d.new as Anonymity] ?? "익명", from = ANON_LABEL[d.old as Anonymity] ?? "실명";
            return {
                head: `이미 받은 응답도 ${to}으로 바뀌어요 — 되돌릴 수 없어요`,
                sub: `응답 ${k}개`,
                yes: [`${to}으로 바꾸기`, d.new === "ANON_STRICT"
                    ? "이름·제출 시각·수정 기록을 지우고 날짜만 남겨요. 이미 낸 사람도 더는 고칠 수 없어요."
                    : "운영진 화면·엑셀에서 응답자 이름과 제출 시각이 사라져요. 낸 사람은 마감 전까지 계속 고칠 수 있어요."],
                no: ["그대로 두기", `${from}으로 둬요`],
            };
        }
        default:
            return { head: "응답에 영향을 주는 변경이에요", yes: ["바꾸기", ""], no: ["원래대로", ""] };
    }
}

// ── 껍데기: 컴퓨터는 가운데 창, 휴대폰은 아래 시트 ───────────────────────────

function Shell({ mobile, title, desc, children, onClose }: { mobile: boolean; title: string; desc?: string; children: ReactNode; onClose: () => void }) {
    if (mobile) {
        return (
            <Sheet open onOpenChange={(v) => !v && onClose()}>
                <SheetContent side="bottom" role="alertdialog" className="flex max-h-[90dvh] flex-col gap-3.5 overflow-y-auto rounded-t-[22px] bg-white px-[18px] pb-[max(24px,env(safe-area-inset-bottom))] pt-2.5">
                    <span aria-hidden className="h-[5px] w-10 self-center rounded-full bg-zinc-300" />
                    <SheetTitle className="text-lg font-bold">{title}</SheetTitle>
                    <SheetDescription className={cn("text-sm leading-relaxed text-zinc-700", !desc && "sr-only")}>{desc || title}</SheetDescription>
                    {children}
                </SheetContent>
            </Sheet>
        );
    }
    return (
        <Dialog open onOpenChange={(v) => !v && onClose()}>
            <DialogContent role="alertdialog" className="flex max-h-[90dvh] max-w-[520px] flex-col gap-3.5 overflow-y-auto rounded-[18px] bg-white p-[22px]">
                <DialogTitle className="text-[17px] font-bold">{title}</DialogTitle>
                <DialogDescription className={cn("text-sm leading-relaxed text-zinc-700", !desc && "sr-only")}>{desc || title}</DialogDescription>
                {children}
            </DialogContent>
        </Dialog>
    );
}

const radioCls = (on: boolean) => cn("flex cursor-pointer items-start gap-2.5 rounded-xl border p-3.5 text-sm",
    on ? "border-[1.5px] border-[var(--color-accent-hover)] bg-rose-50" : "border-[var(--color-border)]");

/**
 * 응답이 들어온 설문을 고쳐 저장했더니 서버가 "물어보고 해요"(409 needs_ack)라고 한 것 — 항목마다 하기/안 하기를 고른다.
 * 저장 → onSave(되돌릴 건 되돌린 문서, 하기로 한 것의 acks). 취소 → 전부 되돌린 문서.
 */
export function NeedsAckDialog({ items, doc, server, mobile, onSave, onCancel }: {
    items: NeedsAck[]; doc: EditorDoc; server: Survey; mobile: boolean;
    /** notify = "다시 골라주세요" 알림 보낼 선택지 ref ("qid/oid") */
    onSave: (d: EditorDoc, acks: { kind: string; ref: string }[], notify: string[]) => void;
    /** acks = 되돌릴 수 없어 그대로 둘 것 (보통 비어 있음) */
    onCancel: (d: EditorDoc, acks: { kind: string; ref: string }[]) => void;
}) {
    const [pick, setPick] = useState<Record<string, "yes" | "no">>({});
    const [names, setNames] = useState<Record<string, string>>({});
    const [notify, setNotify] = useState<Record<string, boolean>>({});
    const key = (n: NeedsAck) => `${n.kind}:${n.ref}`;
    // 고른 사람을 서버가 찾을 수 있고(완전 익명 아님) 다시 고칠 수 있을 때만
    const canNotify = (n: NeedsAck) => n.kind === "option_removed" && n.affected > 0
        && server.anonymity !== "ANON_STRICT" && doc.settings.allow_edit;
    // 사람 고르기 질문이 있으면 "링크 있는 누구나"로 되돌릴 수 없다 (되돌려도 바로 다시 바뀐다)
    const noRevert = (n: NeedsAck) => n.kind === "audience_reduced" && server.audience === "ANYONE" && hasPeopleQuestion(doc.schema);
    const build = (all: "keep" | "pick") => {
        let d = doc;
        const acks: { kind: string; ref: string }[] = [];
        for (const n of items) {
            if ((all === "pick" || noRevert(n)) && (pick[key(n)] ?? "yes") === "yes") acks.push({ kind: n.kind, ref: n.ref });
            else d = revertNeed(d, n, server, names[key(n)]);
        }
        return { d, acks };
    };
    const one = items.length === 1 ? items[0] : null;
    const allDelete = items.every((n) => n.kind === "option_removed" && (pick[key(n)] ?? "yes") === "yes");
    return (
        <Shell mobile={mobile} title={one ? needText(one).head : `응답에 영향을 주는 수정이 ${items.length}개 있어요`}
            desc={one ? needText(one).sub : "하나씩 골라주세요. 이미 받은 답은 어느 쪽이든 지워지지 않아요."}
            onClose={() => { const { d, acks } = build("keep"); onCancel(d, acks); }}>
            {items.map((n) => {
                const t = needText(n), k = key(n), v = pick[k] ?? "yes";
                const srvLabel = n.kind === "option_removed" ? String((n.detail as unknown as Record<string, unknown>).label ?? "") : "";
                return (
                    <div key={k} role="radiogroup" aria-label={t.head} className="flex flex-col gap-2">
                        {!one && <p className="text-sm font-bold">{t.head}{t.sub && <span className="ml-1 font-normal text-[var(--color-text-secondary)]">· {t.sub}</span>}</p>}
                        {(["yes", "no"] as const).filter((c) => c === "yes" || !noRevert(n)).map((c) => (
                            <label key={c} className={radioCls(v === c)}>
                                <input type="radio" name={`ack-${k}`} checked={v === c} onChange={() => setPick((p) => ({ ...p, [k]: c }))}
                                    className="mt-[3px] h-4 w-4 shrink-0 accent-[var(--color-accent-hover)]" />
                                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                                    <b>{t[c][0]}</b>
                                    {t[c][1] && <span className="text-[13px] text-[var(--color-text-secondary)]">{t[c][1]}</span>}
                                    {c === "no" && n.kind === "option_removed" && v === "no" && (
                                        <input autoFocus aria-label="새 이름" value={names[k] ?? srvLabel} maxLength={200}
                                            onChange={(e) => setNames((x) => ({ ...x, [k]: e.target.value }))}
                                            className="mt-1.5 h-10 rounded-lg border border-[var(--color-border)] bg-white px-2.5 text-base sm:text-sm" />
                                    )}
                                </span>
                            </label>
                        ))}
                        {canNotify(n) && (
                            <label className="flex min-h-[44px] cursor-pointer items-center gap-2 text-sm">
                                <input type="checkbox" checked={notify[k] ?? true} onChange={(e) => setNotify((x) => ({ ...x, [k]: e.target.checked }))}
                                    className="h-[18px] w-[18px] shrink-0 accent-[var(--color-accent-hover)]" />
                                이 {n.affected}명에게 "다시 골라주세요" 알림 보내기
                            </label>
                        )}
                    </div>
                );
            })}
            <div className="flex justify-end gap-2 pt-1">
                <button type="button" onClick={() => { const { d, acks } = build("keep"); onCancel(d, acks); }}
                    className="h-11 rounded-xl border border-[var(--color-border)] bg-white px-4 text-sm hover:bg-[var(--color-hover)]">
                    취소 (바꾸기 전으로)
                </button>
                <button type="button" onClick={() => { const { d, acks } = build("pick"); onSave(d, acks, items.filter((n) => canNotify(n) && (notify[key(n)] ?? true)).map((n) => n.ref)); }}
                    className="h-11 rounded-xl bg-[var(--color-text-primary)] px-[18px] text-sm font-bold text-white">
                    {allDelete ? "지우기" : "저장"}
                </button>
            </div>
        </Shell>
    );
}

// ── 막아둔 변경 (422 blocked) ──────────────────────────────────────────────

/** copy = 새 질문으로 복사해서 바꾸기 (종류 바꾸기만), dup = 설문 복제 제안 (명단·회차) */
function blockedText(b: Blocked, n: number): { head: string; body: string; copy: boolean; dup?: boolean } {
    const d = b.detail as unknown as Record<string, unknown>;
    switch (b.kind) {
        case "type_changed":
            return { head: "질문 종류는 바꿀 수 없어요", body: `${q(d.title)} — 응답이 이미 ${n}개 들어와 있어요. 종류를 바꾸면 받은 답을 읽을 수 없게 돼요.`, copy: true };
        case "roster_changed":
            return { head: "후보 명단은 바꿀 수 없어요", body: `${q(d.title)} — 응답이 이미 ${n}개 들어와 있어요. 명단이나 세션을 바꾸면 받은 표가 엉켜요. 다른 명단으로 받으려면 설문을 복제해서 새로 만들어요.`, copy: false, dup: true };
        case "anonymity_weakened":
            return { head: "실명 쪽으로는 바꿀 수 없어요", body: "익명으로 받기로 한 약속이라, 응답이 들어온 뒤에는 바꿀 수 없어요.", copy: false };
        case "team_session_changed":
            return { head: "팀 세션은 바꿀 수 없어요", body: "이미 받은 답이 그 세션 팀 기준이에요. 다른 세션으로 하려면 설문을 복제해서 새로 만들어요.", copy: false, dup: true };
        default:
            return { head: "응답이 있어 바꿀 수 없어요", body: String(d.title ?? ""), copy: false };
    }
}

/** "새 질문으로 복사해서 바꾸기" — 원래 질문은 서버 모습 그대로 숨기고, 고친 모습은 새 ID 의 새 질문으로 바로 뒤에 */
function copyAsNew(d: EditorDoc, server: Survey, qid: string): EditorDoc {
    const sv = findQ(server, qid), cur = findQ(d, qid);
    if (!sv || !cur) return d;
    const fresh = cloneQuestion(cur.q);
    if (fresh.config.options) fresh.config.options = fresh.config.options.filter((o) => !o.deleted);
    const hidden = replaceQ(d, { ...sv.q, hidden: true });
    return reduce(hidden, { type: "addQuestion", q: fresh, afterQid: qid });
}

function revertBlocked(d: EditorDoc, b: Blocked, server: Survey): EditorDoc {
    if (b.kind === "anonymity_weakened") return reduce(d, { type: "settings", patch: { anonymity: server.anonymity } });
    if (b.kind === "team_session_changed") {
        // 서버의 같은 팀원 질문을 전부 원래대로
        const ids = server.schema.pages.flatMap((p) => p.questions)
            .filter((x) => (x.type === "people" ? x.config.source : x.config.people_source?.source) === "SAME_TEAM").map((x) => x.id);
        return ids.reduce((acc, id) => putBack(acc, server, id), d);
    }
    return putBack(d, server, b.ref);
}

/** 막아둔 변경 — 항목마다 [새 질문으로 복사해서 바꾸기] 또는 [그냥 두기]. 고를 때마다 onApply(새 문서, 남은 항목) */
export function BlockedDialog({ items, doc, server, mobile, onApply, onDuplicate }: {
    items: Blocked[]; doc: EditorDoc; server: Survey; mobile: boolean;
    onApply: (d: EditorDoc, rest: Blocked[]) => void;
    /** 이 설문은 원래대로 두고, 복제본을 만들어 거기서 고치기 */
    onDuplicate: (d: EditorDoc) => void;
}) {
    const n = server.response_count ?? 0;
    const first = blockedText(items[0], n);
    const resolve = (b: Blocked, how: "copy" | "keep") =>
        onApply(how === "copy" ? copyAsNew(doc, server, b.ref) : revertBlocked(doc, b, server), items.filter((x) => x !== b));
    const one = items.length === 1;
    return (
        <Shell mobile={mobile} title={one ? first.head : "응답이 있어 바꿀 수 없는 수정이 있어요"} desc={one ? first.body : undefined}
            onClose={() => onApply(items.reduce((acc, b) => revertBlocked(acc, b, server), doc), [])}>
            {items.map((b) => {
                const t = blockedText(b, n);
                return (
                    <div key={`${b.kind}:${b.ref}`} className="flex flex-col gap-2">
                        {!one && <p className="text-sm"><b>{t.head}</b> <span className="text-[var(--color-text-secondary)]">{t.body}</span></p>}
                        {t.dup && (
                            <button type="button" onClick={() => onDuplicate(items.reduce((acc, x) => revertBlocked(acc, x, server), doc))}
                                className="flex min-h-[56px] flex-col gap-0.5 rounded-[14px] border-[1.5px] border-[var(--color-accent-hover)] bg-rose-50 px-3.5 py-2.5 text-left text-[15px] font-bold">
                                설문 복제해서 새로 만들기
                                <span className="text-xs font-normal text-[var(--color-text-secondary)]">이 설문은 원래대로 두고, 복제본을 열어요</span>
                            </button>
                        )}
                        {t.copy && (
                            <button type="button" onClick={() => resolve(b, "copy")}
                                className="flex min-h-[56px] flex-col gap-0.5 rounded-[14px] border-[1.5px] border-[var(--color-accent-hover)] bg-rose-50 px-3.5 py-2.5 text-left text-[15px] font-bold">
                                새 질문으로 복사해서 바꾸기
                                <span className="text-xs font-normal text-[var(--color-text-secondary)]">원래 질문은 숨겨두고 답은 결과에 남아요</span>
                            </button>
                        )}
                        <button type="button" onClick={() => resolve(b, "keep")}
                            className="h-[50px] rounded-[14px] border border-[var(--color-border)] bg-white text-[15px] hover:bg-[var(--color-hover)]">
                            {t.copy || t.dup ? "그냥 두기" : "알겠어요 — 원래대로 두기"}
                        </button>
                    </div>
                );
            })}
        </Shell>
    );
}

/** 노란 띠 "자세히" — 응답이 있을 때 무엇이 바로 되고 무엇을 묻는지 */
export function EditRulesList() {
    const row = "flex flex-col gap-1 text-[13px]";
    const note = "text-xs text-[var(--color-text-secondary)]";
    return (
        <div className="flex flex-col gap-3.5">
            <div className={row}>
                <b className="text-emerald-700">바로 돼요</b>
                <span>글자·오타 고치기, 설명 고치기</span>
                <span>선택지 추가, 질문 추가 <span className={note}>(이미 낸 사람은 "답 안 함")</span></span>
                <span>마감 늘리기, 알림 설정</span>
            </div>
            <div className={row}>
                <b className="text-amber-700">물어보고 해요</b>
                <span>선택지 지우기·이름 바꾸기</span>
                <span>질문 지우기 <span className={note}>(답은 숨겨 보관)</span></span>
                <span>필수로 바꾸기 <span className={note}>(이미 낸 사람은 그대로)</span></span>
                <span>고르는 수 줄이기 <span className={note}>(넘게 고른 답 표시)</span></span>
                <span>마감 앞당기기, 대상 줄이기</span>
                <span>더 익명으로 <span className={note}>(받은 응답도 바뀌고 되돌릴 수 없어요)</span></span>
            </div>
            <div className={row}>
                <b className="text-rose-700">막아둬요</b>
                <span>질문 종류 바꾸기 <span className={note}>→ "새 질문으로 복사해서 바꾸기"</span></span>
                <span>익명을 실명으로 <span className={note}>(익명 약속이라)</span></span>
                <span>후보 명단·팀 세션 바꾸기</span>
            </div>
        </div>
    );
}
