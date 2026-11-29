import { useCallback, useMemo, useReducer, useState } from "react";
import { newId } from "@/types/survey";
import type { QuestionType, Survey, SurveyPage, SurveyQuestion, SurveySchema, SurveySettings } from "@/types/survey";
import { registry } from "@/components/survey/questions/registry";

/** 편집기가 다루는 한 덩어리 — 저장(PUT) 본문과 같은 단위 */
export interface EditorDoc {
    title: string;
    description: string;
    schema: SurveySchema;
    settings: SurveySettings;
}

const SETTING_KEYS: (keyof SurveySettings)[] = [
    "audience", "audience_member_ids", "audience_user_ids", "anonymity", "opens_at", "closes_at", "max_responses",
    "remind_hours", "allow_edit", "one_per_person", "shuffle_questions", "show_progress", "confirm_message", "team_session_id",
];
/** GET 응답에서 저장(PUT) 본문의 settings 만 */
export const settingsOf = (s: Survey): SurveySettings =>
    Object.fromEntries(SETTING_KEYS.map((k) => [k, s[k]])) as unknown as SurveySettings;

export type EditorAction =
    | { type: "meta"; title?: string; description?: string }
    | { type: "settings"; patch: Partial<SurveySettings> }
    /** afterQid 뒤에, 없으면 pageId(없으면 마지막 페이지) 끝에 */
    | { type: "addQuestion"; q: SurveyQuestion; afterQid?: string; pageId?: string }
    | { type: "addPage"; page: SurveyPage; afterPageId?: string }
    | { type: "updatePage"; pageId: string; patch: Partial<Omit<SurveyPage, "id" | "questions">> }
    | { type: "movePage"; pageId: string; dir: -1 | 1 }
    | { type: "updateQuestion"; q: SurveyQuestion }
    /** 일부 칸만 — 이미지 올리기처럼 기다리는 사이 다른 칸이 바뀔 수 있을 때 */
    | { type: "patchQuestion"; qid: string; patch: Partial<SurveyQuestion> }
    | { type: "changeType"; qid: string; qtype: QuestionType }
    /** ids 를 toPageId 의 index 자리로 (index 는 ids 를 뺀 뒤 기준) */
    | { type: "move"; ids: string[]; toPageId: string; index: number }
    | { type: "remove"; ids: string[] }
    | { type: "duplicate"; ids: string[] }
    | { type: "paste"; questions: SurveyQuestion[]; at: { pageId: string; index: number } }
    /** 지운 질문을 원래 자리로 (삭제 토스트 "되돌리기") — 이미 있으면 건너뜀 */
    | { type: "restore"; items: { q: SurveyQuestion; pageId: string; index: number }[] }
    | { type: "duplicatePage"; pageId: string }
    /** merge = 안의 질문을 앞 페이지로(첫 페이지면 다음 페이지로), delete = 같이 지움 */
    | { type: "removePage"; pageId: string; mode: "merge" | "delete" }
    /** 문서 통째로 (수정 경고에서 고른 대로 되돌린 결과) */
    | { type: "set"; doc: EditorDoc };

const CHOICE: QuestionType[] = ["single", "multi", "dropdown", "rank"];
const BRANCH: QuestionType[] = ["single", "dropdown"];

/** 질문 하나를 새 ID 로 복제 (선택지·행·열 ID 도 새로) */
export function cloneQuestion(q: SurveyQuestion): SurveyQuestion {
    const c = structuredClone(q);
    c.id = newId("q");
    for (const k of ["options", "rows", "cols"] as const) {
        const list = c.config[k] as { id: string }[] | undefined;
        if (list) list.forEach((o) => { o.id = newId("o"); });
    }
    return c;
}

