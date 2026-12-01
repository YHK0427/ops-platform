import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { isAxiosError } from "axios";
import { toast } from "sonner";
import api from "@/lib/api";
import memberApi from "@/lib/memberApi";
import publicApi from "@/lib/publicApi";
import { ledgerKeys } from "@/hooks/useLedger";
import { useAuth } from "@/context/AuthContext";
import type {
    Blocked, MySurveyList, NeedsAck, PublicLoginRequired, RespondentSurvey, RewardPreview, SchemaChanged, SubmitBody, Survey,
    SurveyListItem, SurveyFileNames, SurveyResponseItem, SurveyResults, SurveySaveBody,
} from "@/types/survey";

const M = "/surveys/manage";

export const surveyKeys = {
    all: ["surveys"] as const,
    list: (status?: string) => ["surveys", "list", status ?? "ALL"] as const,
    one: (id: number) => ["surveys", "one", id] as const,
    results: (id: number) => ["surveys", "results", id] as const,
    responses: (id: number) => ["surveys", "responses", id] as const,
    rewards: (id: number) => ["surveys", "rewards", id] as const,
    mine: () => ["surveys", "me"] as const,
    mineOne: (id: number) => ["surveys", "me", id] as const,
    pub: (token: string) => ["surveys", "public", token] as const,
};

export function apiErrorMessage(e: unknown, fallback = "문제가 생겼어요. 잠시 뒤 다시 해주세요."): string {
    const d = isAxiosError(e) ? e.response?.data?.detail : null;
    if (typeof d === "string") return d;
    if (Array.isArray(d) && typeof d[0] === "string") return d.join("\n");
    return fallback;
}

// ── 운영진 ───────────────────────────────────────────────────────────────

/** status: DRAFT·SCHEDULED·OPEN·PAUSED·CLOSED·TRASH, 비우면 휴지통 빼고 전부 */
export function useManageSurveys(status?: string) {
    return useQuery({
        queryKey: surveyKeys.list(status),
        queryFn: async () => (await api.get<SurveyListItem[]>(M, { params: status ? { status } : {} })).data,
    });
}

export function useSurvey(id: number | undefined) {
    return useQuery({
        queryKey: surveyKeys.one(id ?? 0),
        enabled: !!id,
        queryFn: async () => (await api.get<Survey>(`${M}/${id}`)).data,
    });
}

export function useCreateSurvey() {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: async (body: { preset_key?: string; copy_from?: number }) => (await api.post<Survey>(M, body)).data,
        onSuccess: () => qc.invalidateQueries({ queryKey: ["surveys", "list"] }),
        onError: (e) => toast.error(apiErrorMessage(e)),
    });
}

export interface SaveHandlers {
    /** 응답이 있는 설문을 고쳐서 확인이 필요한 변경 — 확인받은 뒤 acks 를 넣어 다시 저장 */
    onNeedsAck?: (needs: NeedsAck[]) => void;
    /** 응답이 있어 아예 못 바꾸는 변경 */
    onBlocked?: (blocked: Blocked[]) => void;
    /** 다른 운영진이 먼저 저장함 (base_version 이 낡음) — 최신 version 을 알려준다 */
    onConflict?: (latestVersion?: number) => void;
}

