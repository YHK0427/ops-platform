/* eslint-disable react-refresh/only-export-components -- 컴포넌트와 헬퍼를 한 파일에 둔다 (HMR 경고일 뿐) */
import { useState, type ReactNode } from "react";
import { Loader2, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import type { Anonymity, Audience, SurveySchema, SurveySettings, SurveyStatus } from "@/types/survey";
import { useMembers } from "@/hooks/useMembers";
import { useSurveyAction } from "@/hooks/useSurveys";
import { MemberChecklist } from "@/components/survey/questions/people";
import { hasPeopleQuestion } from "./useEditorState";

export const AUD_LABEL: Record<Audience, string> = { MEMBERS_STAFF: "기수원+운영진", MEMBERS: "기수원만", ANYONE: "링크 있는 누구나", SELECTED: "고른 사람만" };
export const ANON_LABEL: Record<Anonymity, string> = { NAMED: "실명", ANON: "익명", ANON_STRICT: "완전 익명" };
const ANON_DESC: Record<Anonymity, string> = {
    NAMED: "실명 — 운영진은 응답자를 봐요",
    ANON: "익명 — 마감 전까지 고칠 수 있어요",
    ANON_STRICT: "완전 익명 — 한 번 내면 못 고쳐요",
};
const ANON_RANK: Record<Anonymity, number> = { NAMED: 0, ANON: 1, ANON_STRICT: 2 };

/** 같은 팀원 질문이 있나 — 있으면 대상은 그 회차 팀원으로 자동 */
export const hasSameTeam = (s: SurveySchema) => s.pages.some((p) => p.questions.some((q) =>
    (q.type === "people" ? q.config.source : q.config.people_source?.source) === "SAME_TEAM"));

/** 같은 팀원 질문들이 고른 세션 수 — 2개 이상이면 시작 못 한다 (서버 validate_schema) */
export const sameTeamSessionCount = (s: SurveySchema) => new Set(s.pages.flatMap((p) => p.questions.flatMap((q) => {
    const src = q.type === "people" ? q.config : q.config.people_source;
    return src?.source === "SAME_TEAM" ? [src.board_id ? `b:${src.board_id}` : `s:${src.session_id ?? ""}`] : [];
}))).size;

const pad = (n: number) => String(n).padStart(2, "0");
/** ISO → 이 기기 시각의 날짜·시각 칸 값 */
export function localParts(iso: string | null): { date: string; time: string } {
    if (!iso) return { date: "", time: "" };
    const d = new Date(iso);
    return { date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, time: `${pad(d.getHours())}:${pad(d.getMinutes())}` };
}
const toIso = (date: string, time: string) => new Date(`${date}T${time || "23:59"}`).toISOString();

const field = "h-11 rounded-[10px] border border-[var(--color-border)] bg-white px-2.5 text-base sm:text-sm";
const check = "h-[18px] w-[18px] shrink-0 accent-[var(--color-accent-hover)]";

/** 숫자 칸 — 지우고 새로 칠 때 값이 튀지 않게 글자로 들고 있다가 1 이상일 때만 반영 */
function Num({ value, onChange, label, disabled }: { value: number; onChange: (n: number) => void; label: string; disabled?: boolean }) {
    const [txt, setTxt] = useState<string | null>(null);
    return (
        <input type="number" inputMode="numeric" min={1} aria-label={label} disabled={disabled}
            value={txt ?? value} onBlur={() => setTxt(null)}
            onChange={(e) => { setTxt(e.target.value); const n = Math.floor(Number(e.target.value)); if (n >= 1) onChange(n); }}
            className="h-9 w-16 rounded-lg border border-[var(--color-border)] bg-white px-2 text-right text-base disabled:opacity-40 sm:text-sm" />
    );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
    return (
        <fieldset className="flex flex-col gap-2.5">
            <legend className="mb-2.5 text-sm font-bold">{title}</legend>
            {children}
        </fieldset>
    );
}

/** 시작한 뒤 들어온 기수원·바뀐 명단을 반영 — 이미 받은 답의 팀·후보는 서버가 그대로 둔다 */
function RefreshRoster({ id }: { id: number }) {
    const act = useSurveyAction(id, "refresh-snapshot");
    return (
        <div className="flex flex-col gap-1 rounded-xl bg-[var(--color-muted)] px-3 py-2.5">
            <button type="button" disabled={act.isPending}
                onClick={() => act.mutateAsync(undefined).then(() => toast.success("명단을 다시 불러왔어요")).catch(() => { /* 훅이 토스트 */ })}
                className="flex h-11 items-center justify-center gap-1.5 rounded-lg border border-[var(--color-border)] bg-white text-sm font-semibold hover:bg-[var(--color-hover)] disabled:opacity-50">
                {act.isPending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <RefreshCw className="h-4 w-4" aria-hidden />}
                명단 다시 불러오기
            </button>
            <span className="text-xs leading-relaxed text-[var(--color-text-secondary)]">
                시작한 뒤 새로 들어온 기수원·운영진을 응답 대상에 넣어요. 이미 받은 답의 팀·후보는 그대로예요.
            </span>
        </div>
    );
}

/**
 * 설정 — 컴퓨터는 오른쪽 패널, 휴대폰은 아래에서 올라오는 시트. 바꾸면 바로 문서에 들어가고 자동 저장된다.
 * savedAnonymity: 응답이 있을 때 서버에 저장된 값 — 그보다 실명 쪽으로는 못 고른다.
 */
export function SettingsSheet({ open, onOpenChange, mobile, settings: s, schema, onChange, responseCount, savedAnonymity, opensAt, surveyId, status }: {
    open: boolean; onOpenChange: (v: boolean) => void; mobile: boolean;
    settings: SurveySettings; schema: SurveySchema; onChange: (patch: Partial<SurveySettings>) => void;
    responseCount: number; savedAnonymity: Anonymity;
    /** 예약된 시작 시각 — 마감이 그보다 앞이면 알린다 */
    opensAt?: string | null;
    /** 시작·예약된 설문이면 "명단 다시 불러오기" */
    surveyId?: number; status?: SurveyStatus;
}) {
    const people = hasPeopleQuestion(schema);
    const team = hasSameTeam(schema);
    const close = localParts(s.closes_at);
    const today = localParts(new Date().toISOString()).date;
    const closeWarn = !s.closes_at ? "" : new Date(s.closes_at) <= new Date() ? "마감 시각이 이미 지났어요"
        : opensAt && new Date(s.closes_at) <= new Date(opensAt) ? "마감이 시작 예약보다 앞이에요" : "";
    const strict = s.anonymity === "ANON_STRICT";
    const radios: [Audience, string, string?][] = [
        ["MEMBERS", "기수원만", "기본"],
        ["MEMBERS_STAFF", "기수원 + 운영진", "운영진 대시보드에도 떠요"],
        ["ANYONE", "링크 있는 누구나", people ? "사람 고르기 질문이 있어 못 골라요" : "계정 없어도 됨"],
        ["SELECTED", "고른 사람만", "명단에서 체크"],
    ];
    const picked = new Set(s.audience_member_ids);
    const { data: members = [] } = useMembers();
    return (
        <Sheet open={open} onOpenChange={onOpenChange}>
            <SheetContent side={mobile ? "bottom" : "right"}
                className={cn("flex flex-col gap-[22px] overflow-y-auto bg-white p-5 sm:p-6",
                    mobile ? "max-h-[92dvh] rounded-t-2xl pb-[max(20px,env(safe-area-inset-bottom))]" : "w-full sm:max-w-[460px]")}>
                {mobile && <div aria-hidden className="-mb-3 -mt-2 self-center h-1 w-10 rounded-full bg-[var(--color-border-highlight)]" />}
                <SheetTitle className="text-xl font-bold">설정</SheetTitle>
                <SheetDescription className="sr-only">바꾸면 바로 저장돼요.</SheetDescription>

                <Group title="누가 응답하나요">
                    <div role="radiogroup" aria-label="누가 응답하나요" className="flex flex-col gap-1.5">
                        {radios.map(([v, label, note]) => {
                            const off = v === "ANYONE" && people;
                            const on = s.audience === v;
                            return (
                                <label key={v} className={cn("flex min-h-[44px] items-center gap-2.5 rounded-xl border px-3 text-sm",
                                    on ? "border-[1.5px] border-[var(--color-accent-hover)] bg-rose-50" : "border-[var(--color-border)]",
                                    off ? "cursor-not-allowed opacity-50" : "cursor-pointer")}>
                                    <input type="radio" name="survey-audience" className={check} checked={on} disabled={off}
                                        onChange={() => onChange({ audience: v })} />
                                    {label}
                                    {note && <span className="ml-auto text-right text-xs text-[var(--color-text-secondary)]">{note}</span>}
                                </label>
                            );
                        })}
                    </div>
                    {s.audience === "SELECTED" && (
                        <div className="space-y-1">
                            <p className="text-xs text-[var(--color-text-secondary)]">{picked.size}명 골랐어요</p>
                            <MemberChecklist label="응답할 기수원" checked={(id) => picked.has(id)}
                                onToggle={(id, on) => onChange({ audience_member_ids: on ? [...picked, id] : [...picked].filter((x) => x !== id) })}
                                onAll={(on) => onChange({ audience_member_ids: on ? members.map((m) => m.id) : [] })} />
                        </div>
                    )}
                    <p className="text-xs leading-relaxed text-[var(--color-text-secondary)]">
                        사람 고르기 질문이 있으면 "링크 있는 누구나"는 못 골라요 (기수원 이름이 밖에 보여서).
                        {team && <b className="font-semibold text-violet-700"> 같은 팀원 질문이 있어 대상은 그 세션 팀원으로 자동이에요.</b>}
                    </p>
                    {surveyId && status && ["OPEN", "PAUSED", "SCHEDULED"].includes(status) && <RefreshRoster id={surveyId} />}
                </Group>

                <label className="flex flex-col gap-1.5 text-sm font-bold">
                    누가 썼는지
                    <select value={s.anonymity} onChange={(e) => onChange({ anonymity: e.target.value as Anonymity })} className={cn(field, "font-normal")}>
                        {(Object.keys(ANON_DESC) as Anonymity[]).map((a) => (
                            <option key={a} value={a} disabled={responseCount > 0 && ANON_RANK[a] < ANON_RANK[savedAnonymity]}>{ANON_DESC[a]}</option>
                        ))}
                    </select>
                    <span className="text-xs font-normal text-[var(--color-text-secondary)]">응답이 들어온 뒤에는 실명 쪽으로 바꿀 수 없어요</span>
                </label>

                <Group title="언제까지">
                    <div className="flex flex-wrap gap-2">
                        <input type="date" aria-label="마감 날짜" value={close.date} min={today} className={cn(field, "min-w-0 flex-[1_1_150px]")}
                            onChange={(e) => onChange({ closes_at: e.target.value ? toIso(e.target.value, close.time) : null })} />
                        <input type="time" aria-label="마감 시각" value={close.time} disabled={!close.date} className={cn(field, "min-w-0 flex-[0_1_150px] disabled:opacity-40")}
                            onChange={(e) => close.date && onChange({ closes_at: toIso(close.date, e.target.value) })} />
                        {s.closes_at && (
                            <button type="button" onClick={() => onChange({ closes_at: null })} className="h-11 px-2 text-sm text-[var(--color-text-secondary)] underline-offset-2 hover:underline">
                                마감 없음
                            </button>
                        )}
                    </div>
                    {closeWarn && <p role="alert" className="-mt-1 text-sm font-medium text-red-600">{closeWarn}</p>}
                    <label className="flex min-h-[44px] flex-wrap items-center gap-2 text-sm">
                        <input type="checkbox" className={check} checked={s.max_responses != null}
                            onChange={(e) => onChange({ max_responses: e.target.checked ? 30 : null })} />
                        선착순
                        <Num label="최대 응답 수" value={s.max_responses ?? 30} disabled={s.max_responses == null} onChange={(n) => onChange({ max_responses: n })} />
                        명 차면 마감
                    </label>
                    <label className={cn("flex min-h-[44px] flex-wrap items-center gap-2 text-sm", !s.closes_at && "opacity-50")}>
                        <input type="checkbox" className={check} disabled={!s.closes_at} checked={!!s.closes_at && s.remind_hours != null}
                            onChange={(e) => onChange({ remind_hours: e.target.checked ? 3 : null })} />
                        마감
                        <Num label="몇 시간 전 알림" value={s.remind_hours ?? 3} disabled={!s.closes_at || s.remind_hours == null} onChange={(n) => onChange({ remind_hours: n })} />
                        시간 전 안 한 사람에게 알림
                        {!s.closes_at && <span className="w-full text-xs text-[var(--color-text-secondary)]">마감 날짜를 정하면 쓸 수 있어요</span>}
                    </label>
                </Group>

                <Group title="응답하는 사람에게">
                    <label className={cn("flex min-h-[44px] items-center gap-2 text-sm", strict && "opacity-50")}>
                        <input type="checkbox" className={check} disabled={strict} checked={!strict && s.allow_edit} onChange={(e) => onChange({ allow_edit: e.target.checked })} />
                        마감 전까지 응답 고칠 수 있게
                        {strict && <span className="text-xs text-[var(--color-text-secondary)]">(완전 익명은 못 고쳐요)</span>}
                    </label>
                    <label className="flex min-h-[44px] flex-wrap items-center gap-x-2 text-sm">
                        <input type="checkbox" className={check} checked={s.one_per_person} onChange={(e) => onChange({ one_per_person: e.target.checked })} />
                        한 사람 한 번만 <span className="text-xs text-[var(--color-text-secondary)]">(계정 없는 사람은 이 기기 기준)</span>
                    </label>
                    <label className="flex min-h-[44px] items-center gap-2 text-sm">
                        <input type="checkbox" className={check} checked={s.shuffle_questions} onChange={(e) => onChange({ shuffle_questions: e.target.checked })} />
                        질문 순서 섞기 <span className="text-xs text-[var(--color-text-secondary)]">(페이지 안에서)</span>
                    </label>
                    {schema.pages.length > 1 && (
                        <label className="flex min-h-[44px] items-center gap-2 text-sm">
                            <input type="checkbox" className={check} checked={s.show_progress} onChange={(e) => onChange({ show_progress: e.target.checked })} />
                            진행률 막대 보이기
                        </label>
                    )}
                    <label className="flex flex-col gap-1.5 text-sm">
                        제출 후 보여줄 말
                        <input value={s.confirm_message} maxLength={500} placeholder="응답 고마워요!" className={cn(field, "px-3")}
                            onChange={(e) => onChange({ confirm_message: e.target.value })} />
                    </label>
                </Group>

                <div className="flex-1" />
                <button type="button" onClick={() => onOpenChange(false)}
                    className="h-12 shrink-0 rounded-xl bg-[var(--color-text-primary)] text-[15px] font-bold text-white">
                    완료
                </button>
            </SheetContent>
        </Sheet>
    );
}