/** 종류 바꾸기 — 문구·필수·설명·이미지는 그대로, 고르기 계열끼리는 선택지도 그대로 */
export function retype(q: SurveyQuestion, type: QuestionType): SurveyQuestion {
    if (q.type === type) return q;
    const config = registry[type].defaultConfig();
    const opts = q.config.options?.filter((o) => !o.deleted);
    if (CHOICE.includes(type) && CHOICE.includes(q.type)) {
        if (opts?.length) config.options = opts.map((o) => ({ ...o, goto: BRANCH.includes(type) ? o.goto ?? null : null }));
        // "기타"·"선택지 섞기"도 이어 준다 (바꿀 종류에 그 칸이 있을 때만)
        for (const k of ["allow_other", "shuffle"] as const) if (k in config && q.config[k] !== undefined) config[k] = q.config[k];
    }
    // 사람 명단 설정은 사람 고르기 ↔ 순위(사람) 사이에서 이어 준다
    if (type === "rank" && q.type === "people") {
        const { source, session_id, pick_ids, exclude_ids, exclude_self } = q.config;
        config.people_source = { source: source ?? "COHORT", session_id, pick_ids, exclude_ids, exclude_self };
        config.reward = q.config.reward ?? null;
    }
    if (type === "people" && q.type === "rank" && q.config.people_source) {
        Object.assign(config, q.config.people_source);
        config.reward = q.config.reward ?? null;
    }
    return { ...q, type, config };
}

const mapPages = (s: SurveySchema, f: (p: SurveyPage, i: number) => SurveyPage): SurveySchema => ({ pages: s.pages.map(f) });

/** 페이지·선택지에서 없어진 페이지를 가리키는 이동을 지운다 */
function dropDeadGotos(s: SurveySchema): SurveySchema {
    const ids = new Set(s.pages.map((p) => p.id));
    const alive = (t?: string | null) => !t || t === "submit" || ids.has(t);
    return mapPages(s, (p) => ({
        ...p,
        next: p.next?.type === "page" && !ids.has(p.next.page_id) ? { type: "next" } : p.next,
        questions: p.questions.map((q) => (q.config.options?.some((o) => !alive(o.goto))
            ? { ...q, config: { ...q.config, options: q.config.options.map((o) => (alive(o.goto) ? o : { ...o, goto: null })) } }
            : q)),
    }));
}

/** 사람 명단 질문(사람 고르기·사람 순위) — 있으면 "링크 있는 누구나"는 못 쓴다 (백엔드 _people_cfgs 와 같은 기준) */
export const hasPeopleQuestion = (s: SurveySchema) =>
    s.pages.some((p) => p.questions.some((q) => q.type === "people" || (q.type === "rank" && !!q.config.people_source)));

/** 사람 고르기가 생기면 "링크 있는 누구나" → 기수원+운영진 (기수원 이름이 밖에 보이지 않게) */
function guardAudience(d: EditorDoc): EditorDoc {
    return d.settings.audience === "ANYONE" && hasPeopleQuestion(d.schema)
        ? { ...d, settings: { ...d.settings, audience: "MEMBERS_STAFF" } } : d;
}

export function reduce(doc: EditorDoc, a: EditorAction): EditorDoc {
    const next = reduceRaw(doc, a);
    return next === doc ? doc : guardAudience(next);
}