/** 저장 (PUT). 409/422 는 콜백으로 넘기고, 그 외 오류만 토스트. */
export function useSaveSurvey(id: number, h: SaveHandlers = {}) {
    const qc = useQueryClient();
    return useMutation({
        // keepalive fetch — 탭을 닫거나 새로고침해도 나간 저장이 끝까지 간다 (XHR 은 페이지와 같이 취소됨).
        // 브라우저 keepalive 한도(64KB)를 넘는 큰 설문은 평소 요청으로.
        mutationFn: async (body: SurveySaveBody) => (await api.put<Survey>(`${M}/${id}`, body,
            new Blob([JSON.stringify(body)]).size < 60_000 ? { adapter: "fetch", fetchOptions: { keepalive: true } } : undefined)).data,
        onSuccess: (s) => {
            qc.setQueryData(surveyKeys.one(id), (old: Survey | undefined) => (old ? { ...old, ...s } : s));
            qc.invalidateQueries({ queryKey: ["surveys", "list"] });
        },
        onError: (e) => {
            const r = isAxiosError(e) ? e.response : undefined;
            if (r?.status === 409 && Array.isArray(r.data?.needs_ack)) return h.onNeedsAck?.(r.data.needs_ack);
            if (r?.status === 409 && typeof r.data?.version === "number") return h.onConflict?.(r.data.version);
            if (r?.status === 422 && Array.isArray(r.data?.blocked)) return h.onBlocked?.(r.data.blocked);
            // 시작된 설문 저장 검사(422 {errors}) — 자동 저장이 같은 오류로 거듭 실패해도 토스트는 하나만 (id 로 덮어쓰기)
            toast.error(apiErrorMessage(e), { id: `survey-save-${id}`, description: r?.status === 422 ? "고치면 다시 자동 저장돼요" : undefined });
        },
    });
}

export type SurveyAction =
    | "open" | "schedule" | "unschedule" | "pause" | "close" | "reopen"
    | "refresh-snapshot" | "guest-uploads" | "restore" | "remind";

/** 상태 바꾸기 등 POST 한 방짜리. body 예: open {push}, schedule {opens_at, push}, reopen {closes_at} */
export function useSurveyAction(id: number, action: SurveyAction) {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: async (body?: Record<string, unknown>) => (await api.post(`${M}/${id}/${action}`, body ?? {})).data,
        onSuccess: () => qc.invalidateQueries({ queryKey: surveyKeys.all }),
        onError: (e) => toast.error(apiErrorMessage(e)),
    });
}

/** 결과 "지운 질문" 되살리기 — 서버가 version 을 올려 열린 편집기는 다음 저장에서 새로 불러온다 */
export function useRestoreQuestion(id: number) {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: async (qid: string) => (await api.post<Survey>(`${M}/${id}/questions/${qid}/restore`)).data,
        onSuccess: () => qc.invalidateQueries({ queryKey: surveyKeys.all }),
        onError: (e) => toast.error(apiErrorMessage(e)),
    });
}

/** 결과·목록에서 바꾸는 버튼을 보여도 되나 — viewer 는 결과만 본다 (서버도 require_staff 로 막는다) */
export function useCanManage() {
    const role = useAuth().user?.role;
    return role === "admin" || role === "manager";
}

export function useDeleteSurvey() {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: async (id: number) => { await api.delete(`${M}/${id}`); },
        onSuccess: () => qc.invalidateQueries({ queryKey: surveyKeys.all }),
        onError: (e) => toast.error(apiErrorMessage(e)),
    });
}

export function useSurveyResults(id: number | undefined) {
    return useQuery({
        queryKey: surveyKeys.results(id ?? 0),
        enabled: !!id,
        queryFn: async () => (await api.get<SurveyResults>(`${M}/${id}/results`)).data,
    });
}

/** 응답 전부 — 커서를 끝까지 따라간다 (한 설문은 많아야 수백 건) */
export function useSurveyResponses(id: number | undefined) {
    return useQuery({
        queryKey: surveyKeys.responses(id ?? 0),
        enabled: !!id,
        queryFn: async () => {
            const items: SurveyResponseItem[] = [];
            const names = { members: {} as Record<string, string>, users: {} as Record<string, string> };
            const files: SurveyFileNames = {};
            let cursor: number | null = 0;
            while (cursor !== null) {
                const d: { items: SurveyResponseItem[]; next_cursor: number | null; names: typeof names; files?: SurveyFileNames } =
                    (await api.get(`${M}/${id}/responses`, { params: { cursor, limit: 200 } })).data;
                items.push(...d.items);
                Object.assign(names.members, d.names.members);
                Object.assign(names.users, d.names.users);
                Object.assign(files, d.files ?? {});
                cursor = d.next_cursor;
            }
            return { items, names, files };
        },
    });
}

