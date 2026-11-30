/* eslint-disable react-refresh/only-export-components -- 컴포넌트와 헬퍼를 한 파일에 둔다 (HMR 경고일 뿐) */
import { useState } from "react";
import { toast } from "sonner";
import { QRCodeSVG } from "qrcode.react";
import { ChevronDown, Link2, Loader2, QrCode } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import {
    AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { useMembers } from "@/hooks/useMembers";
import { useSurveyAction } from "@/hooks/useSurveys";
import type { Survey, SurveySchema, SurveySettings } from "@/types/survey";
import { hasSameTeam } from "./SettingsSheet";
import { cyclePages } from "./PageBlock";

const DOW = "일월화수목금토";
export const fmtWhen = (iso: string) => {
    const d = new Date(iso);
    return `${d.getMonth() + 1}/${d.getDate()}(${DOW[d.getDay()]}) ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};
/** datetime-local 값 (내 시간대) */
const localInput = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
export const surveyLink = (token: string | null) => (token ? `${location.origin}/f/${token}` : "");

/** 링크 복사 + QR — 시작 창과 "링크·QR" 창이 같이 쓴다 */
export function ShareRow({ token, qrOpen = false }: { token: string | null; qrOpen?: boolean }) {
    const [qr, setQr] = useState(qrOpen);
    const url = surveyLink(token);
    const copy = async () => {
        try {
            await navigator.clipboard.writeText(url);
            toast.success("링크를 복사했어요", { description: "카톡에 붙이면 제목이 보여요" });
        } catch {
            toast.error("복사하지 못했어요. 링크를 길게 눌러 복사해 주세요");
        }
    };
    if (!url) return null;
    return (
        <div className="flex min-w-0 flex-col gap-2">
            <div className="flex flex-wrap items-center gap-2">
                <span className="flex min-h-[44px] min-w-0 flex-[1_1_200px] items-center rounded-[10px] border border-[var(--color-border)] bg-[var(--color-muted)] px-3 text-[13px] text-[var(--color-text-secondary)]">
                    <span className="truncate select-all" title={url}>{url.replace(/^https?:\/\//, "")}</span>
                </span>
                <button type="button" onClick={() => void copy()}
                    className="flex h-11 items-center gap-1.5 rounded-[10px] border border-[var(--color-border)] bg-white px-3.5 text-sm font-bold hover:bg-[var(--color-hover)]">
                    <Link2 className="h-4 w-4" aria-hidden />링크 복사
                </button>
                <button type="button" aria-pressed={qr} onClick={() => setQr((v) => !v)}
                    className={cn("flex h-11 items-center gap-1.5 rounded-[10px] border px-3.5 text-sm hover:bg-[var(--color-hover)]",
                        qr ? "border-[var(--color-text-primary)] bg-[var(--color-muted)]" : "border-[var(--color-border)] bg-white")}>
                    <QrCode className="h-4 w-4" aria-hidden />QR
                </button>
            </div>
            {qr && (
                <div className="flex flex-col items-center gap-1 rounded-xl border border-[var(--color-border-subtle)] bg-white p-3">
                    <QRCodeSVG value={url} size={176} marginSize={2} aria-label="설문 링크 QR 코드" />
                    <span className="text-xs text-[var(--color-text-secondary)]">휴대폰 카메라로 찍으면 바로 열려요</span>
                </div>
            )}
        </div>
    );
}

const ANON_SUMMARY = { NAMED: "실명", ANON: "익명 · 마감 전 수정 가능", ANON_STRICT: "완전 익명 · 한 번 내면 못 고쳐요" } as const;

/** 시작 창 — 대상·마감·익명 요약, 지금/예약, 푸시, 링크·QR */
export function PublishDialog({ open, onOpenChange, survey, settings: s, schema, flush, onOpenSettings }: {
    open: boolean; onOpenChange: (v: boolean) => void; survey: Survey; settings: SurveySettings; schema: SurveySchema;
    /** 시작 전에 고친 것 먼저 저장 — 실패하면 false */
    flush: () => Promise<boolean>;
    onOpenSettings: () => void;
}) {
    const [when, setWhen] = useState<"now" | "later">("now");
    const [at, setAt] = useState("");
    const [push, setPush] = useState(true);
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState("");
    const { data: members } = useMembers();
    const openA = useSurveyAction(survey.id, "open");
    const schedA = useSurveyAction(survey.id, "schedule");
    const n = members?.length;
    const who = hasSameTeam(schema) ? "같은 팀원 질문 — 그 세션 팀원"
        : s.audience === "ANYONE" ? "링크 있는 누구나"
            : s.audience === "SELECTED" ? `고른 사람 ${s.audience_member_ids.length}명`
                : `기수원${n != null ? ` ${n}명` : ""}${s.audience === "MEMBERS_STAFF" ? " + 운영진" : ""}`;
    const close = [s.closes_at && fmtWhen(s.closes_at), s.max_responses && `선착순 ${s.max_responses}명`].filter(Boolean).join(" · ") || "정하지 않음";
    const minAt = (() => { const d = new Date(Date.now() + 60_000); d.setSeconds(0, 0); return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16); })();

    // 마감이 이미 지났거나 시작보다 앞이면 시작 못 함 (서버도 400)
    const closeErr = !s.closes_at ? "" : new Date(s.closes_at) <= new Date() ? "마감 시각이 이미 지났어요"
        : when === "later" && at && new Date(s.closes_at) <= new Date(at) ? "마감이 시작보다 앞이에요" : "";
    const start = async () => {
        setErr("");
        if (closeErr) return;
        if (cyclePages(schema).size) return setErr("페이지 이동이 돌고 돌아요. 편집 화면의 빨간 표시를 고친 뒤 시작해 주세요.");
        if (when === "later" && (!at || new Date(at) <= new Date())) return setErr("시작 시각은 지금보다 뒤여야 해요");
        setBusy(true);
        try {
            if (!(await flush())) { setErr("고친 내용이 저장되지 않아 시작하지 못했어요. 위의 저장 표시를 확인해 주세요."); return; }
            if (when === "now") {
                const r = await openA.mutateAsync({ push });
                const w: string[] = r?.warnings ?? [];
                toast.success("응답 받기를 시작했어요", { description: w.length ? w.join("\n") : push ? "대상에게 알림을 보냈어요" : undefined });
            } else {
                // 서버 기본값은 push=false — 항상 같이 보낸다
                await schedA.mutateAsync({ opens_at: new Date(at).toISOString(), push });
                toast.success(`${fmtWhen(new Date(at).toISOString())}에 시작하도록 예약했어요`);
            }
            onOpenChange(false);
        } catch { /* 오류는 훅이 토스트로 */ } finally { setBusy(false); }
    };

    const radio = (on: boolean) => cn("flex min-h-[48px] cursor-pointer items-center gap-2 rounded-xl border px-3 text-sm",
        on ? "border-[1.5px] border-[var(--color-accent-hover)] bg-rose-50 font-bold" : "border-[var(--color-border)]");
    return (
        <Dialog open={open} onOpenChange={(v) => !busy && onOpenChange(v)}>
            <DialogContent className="flex max-h-[92dvh] max-w-[480px] flex-col gap-[18px] overflow-y-auto rounded-2xl bg-white p-5 sm:p-7">
                <div>
                    <DialogTitle className="text-xl font-bold">응답 받기를 시작할까요?</DialogTitle>
                    <DialogDescription className="mt-1.5 text-sm leading-relaxed">기수원 공지의 "설문" 탭과 홈 배너에 바로 떠요.</DialogDescription>
                </div>
                <dl className="flex flex-col gap-1.5 rounded-xl border border-[var(--color-border-subtle)] bg-[var(--color-muted)]/60 p-3.5 text-sm">
                    {([["대상", who], ["마감", close], ["누가 썼는지", ANON_SUMMARY[s.anonymity]]] as const).map(([k, v]) => (
                        <div key={k} className="flex justify-between gap-3"><dt className="shrink-0 text-[var(--color-text-secondary)]">{k}</dt><dd className="text-right font-bold">{v}</dd></div>
                    ))}
                </dl>
                <div role="radiogroup" aria-label="언제 시작" className="flex flex-wrap gap-2">
                    <label className={cn(radio(when === "now"), "flex-[1_1_140px]")}>
                        <input type="radio" name="publish-when" className="h-[18px] w-[18px] accent-[var(--color-accent-hover)]" checked={when === "now"} onChange={() => setWhen("now")} />
                        지금 시작
                    </label>
                    <label className={cn(radio(when === "later"), "flex-[2_1_220px] flex-wrap py-1.5")}>
                        <input type="radio" name="publish-when" className="h-[18px] w-[18px] accent-[var(--color-accent-hover)]" checked={when === "later"} onChange={() => setWhen("later")} />
                        예약
                        <input type="datetime-local" aria-label="시작 시각" min={minAt} value={at}
                            onFocus={() => setWhen("later")} onChange={(e) => { setAt(e.target.value); setWhen("later"); }}
                            className="h-9 min-w-0 flex-1 rounded-lg border border-[var(--color-border)] bg-white px-1.5 text-base font-normal sm:text-[13px]" />
                    </label>
                </div>
                <label className="flex min-h-[52px] cursor-pointer items-center justify-between gap-3 rounded-xl border border-[var(--color-border)] px-3.5 py-2">
                    <span className="flex flex-col">
                        <b className="text-[15px]">대상에게 푸시 알림</b>
                        <span className="text-xs text-[var(--color-text-secondary)]">"새 설문이 있어요 — {survey.title || "제목"}"{when === "later" ? " · 시작할 때 보내요" : ""}</span>
                    </span>
                    <Switch checked={push} onCheckedChange={setPush} aria-label="대상에게 푸시 알림" />
                </label>
                <ShareRow token={survey.public_token} />
                {closeErr && (
                    <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm font-medium text-red-700">
                        {closeErr}
                        <button type="button" onClick={onOpenSettings} className="h-9 rounded-lg bg-white px-3 font-bold text-red-700 ring-1 ring-red-200 hover:bg-red-100">설정 열기</button>
                    </div>
                )}
                {err && <p role="alert" className="text-sm font-medium text-red-600">{err}</p>}
                <div className="flex justify-end gap-2">
                    <button type="button" disabled={busy} onClick={() => onOpenChange(false)}
                        className="h-12 rounded-xl border border-[var(--color-border)] bg-white px-[18px] text-[15px] hover:bg-[var(--color-hover)]">취소</button>
                    <button type="button" disabled={busy || !!closeErr} onClick={() => void start()}
                        className="flex h-12 items-center gap-2 rounded-xl bg-[var(--color-accent-hover)] px-[22px] text-[15px] font-bold text-white disabled:opacity-60">
                        {busy && <Loader2 className="h-4 w-4 animate-spin" />}{when === "now" ? "시작" : "예약하기"}
                    </button>
                </div>
                <p className="text-xs text-[var(--color-text-secondary)]">공지 글에 설문을 붙이고 싶으면, 공지 쓸 때 "설문 붙이기"로 골라요.</p>
            </DialogContent>
        </Dialog>
    );
}

/** 받는 중일 때 "링크·QR" 창 */
export function ShareDialog({ open, onOpenChange, token }: { open: boolean; onOpenChange: (v: boolean) => void; token: string | null }) {
    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="max-w-[440px] rounded-2xl bg-white">
                <DialogTitle>설문 링크</DialogTitle>
                <DialogDescription>카톡에 붙이거나 QR로 보여줘요. 로그인한 기수원은 바로 응답 화면으로 가요.</DialogDescription>
                <ShareRow token={token} qrOpen />
            </DialogContent>
        </Dialog>
    );
}

type Confirm = "pause" | "close" | null;
const CONFIRM = {
    pause: { title: "응답을 잠시 멈출까요?", desc: "기수원 화면에서 설문이 잠시 닫혀요. \"다시 받기\"로 언제든 이어서 받아요.", ok: "멈추기" },
    close: { title: "지금 마감할까요?", desc: "더는 응답을 받지 않아요. 마감한 뒤에도 다시 열 수 있어요.", ok: "마감하기" },
};

/** 머리 오른쪽 상태 버튼 — 작성 중: 시작 / 예약됨: 예약 취소 / 받는 중: 잠시 멈추기·지금 마감 / 멈춤: 다시 받기 */
export function StatusActions({ survey, mobile, onPublish, onShare, onClosesAtChange }: {
    survey: Survey; mobile: boolean; onPublish: () => void; onShare: () => void;
    /** 다시 받기에서 마감을 새로 정했을 때 — 편집 중 문서에도 반영 (안 그러면 다음 자동 저장이 옛 마감으로 되돌린다) */
    onClosesAtChange: (v: string | null) => void;
}) {
    const [ask, setAsk] = useState<Confirm>(null);
    const [newClose, setNewClose] = useState<{ at: string; none: boolean } | null>(null);
    const [menu, setMenu] = useState(false);
    const pause = useSurveyAction(survey.id, "pause");
    const close = useSurveyAction(survey.id, "close");
    const reopen = useSurveyAction(survey.id, "reopen");
    const unschedule = useSurveyAction(survey.id, "unschedule");
    const busy = pause.isPending || close.isPending || reopen.isPending || unschedule.isPending;
    const btn = "flex h-10 shrink-0 items-center gap-1.5 rounded-xl border border-[var(--color-border)] bg-white px-3 text-sm font-semibold hover:bg-[var(--color-hover)] disabled:opacity-50 md:h-11 md:px-4";
    const run = async (c: Exclude<Confirm, null>) => {
        setAsk(null);
        try {
            await (c === "pause" ? pause : close).mutateAsync(undefined);
            toast.success(c === "pause" ? "응답을 잠시 멈췄어요" : "마감했어요");
        } catch { /* 훅이 토스트 */ }
    };
    const resume = async (body?: { closes_at: string | null }) => {
        if (!body && survey.closes_at && new Date(survey.closes_at) <= new Date()) {
            // 마감이 지났으면 새 마감부터 — 기본은 지금부터 하루 뒤 정각
            const d = new Date(Date.now() + 86_400_000); d.setMinutes(0, 0, 0);
            return setNewClose({ at: localInput(d), none: false });
        }
        try {
            const r = await reopen.mutateAsync(body);
            if (body) { onClosesAtChange(r?.closes_at ?? null); setNewClose(null); }
            const w: string[] = r?.warnings ?? [];
            toast.success("다시 응답을 받아요", { description: w.length ? w.join(" · ") : undefined });
        } catch { /* 훅이 토스트 */ }
    };
    const closeDialog = newClose && (
        <AlertDialog open onOpenChange={(v) => !v && !reopen.isPending && setNewClose(null)}>
            <AlertDialogContent className="max-w-sm">
                <AlertDialogHeader>
                    <AlertDialogTitle>마감 시각이 지났어요</AlertDialogTitle>
                    <AlertDialogDescription>새 마감을 정하면 다시 응답을 받아요.</AlertDialogDescription>
                </AlertDialogHeader>
                <div role="radiogroup" aria-label="새 마감" className="flex flex-col gap-2">
                    <label className={cn("flex min-h-[48px] cursor-pointer flex-wrap items-center gap-2 rounded-xl border px-3 py-1.5 text-sm",
                        !newClose.none ? "border-[1.5px] border-[var(--color-accent-hover)] bg-rose-50 font-bold" : "border-[var(--color-border)]")}>
                        <input type="radio" name="reopen-close" checked={!newClose.none} onChange={() => setNewClose({ ...newClose, none: false })}
                            className="h-[18px] w-[18px] accent-[var(--color-accent-hover)]" />
                        새 마감
                        <input type="datetime-local" aria-label="새 마감 시각" value={newClose.at}
                            onFocus={() => setNewClose({ ...newClose, none: false })} onChange={(e) => setNewClose({ at: e.target.value, none: false })}
                            className="h-9 min-w-0 flex-1 rounded-lg border border-[var(--color-border)] bg-white px-1.5 text-base font-normal sm:text-[13px]" />
                    </label>
                    <label className={cn("flex min-h-[48px] cursor-pointer items-center gap-2 rounded-xl border px-3 text-sm",
                        newClose.none ? "border-[1.5px] border-[var(--color-accent-hover)] bg-rose-50 font-bold" : "border-[var(--color-border)]")}>
                        <input type="radio" name="reopen-close" checked={newClose.none} onChange={() => setNewClose({ ...newClose, none: true })}
                            className="h-[18px] w-[18px] accent-[var(--color-accent-hover)]" />
                        마감 없이
                    </label>
                </div>
                <AlertDialogFooter>
                    <AlertDialogCancel className="h-11" disabled={reopen.isPending}>취소</AlertDialogCancel>
                    <button type="button" disabled={reopen.isPending || (!newClose.none && !newClose.at)}
                        onClick={() => {
                            if (!newClose.none && new Date(newClose.at) <= new Date()) return void toast.error("마감 시각은 지금보다 뒤여야 해요");
                            void resume({ closes_at: newClose.none ? null : new Date(newClose.at).toISOString() });
                        }}
                        className="flex h-11 items-center justify-center gap-2 rounded-md bg-[var(--color-text-primary)] px-4 text-sm font-bold text-white disabled:opacity-50">
                        {reopen.isPending && <Loader2 className="h-4 w-4 animate-spin" />}다시 받기
                    </button>
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
    );
    const dialog = ask && (
        <AlertDialog open onOpenChange={(v) => !v && setAsk(null)}>
            <AlertDialogContent className="max-w-sm">
                <AlertDialogHeader>
                    <AlertDialogTitle>{CONFIRM[ask].title}</AlertDialogTitle>
                    <AlertDialogDescription>{CONFIRM[ask].desc}</AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                    <AlertDialogCancel className="h-11">취소</AlertDialogCancel>
                    <AlertDialogAction className={cn("h-11", ask === "close" && "bg-red-600 hover:bg-red-700")} onClick={() => void run(ask)}>{CONFIRM[ask].ok}</AlertDialogAction>
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
    );

    switch (survey.status) {
        case "DRAFT":
            return (
                <button type="button" onClick={onPublish}
                    className="h-10 shrink-0 rounded-xl bg-[var(--color-accent-hover)] px-3.5 text-sm font-bold text-white hover:bg-rose-700 md:h-11 md:px-5 md:text-[15px]">
                    {mobile ? "시작" : "응답 받기 시작"}
                </button>
            );
        case "SCHEDULED":
            return (
                <div className="flex items-center gap-2">
                    {!mobile && survey.opens_at && <span className="text-xs text-[var(--color-text-secondary)]">{fmtWhen(survey.opens_at)} 시작 예약</span>}
                    <button type="button" className={btn} disabled={busy}
                        onClick={() => unschedule.mutateAsync(undefined).then(() => toast.success("예약을 취소했어요", { description: "작성 중으로 돌아갔어요" })).catch(() => {})}>
                        예약 취소
                    </button>
                </div>
            );
        case "OPEN":
            if (mobile) {
                const item = "flex min-h-[44px] w-full items-center rounded-md px-3 text-left text-sm hover:bg-[var(--color-hover)]";
                return (
                    <>
                        <Popover open={menu} onOpenChange={setMenu}>
                            <PopoverTrigger asChild>
                                <button type="button" className={cn(btn, "border-emerald-300 bg-emerald-50 text-emerald-800")} disabled={busy}>
                                    받는 중<ChevronDown className="h-4 w-4" aria-hidden />
                                </button>
                            </PopoverTrigger>
                            <PopoverContent align="end" className="w-48 p-1" role="menu">
                                <button type="button" role="menuitem" className={item} onClick={() => { setMenu(false); onShare(); }}>링크·QR</button>
                                <button type="button" role="menuitem" className={item} onClick={() => { setMenu(false); setAsk("pause"); }}>잠시 멈추기</button>
                                <button type="button" role="menuitem" className={cn(item, "text-red-600")} onClick={() => { setMenu(false); setAsk("close"); }}>지금 마감</button>
                            </PopoverContent>
                        </Popover>
                        {dialog}
                    </>
                );
            }
            return (
                <div className="flex items-center gap-2">
                    <button type="button" className={btn} onClick={onShare}><QrCode className="h-4 w-4" aria-hidden />링크·QR</button>
                    <button type="button" className={btn} disabled={busy} onClick={() => setAsk("pause")}>잠시 멈추기</button>
                    <button type="button" className={cn(btn, "border-red-200 text-red-700 hover:bg-red-50")} disabled={busy} onClick={() => setAsk("close")}>지금 마감</button>
                    {dialog}
                </div>
            );
        case "PAUSED":
        case "CLOSED":
            return (
                <div className="flex items-center gap-2">
                    {!mobile && <button type="button" className={btn} onClick={onShare}><QrCode className="h-4 w-4" aria-hidden />링크·QR</button>}
                    <button type="button" className={cn(btn, "border-transparent bg-[var(--color-text-primary)] text-white hover:bg-black")} disabled={busy} onClick={() => void resume()}>
                        다시 받기
                    </button>
                    {closeDialog}
                </div>
            );
        default:
            return null;
    }
}