function reduceRaw(doc: EditorDoc, a: EditorAction): EditorDoc {
    const s = doc.schema;
    const withSchema = (schema: SurveySchema) => ({ ...doc, schema });
    switch (a.type) {
        case "set":
            return a.doc;
        case "meta":
            return { ...doc, title: a.title ?? doc.title, description: a.description ?? doc.description };
        case "settings":
            return { ...doc, settings: { ...doc.settings, ...a.patch } };
        case "addQuestion": {
            if (a.afterQid) {
                return withSchema(mapPages(s, (p) => {
                    const i = p.questions.findIndex((q) => q.id === a.afterQid);
                    return i < 0 ? p : { ...p, questions: [...p.questions.slice(0, i + 1), a.q, ...p.questions.slice(i + 1)] };
                }));
            }
            const pid = a.pageId ?? s.pages[s.pages.length - 1]?.id;
            return withSchema(mapPages(s, (p) => (p.id === pid ? { ...p, questions: [...p.questions, a.q] } : p)));
        }
        case "addPage": {
            const i = a.afterPageId ? s.pages.findIndex((p) => p.id === a.afterPageId) : s.pages.length - 1;
            return withSchema({ pages: [...s.pages.slice(0, i + 1), a.page, ...s.pages.slice(i + 1)] });
        }
        case "updatePage":
            return withSchema(mapPages(s, (p) => (p.id === a.pageId ? { ...p, ...a.patch } : p)));
        case "movePage": {
            const i = s.pages.findIndex((p) => p.id === a.pageId), j = i + a.dir;
            if (i < 0 || j < 0 || j >= s.pages.length) return doc;
            const pages = [...s.pages];
            [pages[i], pages[j]] = [pages[j], pages[i]];
            return withSchema({ pages });
        }
        case "updateQuestion":
            return withSchema(mapPages(s, (p) => ({ ...p, questions: p.questions.map((q) => (q.id === a.q.id ? a.q : q)) })));
        case "patchQuestion":
            return withSchema(mapPages(s, (p) => ({ ...p, questions: p.questions.map((q) => (q.id === a.qid ? { ...q, ...a.patch } : q)) })));
        case "changeType":
            return withSchema(mapPages(s, (p) => ({ ...p, questions: p.questions.map((q) => (q.id === a.qid ? retype(q, a.qtype) : q)) })));
        case "move": {
            const set = new Set(a.ids);
            const moving = s.pages.flatMap((p) => p.questions.filter((q) => set.has(q.id)));
            if (!moving.length) return doc;
            return withSchema(mapPages(s, (p) => {
                const rest = p.questions.filter((q) => !set.has(q.id));
                if (p.id !== a.toPageId) return rest.length === p.questions.length ? p : { ...p, questions: rest };
                const i = Math.max(0, Math.min(a.index, rest.length));
                return { ...p, questions: [...rest.slice(0, i), ...moving, ...rest.slice(i)] };
            }));
        }
        case "remove": {
            const set = new Set(a.ids);
            return withSchema(mapPages(s, (p) => ({ ...p, questions: p.questions.filter((q) => !set.has(q.id)) })));
        }
        case "duplicate": {
            const set = new Set(a.ids);
            return withSchema(mapPages(s, (p) => ({
                ...p, questions: p.questions.flatMap((q) => (set.has(q.id) ? [q, cloneQuestion(q)] : [q])),
            })));
        }
        case "paste":
            return withSchema(mapPages(s, (p) => {
                if (p.id !== a.at.pageId) return p;
                const i = Math.max(0, Math.min(a.at.index, p.questions.length));
                return { ...p, questions: [...p.questions.slice(0, i), ...a.questions, ...p.questions.slice(i)] };
            }));
        case "restore": {
            const have = new Set(s.pages.flatMap((p) => p.questions.map((q) => q.id)));
            let pages = s.pages;
            for (const it of [...a.items].sort((x, y) => x.index - y.index)) {
                if (have.has(it.q.id)) continue;
                const pid = pages.some((p) => p.id === it.pageId) ? it.pageId : pages[pages.length - 1].id;
                pages = pages.map((p) => (p.id !== pid ? p
                    : { ...p, questions: [...p.questions.slice(0, it.index), it.q, ...p.questions.slice(it.index)] }));
            }
            return pages === s.pages ? doc : withSchema({ pages });
        }
        case "duplicatePage": {
            const i = s.pages.findIndex((p) => p.id === a.pageId);
            if (i < 0) return doc;
            const src = s.pages[i];
            const copy: SurveyPage = { ...structuredClone(src), id: newId("p"), questions: src.questions.map(cloneQuestion) };
            return withSchema({ pages: [...s.pages.slice(0, i + 1), copy, ...s.pages.slice(i + 1)] });
        }
        case "removePage": {
            const i = s.pages.findIndex((p) => p.id === a.pageId);
            if (i < 0 || s.pages.length < 2) return doc;
            const gone = s.pages[i];
            let pages = s.pages.filter((p) => p.id !== a.pageId);
            if (a.mode === "merge" && gone.questions.length) {
                const into = i > 0 ? i - 1 : 0; // 첫 페이지면 다음 페이지(이제 0번) 맨 앞으로
                pages = pages.map((p, k) => (k !== into ? p
                    : { ...p, questions: i > 0 ? [...p.questions, ...gone.questions] : [...gone.questions, ...p.questions] }));
            }
            return withSchema(dropDeadGotos({ pages }));
        }
    }
}

