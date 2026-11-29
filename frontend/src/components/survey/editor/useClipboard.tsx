import { useCallback, useSyncExternalStore } from "react";
import type { SurveyQuestion } from "@/types/survey";
import { cloneQuestion } from "./useEditorState";

const KEY = "survey_clipboard";
const EVT = "survey-clipboard";

function load(): SurveyQuestion[] | null {
    try {
        const v = JSON.parse(localStorage.getItem(KEY) ?? "null");
        return Array.isArray(v?.questions) && v.questions.length ? v.questions : null;
    } catch {
        return null;
    }
}

const raw = () => { try { return localStorage.getItem(KEY) ?? ""; } catch { return ""; } };
const subscribe = (cb: () => void) => {
    window.addEventListener("storage", cb); // 다른 탭에서 복사
    window.addEventListener(EVT, cb);
    return () => { window.removeEventListener("storage", cb); window.removeEventListener(EVT, cb); };
};

/** 붙여넣을 모양 — ID 전부 새로, 지운 선택지·숨김·페이지 이동은 뺀다 (다른 설문의 페이지를 가리킬 수 있어서) */
export function pasteable(qs: SurveyQuestion[]): SurveyQuestion[] {
    return qs.map((q) => {
        const c = cloneQuestion(q);
        delete c.hidden;
        if (c.config.options) c.config.options = c.config.options.filter((o) => !o.deleted).map((o) => ({ ...o, goto: null }));
        return c;
    });
}

/**
 * 질문 복사함 — 같은 브라우저 안이면 다른 설문에서도 붙여넣을 수 있다 (localStorage["survey_clipboard"]).
 * read() 는 매번 새 ID 로 만든 사본을 준다.
 */
export function useClipboard() {
    const snap = useSyncExternalStore(subscribe, raw);
    const copy = useCallback((questions: SurveyQuestion[]) => {
        try {
            localStorage.setItem(KEY, JSON.stringify({ questions, at: Date.now() }));
        } catch { /* 저장소 막힘 — 붙여넣기만 안 된다 */ }
        window.dispatchEvent(new Event(EVT));
    }, []);
    const read = useCallback((): SurveyQuestion[] | null => {
        const qs = load();
        return qs ? pasteable(qs) : null;
    }, []);
    const clear = useCallback(() => {
        try { localStorage.removeItem(KEY); } catch { /* 무시 */ }
        window.dispatchEvent(new Event(EVT));
    }, []);
    let count = 0;
    try { count = snap ? (JSON.parse(snap)?.questions?.length ?? 0) : 0; } catch { count = 0; }
    return { copy, read, clear, count };
}