export function useDeleteResponse(id: number) {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: async (rid: string) => { await api.delete(`${M}/${id}/responses/${rid}`); },
        onSuccess: () => {
            qc.invalidateQueries({ queryKey: surveyKeys.responses(id) });
            qc.invalidateQueries({ queryKey: surveyKeys.results(id) });
            qc.invalidateQueries({ queryKey: surveyKeys.rewards(id) });
        },
        onError: (e) => toast.error(apiErrorMessage(e)),
    });
}

const safeName = (s: string) => s.replace(/[\\/:*?"<>|]/g, "_");

export async function downloadSurveyExcel(id: number, title: string) {
    await saveBlob(`${M}/${id}/export.xlsx`, `${safeName(title || "설문")}_응답.xlsx`);
}

/** 응답에 붙은 파일 — 로그인 토큰이 있어야 해서 그냥 링크로는 못 열고 blob 으로 받는다 */
export async function downloadSurveyFile(id: number, fileId: string, name: string) {
    await saveBlob(`${M}/${id}/files/${fileId}`, safeName(name));
}

async function saveBlob(path: string, name: string) {
    const res = await api.get(path, { responseType: "blob" });
    const url = URL.createObjectURL(res.data as Blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
}

export function useRewardPreview(id: number | undefined, enabled = true) {
    return useQuery({
        queryKey: surveyKeys.rewards(id ?? 0),
        enabled: !!id && enabled,
        queryFn: async () => (await api.get<RewardPreview>(`${M}/${id}/rewards/preview`)).data,
    });
}

function useRewardMutation<T>(id: number, fn: (v: T) => Promise<unknown>) {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: fn,
        onSuccess: () => {
            qc.invalidateQueries({ queryKey: surveyKeys.rewards(id) });
            qc.invalidateQueries({ queryKey: ledgerKeys.all });
            qc.invalidateQueries({ queryKey: ["members"] });
        },
        onError: (e) => toast.error(apiErrorMessage(e)),
    });
}

export function useGiveRewards(id: number) {
    return useRewardMutation(id, async (items: { question_id: string; member_ids: number[]; score: number; reason: string }[]) =>
        (await api.post(`${M}/${id}/rewards`, { items })).data);
}

export function useCancelReward(id: number) {
    return useRewardMutation(id, async (rewardId: number) => (await api.delete(`${M}/${id}/rewards/${rewardId}`)).data);
}

// ── 기수원·운영진(응답자) ─────────────────────────────────────────────────

/** staff: 운영진 계정으로 응답 (같은 /surveys/me API, 토큰만 다르다) */
const respondentApi = (staff?: boolean) => (staff ? api : memberApi);

export function useMySurveys(staff = false) {
    return useQuery({
        queryKey: [...surveyKeys.mine(), staff ? "staff" : "member"],
        queryFn: async () => (await respondentApi(staff).get<MySurveyList>("/surveys/me")).data,
    });
}

export function useMySurvey(id: number | undefined, staff = false) {
    return useQuery({
        queryKey: [...surveyKeys.mineOne(id ?? 0), staff ? "staff" : "member"],
        enabled: !!id,
        // 없는 설문(404)·대상 아님(403)은 다시 해도 같다
        retry: (n, e) => n < 2 && !(isAxiosError(e) && (e.response?.status ?? 500) < 500),
        queryFn: async () => (await respondentApi(staff).get<RespondentSurvey>(`/surveys/me/${id}`)).data,
    });
}

/** 제출·수정 (PUT). 422({missing, invalid}) 는 호출한 쪽이 error 로 받아 화면에 표시 — submitErrors() 참고 */
export function useSubmitResponse(id: number, staff = false) {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: async (body: SubmitBody) =>
            (await respondentApi(staff).put<{ ok: true; confirm_message: string }>(`/surveys/me/${id}/response`, body)).data,
        onSuccess: () => qc.invalidateQueries({ queryKey: surveyKeys.mine() }),
    });
}