// ── 되돌리기 기록 ─────────────────────────────────────────────────────────

/** rev = 바뀔 때마다 1씩 (토스트 "되돌리기"가 그 사이 다른 수정이 없었는지 본다) */
interface History { past: EditorDoc[]; present: EditorDoc; future: EditorDoc[]; lastKey: string | null; lastAt: number; rev: number }

type HistoryAction =
    | { kind: "do"; a: EditorAction; at: number }
    | { kind: "undo" } | { kind: "redo" }
    | { kind: "reset"; doc: EditorDoc };

/** 같은 칸을 이어서 칠 때는 기록 한 칸으로 묶는다 (글자마다 되돌리기 되지 않게) */
const coalesceKey = (a: EditorAction): string | null =>
    a.type === "meta" ? `meta:${a.title !== undefined ? "t" : "d"}`
        : a.type === "updateQuestion" ? `q:${a.q.id}`
            : a.type === "updatePage" ? `p:${a.pageId}`
                : a.type === "settings" ? `s:${Object.keys(a.patch).sort().join()}` : null;

const LIMIT = 100;

function historyReducer(h: History, x: HistoryAction): History {
    switch (x.kind) {
        case "do": {
            const next = reduce(h.present, x.a);
            if (next === h.present) return h;
            const key = coalesceKey(x.a);
            if (key && key === h.lastKey && x.at - h.lastAt < 1500) {
                return { ...h, present: next, future: [], lastAt: x.at, rev: h.rev + 1 };
            }
            return { past: [...h.past, h.present].slice(-LIMIT), present: next, future: [], lastKey: key, lastAt: x.at, rev: h.rev + 1 };
        }
        case "undo":
            if (!h.past.length) return h;
            return { past: h.past.slice(0, -1), present: h.past[h.past.length - 1], future: [h.present, ...h.future], lastKey: null, lastAt: 0, rev: h.rev + 1 };
        case "redo":
            if (!h.future.length) return h;
            return { past: [...h.past, h.present], present: h.future[0], future: h.future.slice(1), lastKey: null, lastAt: 0, rev: h.rev + 1 };
        case "reset":
            return { past: [], present: x.doc, future: [], lastKey: null, lastAt: 0, rev: h.rev + 1 };
    }
}

/**
 * 편집기 상태. `saved` 는 마지막으로 서버에 저장된 문서 — `dirty` 는 그것과 지금이 다를 때.
 * 저장은 화면(SurveyEditor)이 1초 디바운스로 한다.
 */
export function useEditorState(initial: EditorDoc) {
    const [h, send] = useReducer(historyReducer, { past: [], present: initial, future: [], lastKey: null, lastAt: 0, rev: 0 });
    const dispatch = useCallback((a: EditorAction) => send({ kind: "do", a, at: Date.now() }), []);
    const undo = useCallback(() => send({ kind: "undo" }), []);
    const redo = useCallback(() => send({ kind: "redo" }), []);
    const [saved, markSaved] = useState(initial);
    const reset = useCallback((doc: EditorDoc) => { send({ kind: "reset", doc }); markSaved(doc); }, []);
    return useMemo(() => ({
        doc: h.present,
        schema: h.present.schema,
        settings: h.present.settings,
        dispatch, undo, redo, reset,
        rev: h.rev,
        canUndo: h.past.length > 0,
        canRedo: h.future.length > 0,
        dirty: h.present !== saved,
        /** 저장이 끝났을 때 보낸 문서를 넘긴다 — 저장 중에 더 고쳤으면 계속 dirty */
        markSaved,
    }), [h, saved, dispatch, undo, redo, reset]);
}

export type EditorState = ReturnType<typeof useEditorState>;
