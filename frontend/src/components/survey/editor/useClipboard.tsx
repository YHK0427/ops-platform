import { useCallback, useSyncExternalStore } from "react";
import type { PeopleConfig, SurveyQuestion } from "@/types/survey";
import { useAuth } from "@/context/AuthContext";
import { cloneQuestion } from "./useEditorState";

/** 로그인 운영진마다 따로 (명세 5.6) — 로그아웃하면 AuthContext 가 survey_clipboard* 를 지운다 */
const CLIP_PREFIX = "survey_clipboard";
const EVT = "survey-clipboard";

function load(key: string): { questions: SurveyQuestion[]; from?: number } | null {
    try {
        const v = JSON.parse(localStorage.getItem(key) ?? "null");
        return Array.isArray(v?.questions) && v.questions.length ? v : null;
    } catch {
        return null;
    }
}

const raw = (key: string) => { try { return localStorage.getItem(key) ?? ""; } catch { return ""; } };
const subscribe = (cb: () => void) => {
    window.addEventListener("storage", cb); // 다른 탭에서 복사
    window.addEventListener(EVT, cb);
    return () => { window.removeEventListener("storage", cb); window.removeEventListener(EVT, cb); };
};

/**
 * 붙여넣을 모양 — ID 전부 새로, 지운 선택지·숨김·페이지 이동·이름 칸은 뺀다 (다른 설문의 페이지를 가리킬 수 있어서).
 * foreign(다른 설문에서 온 것)이면 사람 명단의 고른 사람·뺀 사람·같은 팀 회차도 비운다 — 그 설문에만 맞는 값이라서.
 */
export function pasteable(qs: SurveyQuestion[], foreign = true): SurveyQuestion[] {
    return qs.filter((q) => q.type !== "name").map((q) => {
        const c = cloneQuestion(q);
        delete c.hidden;
        if (c.config.options) c.config.options = c.config.options.filter((o) => !o.deleted).map((o) => ({ ...o, goto: null }));
        if (foreign) {
            const strip = (p: PeopleConfig) => ({ ...p, pick_ids: [], exclude_ids: [], session_id: p.source === "SAME_TEAM" ? null : p.session_id, board_id: null });
            if (c.type === "people") c.config = { ...c.config, ...strip(c.config as PeopleConfig) };
            if (c.config.people_source) c.config.people_source = strip(c.config.people_source);
        }
        return c;
    });
}

/**
 * 질문 복사함 — 같은 브라우저·같은 운영진이면 다른 설문에서도 붙여넣을 수 있다 (localStorage["survey_clipboard:u{아이디}:{기수}"]).
 * read() 는 매번 새 ID 로 만든 사본을 준다.
 * ponytail: 브라우저 저장소라 다른 기기에서는 비어 있다 — 기기 사이로 옮기려면 서버 보관이 필요
 */
export function useClipboard() {
    const { user } = useAuth();
    const KEY = `${CLIP_PREFIX}:u${user?.username}:${user?.cohort_id}`;
    const snap = useSyncExternalStore(subscribe, () => raw(KEY));
    const copy = useCallback((questions: SurveyQuestion[], from?: number) => {
        try {
            localStorage.setItem(KEY, JSON.stringify({ questions, from, at: Date.now() }));
        } catch { /* 저장소 막힘 — 붙여넣기만 안 된다 */ }
        window.dispatchEvent(new Event(EVT));
    }, [KEY]);
    /** intoId = 붙여넣을 설문 — 다른 설문에서 복사한 거면 그 설문 전용 값을 비운다 */
    const read = useCallback((intoId?: number): SurveyQuestion[] | null => {
        const v = load(KEY);
        const qs = v ? pasteable(v.questions, v.from !== intoId) : [];
        return qs.length ? qs : null;
    }, [KEY]);
    const clear = useCallback(() => {
        try { localStorage.removeItem(KEY); } catch { /* 무시 */ }
        window.dispatchEvent(new Event(EVT));
    }, [KEY]);
    let count = 0;
    try { count = snap ? (JSON.parse(snap)?.questions?.length ?? 0) : 0; } catch { count = 0; }
    return { copy, read, clear, count };
}