/** 응답 중 설문이 바뀐 409 에서 {added, removed} 꺼내기 — 아니면 null */
export function schemaChanged(e: unknown): SchemaChanged | null {
    const r = isAxiosError(e) ? e.response : undefined;
    return r?.status === 409 && r.data?.schema_changed ? r.data.schema_changed : null;
}

/** 제출 오류에서 {missing, invalid} 꺼내기 — 422 가 아니면 null */
export function submitErrors(e: unknown): { missing: string[]; invalid: Record<string, string> } | null {
    const r = isAxiosError(e) ? e.response : undefined;
    return r?.status === 422 && r.data && "missing" in r.data ? r.data : null;
}

/** 첨부 올리기 (제출 전). 응답자 화면의 SurveyFileContext 로 파일 질문에 넘겨준다. */
export async function uploadSurveyFile(id: number, questionId: string, file: File, staff = false) {
    const fd = new FormData();
    fd.append("question_id", questionId);
    fd.append("file", file);
    return (await respondentApi(staff).post<{ id: string; name: string; size: number }>(`/surveys/me/${id}/files`, fd, {
        headers: { "Content-Type": "multipart/form-data" }, timeout: 0,
    })).data;
}

// ── 공개 링크 (계정 없음) ─────────────────────────────────────────────────

const GUEST_KEY = (token: string) => `survey_guest:${token}`;

/** 이 기기의 게스트 토큰 — 없으면 만든다 (base64url 43자). localStorage 를 못 쓰면 이번 탭 동안만 유지. */
const _mem = new Map<string, string>();
export function getGuestToken(publicToken: string): string {
    try {
        const old = localStorage.getItem(GUEST_KEY(publicToken));
        if (old && old.length >= 32) return old;
    } catch { /* 저장소 막힘 */ }
    let t = _mem.get(publicToken);
    if (!t) {
        const bin = String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)));
        t = btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
        _mem.set(publicToken, t);
    }
    try { localStorage.setItem(GUEST_KEY(publicToken), t); } catch { /* 저장소 막힘 */ }
    return t;
}

export function usePublicSurvey(token: string | undefined) {
    return useQuery({
        queryKey: surveyKeys.pub(token ?? ""),
        enabled: !!token,
        // 없는 링크(404)·막힘(403) 같은 4xx 는 다시 해도 같다 — 네트워크·5xx 만 다시
        retry: (n, e) => n < 2 && !(isAxiosError(e) && (e.response?.status ?? 500) < 500),
        queryFn: async () => (await publicApi.get<RespondentSurvey | PublicLoginRequired>(
            `/surveys/${token}`, { headers: { "X-Guest-Token": getGuestToken(token!) } })).data,
    });
}

/** 공개 링크 제출 — guest_token 은 본문, 이름은 실명 설문일 때만 */
export function useSubmitPublicResponse(token: string) {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: async (v: SubmitBody & { guest_name?: string }) =>
            (await publicApi.put<{ ok: true; confirm_message: string }>(`/surveys/${token}/response`, {
                ...v, guest_token: getGuestToken(token),
            }, { headers: { "X-Guest-Token": getGuestToken(token) } })).data,
        onSuccess: () => qc.invalidateQueries({ queryKey: surveyKeys.pub(token) }),
    });
}

export async function uploadPublicSurveyFile(token: string, questionId: string, file: File) {
    const fd = new FormData();
    fd.append("question_id", questionId);
    fd.append("guest_token", getGuestToken(token));
    fd.append("file", file);
    return (await publicApi.post<{ id: string; name: string; size: number }>(`/surveys/${token}/files`, fd, {
        headers: { "Content-Type": "multipart/form-data", "X-Guest-Token": getGuestToken(token) }, timeout: 0,
    })).data;
}
