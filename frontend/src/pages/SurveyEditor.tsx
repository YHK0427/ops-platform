import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { DndContext, DragOverlay, PointerSensor, TouchSensor, closestCenter, useSensor, useSensors, type DragEndEvent, type DragOverEvent } from "@dnd-kit/core";
import { SortableContext } from "@dnd-kit/sortable";
import { toast } from "sonner";
import { AlertCircle, Check, ChevronDown, ChevronLeft, Loader2, Plus, RotateCw, Users } from "lucide-react";
import api from "@/lib/api";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
    AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { surveyKeys, useSaveSurvey, useSurvey } from "@/hooks/useSurveys";
import { newId, type QuestionType, type Survey, type SurveyQuestion } from "@/types/survey";
import { newQuestion, registry } from "@/components/survey/questions/registry";
import { settingsOf, useEditorState, type EditorDoc } from "@/components/survey/editor/useEditorState";
import { PageBlock, type EditorUI } from "@/components/survey/editor/PageBlock";
import { questionSummary } from "@/components/survey/editor/QuestionCard";
import { Outline, dropTarget, flatIds } from "@/components/survey/editor/Outline";
import { PreviewPhone } from "@/components/survey/editor/PreviewPhone";
import { TypeSheet } from "@/components/survey/editor/TypeMenu";

const docOf = (s: Survey): EditorDoc => ({
    title: s.title, description: s.description ?? "",
    schema: s.schema?.pages?.length ? s.schema : { pages: [{ id: newId("p"), title: "", description: "", next: { type: "next" }, questions: [] }] },
    settings: settingsOf(s),
});

const AUD: Record<string, string> = { MEMBERS_STAFF: "기수원+운영진", MEMBERS: "기수원만", ANYONE: "링크 있는 누구나", SELECTED: "고른 사람만" };
const ANON: Record<string, string> = { NAMED: "실명", ANON: "익명", ANON_STRICT: "완전 익명" };
const STATUS: Record<string, string> = { DRAFT: "작성 중", SCHEDULED: "예약됨", OPEN: "응답 받는 중", PAUSED: "잠시 멈춤", CLOSED: "마감" };
const DOW = "일월화수목금토";
const fmtClose = (iso: string) => {
    const d = new Date(iso);
    return `${d.getMonth() + 1}/${d.getDate()}(${DOW[d.getDay()]}) ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

const mq = "(max-width: 767px)";
function useIsMobile() {
    return useSyncExternalStore(
        (cb) => { const m = window.matchMedia(mq); m.addEventListener("change", cb); return () => m.removeEventListener("change", cb); },
        () => window.matchMedia(mq).matches);
}

/** 휴대폰 키보드가 올라오면 그만큼 아래 막대를 올린다 (iOS 는 fixed 가 키보드 뒤에 숨는다) */
function useKeyboardInset() {
    const [inset, setInset] = useState(0);
    useEffect(() => {
        const vv = window.visualViewport;
        if (!vv) return;
        const on = () => setInset(Math.max(0, window.innerHeight - vv.height - vv.offsetTop));
        vv.addEventListener("resize", on);
        vv.addEventListener("scroll", on);
        return () => { vv.removeEventListener("resize", on); vv.removeEventListener("scroll", on); };
    }, []);
    return inset;
}

export default function SurveyEditor() {
    const sid = Number(useParams().id);
    const { data, isLoading, isError, refetch } = useSurvey(sid);
    const [gen, setGen] = useState(0);
    const reload = useCallback(async () => { await refetch(); setGen((g) => g + 1); }, [refetch]);
    if (isLoading) {
        return <div className="flex min-h-screen items-center justify-center bg-[var(--color-base)]"><Loader2 className="h-6 w-6 animate-spin text-[var(--color-text-muted)]" /></div>;
    }
    // 뒤에서 다시 불러오다 실패해도(20초 하트비트·창 포커스) 편집기는 그대로 — 처음부터 못 불러왔을 때만 오류 화면
    if (!data || data.deleted_at) {
        return (
            <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-[var(--color-base)] p-6 text-center">
                <p className="font-bold">{data?.deleted_at ? "휴지통에 있는 설문이에요" : isError ? "설문을 불러오지 못했어요" : "설문이 없어요"}</p>
                <Button variant="outline" asChild><Link to="/announcements?tab=survey">설문 목록으로</Link></Button>
            </div>
        );
    }
    return <EditorScreen key={`${sid}:${gen}`} survey={data} offline={isError} onReload={reload} />;
}

type SaveState = "saved" | "saving" | "error" | "conflict";

function EditorScreen({ survey, offline, onReload }: { survey: Survey; offline: boolean; onReload: () => Promise<void> }) {
    const sid = survey.id;
    const nav = useNavigate();
    const qc = useQueryClient();
    const mobile = useIsMobile();
    const kbInset = useKeyboardInset();
    const st = useEditorState(useMemo(() => docOf(survey), [])); // eslint-disable-line react-hooks/exhaustive-deps -- 처음 한 번만
    const { doc, schema, dispatch } = st;

    // ── 자동 저장 (입력 멈추고 1초) ─────────────────────────────
    const version = useRef(survey.schema_version);
    const docRef = useRef(doc);
    const savedRef = useRef(doc); // 마지막으로 서버에 저장된 문서
    const inFlight = useRef<Promise<boolean> | null>(null);
    const failed = useRef<EditorDoc | null>(null);
    const discard = useRef(false); // "내 수정 버림"을 고른 뒤에는 나갈 때 저장하지 않는다
    const latestVer = useRef(0);
    useEffect(() => { docRef.current = doc; });
    const [saveState, setSaveState] = useState<SaveState>("saved");
    const [conflictOpen, setConflictOpen] = useState(false);
    const [tick, setTick] = useState(0);
    const { markSaved } = st;
    const showConflict = useCallback((v?: number) => {
        if (v) latestVer.current = Math.max(latestVer.current, v);
        setSaveState("conflict");
        setConflictOpen(true);
    }, []);
    const save = useSaveSurvey(sid, {
        onConflict: showConflict,
        // 응답이 들어온 뒤 고친 것 — 확인 창은 다음 작업(EditWarnDialog)에서. 지금은 저장을 멈추고 알린다.
        onNeedsAck: (needs) => { setSaveState("error"); toast.error(`응답이 들어와 있어 확인이 필요한 변경이에요: ${needs.map((n) => n.detail).join(", ")}`); },
        onBlocked: (b) => { setSaveState("error"); toast.error(`응답이 들어와 있어 바꿀 수 없어요: ${b.map((x) => x.detail).join(", ")}`); },
    });
    /** d 를 저장 — 이미 저장 중이면 그게 끝나길 기다렸다가. 성공하면 true */
    const doSave = useCallback(async (d: EditorDoc): Promise<boolean> => {
        while (inFlight.current) await inFlight.current;
        if (d === savedRef.current) return true;
        const run = (async () => {
            setSaveState("saving");
            try {
                const s = await save.mutateAsync({
                    base_version: version.current, title: d.title, description: d.description, schema: d.schema, settings: d.settings, acks: [],
                });
                version.current = s.schema_version;
                failed.current = null;
                savedRef.current = d;
                markSaved(d);
                setSaveState("saved");
                return true;
            } catch {
                failed.current = d;
                setSaveState((x) => (x === "conflict" ? x : "error"));
                return false;
            }
        })();
        inFlight.current = run;
        try { return await run; } finally { inFlight.current = null; setTick((t) => t + 1); }
    }, [save, markSaved]);
    /** 지금 문서까지 다 저장 (나가기·시작 전에) */
    const flush = useCallback(() => doSave(docRef.current), [doSave]);
    const flushRef = useRef(flush);
    useEffect(() => { flushRef.current = flush; });
    useEffect(() => {
        if (!st.dirty || saveState === "conflict" || failed.current === doc) return;
        const t = setTimeout(() => void doSave(doc), 1000);
        return () => clearTimeout(t);
    }, [doc, st.dirty, saveState, tick, doSave]);
    useEffect(() => {
        if (!st.dirty && saveState !== "saving") return;
        const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
        window.addEventListener("beforeunload", warn);
        return () => window.removeEventListener("beforeunload", warn);
    }, [st.dirty, saveState]);
    // 화면을 떠날 때(브라우저 뒤로·iOS 밀어서 뒤로·앱 전환) 기다리던 저장을 바로 보낸다
    useEffect(() => {
        const hide = () => { if (document.visibilityState === "hidden" && !discard.current) void flushRef.current(); };
        document.addEventListener("visibilitychange", hide);
        return () => {
            document.removeEventListener("visibilitychange", hide);
            if (!discard.current && docRef.current !== savedRef.current) void flushRef.current();
        };
    }, []);

    // ── 편집 중 표시 (20초마다) — 다른 운영진이 저장했는지도 같이 본다 ─────
    const latest = survey; // 부모가 같은 쿼리를 보고 있어 다시 불러오면 새 값으로 다시 그려진다
    useEffect(() => {
        const beat = () => {
            api.post(`/surveys/manage/${sid}/heartbeat`).catch(() => { /* 표시용 — 실패해도 편집은 된다 */ });
            void qc.invalidateQueries({ queryKey: surveyKeys.one(sid) });
        };
        beat();
        const t = setInterval(beat, 20_000);
        return () => clearInterval(t);
    }, [sid, qc]);
    useEffect(() => {
        if (inFlight.current || latest.schema_version <= version.current || saveState === "conflict") return;
        if (docRef.current === savedRef.current) {
            // 안 고치고 보고만 있었으면 조용히 새 내용으로
            const d = docOf(latest);
            version.current = latest.schema_version;
            savedRef.current = d;
            docRef.current = d;
            st.reset(d);
        } else showConflict(latest.schema_version);
    }, [latest, saveState, showConflict, st]);
    const overwrite = () => {
        // 나중 저장이 이긴다 — 최신 버전 위에 내 것을 저장
        version.current = Math.max(latestVer.current, latest.schema_version, version.current);
        failed.current = null;
        setConflictOpen(false);
        setSaveState("error");
        void doSave(docRef.current);
    };
    const reloadDiscard = () => { discard.current = true; setConflictOpen(false); void onReload(); };
    const editors = latest.editors ?? [];

    // ── 편집 상태 ─────────────────────────────────────────────
    const [activeId, setActive] = useState<string | null>(() => (mobile ? null : schema.pages[0]?.questions[0]?.id ?? null));
    const [focusId, setFocusId] = useState<string | null>(null);
    const [focusPageId, setFocusPageId] = useState<string | null>(null);
    const [branchForced, setBranchForced] = useState<Set<string>>(new Set());
    const [tab, setTab] = useState<"edit" | "preview">("edit");
    const [sheetOpen, setSheetOpen] = useState(false);

    const all = useMemo(() => schema.pages.flatMap((p) => p.questions.map((q) => ({ q, pageId: p.id }))), [schema]);
    const numberOf = useMemo(() => new Map(all.map(({ q }, i) => [q.id, i + 1])), [all]);
    const active = all.find((x) => x.q.id === activeId);
    const activePageIdx = Math.max(0, schema.pages.findIndex((p) => p.id === active?.pageId));

    const scrollTo = (id: string) => requestAnimationFrame(() =>
        document.getElementById(id)?.scrollIntoView({ block: mobile ? "start" : "center", behavior: "smooth" }));

    /** 새 질문 — 바로 앞 질문과 같은 종류(첫 질문이면 하나 고르기), 제목에 커서 */
    const addQuestion = useCallback((pageId: string, afterQid: string | null) => {
        const flat = schema.pages.flatMap((p) => p.questions.map((q) => ({ q, pageId: p.id })));
        const pi = schema.pages.findIndex((p) => p.id === pageId);
        // 앞 질문 = afterQid, 없으면 그 페이지보다 앞의 마지막 질문
        const prev = afterQid ? flat.find((x) => x.q.id === afterQid)?.q
            : schema.pages.slice(0, pi).flatMap((p) => p.questions).at(-1);
        let type: QuestionType = prev?.type ?? "single";
        if (type === "info" || type === "name") type = "single";
        const q = newQuestion(type);
        if (prev?.type === "people" && type === "people") {
            // 같은 명단을 이어 쓰는 경우가 많다 (발전왕·협력왕)
            q.config = { ...q.config, source: prev.config.source, session_id: prev.config.session_id ?? null };
        }
        if (afterQid) dispatch({ type: "addQuestion", q, afterQid });
        else dispatch({ type: "paste", questions: [q], at: { pageId, index: 0 } });
        setActive(q.id);
        setFocusId(q.id);
        return q.id;
    }, [schema, dispatch]);

    const addAtEnd = () => {
        const last = schema.pages[schema.pages.length - 1];
        const lastQ = last.questions.at(-1);
        return addQuestion(last.id, lastQ?.id ?? null);
    };
    const addAfterActive = () => (active ? addQuestion(active.pageId, active.q.id) : addAtEnd());
    /** 휴대폰 "다음 질문" — iOS 는 탭 안에서 바로 포커스해야 키보드가 안 내려간다 */
    const nextQuestionNow = () => {
        let id = "";
        flushSync(() => { id = addAfterActive(); });
        document.getElementById(`q-${id}`)?.querySelector<HTMLInputElement>("input:not([type=file])")?.focus();
    };
    const addPage = () => {
        const afterPageId = active?.pageId ?? schema.pages[schema.pages.length - 1].id;
        const page = { id: newId("p"), title: "", description: "", next: { type: "next" as const }, questions: [] };
        dispatch({ type: "addPage", page, afterPageId });
        setActive(null);
        setFocusPageId(page.id);
        scrollTo(`page-${page.id}`);
    };

    /** 지운 질문을 원래 자리로 되살리는 토스트 — 그 사이 다른 걸 고쳐도 그 질문만 돌아온다 */
    const removeQuestions = useCallback((ids: string[]) => {
        const items = schema.pages.flatMap((p) => p.questions.map((q, index) => ({ q, pageId: p.id, index }))).filter((x) => ids.includes(x.q.id));
        if (!items.length) return;
        dispatch({ type: "remove", ids });
        setActive((a) => (a && ids.includes(a) ? null : a));
        const msg = items.length === 1 ? `'${items[0].q.title || "제목 없는 질문"}' 질문을 지웠어요` : `질문 ${items.length}개를 지웠어요`;
        toast(msg, { action: { label: "되돌리기", onClick: () => dispatch({ type: "restore", items }) } });
    }, [schema, dispatch]);
    const removeQuestion = useCallback((q: SurveyQuestion) => removeQuestions([q.id]), [removeQuestions]);
    const revRef = useRef(st.rev);
    useEffect(() => { revRef.current = st.rev; });
    const removePage = useCallback((pageId: string, mode: "merge" | "delete") => {
        const expect = revRef.current + 1;
        dispatch({ type: "removePage", pageId, mode });
        toast(mode === "merge" ? "페이지를 지우고 질문은 옮겼어요" : "페이지를 지웠어요", {
            action: {
                label: "되돌리기",
                onClick: () => (revRef.current === expect ? st.undo() : toast("그 사이 다른 수정이 있어 되돌리지 못했어요")),
            },
        });
    }, [dispatch, st]);
    const setBranch = useCallback((q: SurveyQuestion, on: boolean) => {
        setBranchForced((s) => { const n = new Set(s); if (on) n.add(q.id); else n.delete(q.id); return n; });
        if (!on && q.config.options?.some((o) => o.goto)) {
            dispatch({ type: "updateQuestion", q: { ...q, config: { ...q.config, options: q.config.options.map((o) => ({ ...o, goto: null })) } } });
        }
    }, [dispatch]);

    // ── 카드 끌기 (가운데) — 자리 표시 선 + 떠 있는 카드 ─────────────
    const sensors = useSensors(
        useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
        useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 6 } }));
    const [dragId, setDragId] = useState<string | null>(null);
    const [dropHint, setDropHint] = useState<EditorUI["dropHint"]>(null);
    const flat = useMemo(() => flatIds(schema), [schema]);
    const onDragOver = (e: DragOverEvent) => {
        if (!e.over || e.over.id === e.active.id) return setDropHint(null);
        const a = flat.indexOf(String(e.active.id)), o = flat.indexOf(String(e.over.id));
        const isHead = String(e.over.id).startsWith("page:");
        setDropHint({ id: String(e.over.id), where: isHead || a < o ? "after" : "before" });
    };
    const onDragEnd = (e: DragEndEvent) => {
        setDragId(null);
        setDropHint(null);
        if (!e.over) return;
        const t = dropTarget(schema, String(e.active.id), String(e.over.id));
        if (t) dispatch({ type: "move", ids: [String(e.active.id)], toPageId: t.toPageId, index: t.index });
    };
    const dragQ = all.find((x) => x.q.id === dragId)?.q;

    const ui: EditorUI = {
        mobile, schema, dispatch, activeId, setActive, focusId, clearFocus: () => setFocusId(null),
        focusPageId, clearPageFocus: () => setFocusPageId(null),
        addQuestion, removeQuestion, removePage, branchForced, setBranch, dropHint, draggingId: dragId, numberOf,
    };

    const s = doc.settings;
    const summary = [AUD[s.audience] ?? s.audience, ANON[s.anonymity] ?? s.anonymity,
        s.closes_at ? `${fmtClose(s.closes_at)} 마감` : "마감 없음"].join(" · ");
    const choiceWithOther = active && ["single", "multi", "dropdown"].includes(active.q.type);
    /** 키보드 위 막대 버튼 — 눌러도 입력 칸 포커스를 뺏지 않게 (키보드·막대가 같이 내려가지 않게) */
    const keepFocus = { onPointerDown: (e: React.PointerEvent) => e.preventDefault(), onMouseDown: (e: React.MouseEvent) => e.preventDefault() };

    const saveBadge = saveState === "saving" || (st.dirty && saveState === "saved")
        ? <span className="flex items-center gap-1 text-xs text-[var(--color-text-secondary)]"><Loader2 className="h-3 w-3 animate-spin" />저장 중…</span>
        : saveState === "saved"
            ? <span className="flex items-center gap-1 text-xs text-emerald-700"><Check className="h-3 w-3" />자동 저장됨</span>
            : saveState === "conflict"
                ? <button type="button" onClick={() => setConflictOpen(true)} className="flex items-center gap-1 rounded-md bg-red-50 px-2 py-1 text-xs font-semibold text-red-700">
                    <AlertCircle className="h-3.5 w-3.5" />다른 운영진이 먼저 저장 · 고르기
                </button>
                : <button type="button" onClick={() => { failed.current = null; void doSave(doc); }} className="flex items-center gap-1 rounded-md bg-red-50 px-2 py-1 text-xs font-semibold text-red-700">
                    <RotateCw className="h-3.5 w-3.5" />저장 안 됨 · 다시 시도
                </button>;

    const [leaveAsk, setLeaveAsk] = useState(false);
    const leave = () => { discard.current = true; nav("/announcements?tab=survey"); };
    const back = async () => {
        if (await flush()) nav("/announcements?tab=survey");
        else setLeaveAsk(true);
    };

    const preview = (frameless: boolean) => (
        <PreviewPhone schema={schema} title={doc.title} description={doc.description} pageIndex={activePageIdx}
            showProgress={s.show_progress} frameless={frameless} />
    );

    return (
        <div className="min-h-screen bg-[var(--color-base)]">
            <header className="sticky top-0 z-20 border-b border-[var(--color-border-subtle)] bg-white/90 backdrop-blur-md">
                <div className="mx-auto flex min-h-[56px] max-w-[1280px] flex-wrap items-center gap-x-3 gap-y-1 px-2 py-1.5 md:min-h-[64px] md:px-6">
                    <button type="button" onClick={() => void back()} aria-label="설문 목록으로"
                        className="flex h-11 w-11 items-center justify-center rounded-lg hover:bg-[var(--color-hover)]">
                        <ChevronLeft className="h-5 w-5" />
                    </button>
                    {mobile ? (
                        <div role="tablist" aria-label="보기" className="flex rounded-lg bg-[var(--color-muted)] p-1">
                            {(["edit", "preview"] as const).map((t) => (
                                <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => { setTab(t); window.scrollTo({ top: 0 }); }}
                                    className={cn("h-9 rounded-md px-4 text-sm", tab === t ? "bg-white font-bold shadow-sm" : "text-[var(--color-text-secondary)]")}>
                                    {t === "edit" ? "편집" : "미리보기"}
                                </button>
                            ))}
                        </div>
                    ) : (
                        <span className="rounded-md bg-[var(--color-muted)] px-2 py-1 text-xs font-semibold text-[var(--color-text-secondary)]">{STATUS[latest.status] ?? latest.status}</span>
                    )}
                    {saveBadge}
                    {offline && <span className="text-xs text-amber-700" role="status">연결이 불안정해요</span>}
                    {!!editors.length && (
                        <span className="flex items-center gap-1 rounded-full bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-800" role="status">
                            <Users className="h-3.5 w-3.5" aria-hidden />{editors.join(", ")}님도 편집 중
                        </span>
                    )}
                </div>
            </header>

            <div className="mx-auto flex max-w-[1280px] items-start justify-center gap-6 px-4 pb-32 pt-5 md:px-6 md:pb-16 md:pt-6">
                {!mobile && (
                    <div className="sticky top-[88px] hidden max-h-[calc(100vh-108px)] w-[220px] shrink-0 overflow-y-auto lg:block">
                        <Outline schema={schema} activeId={activeId}
                            onPick={(id) => { setActive(id); scrollTo(`q-${id}`); }}
                            onPickPage={(pid) => scrollTo(`page-${pid}`)}
                            onMove={(id, toPageId, index) => dispatch({ type: "move", ids: [id], toPageId, index })}
                            onAddQuestion={addAfterActive} onAddPage={addPage} />
                    </div>
                )}

                <main className="min-w-0 max-w-[640px] flex-1" onClick={(e) => { if (mobile && e.target === e.currentTarget) setActive(null); }}>
                    {mobile && tab === "preview" ? preview(true) : (
                        <div className="flex flex-col gap-3">
                            <input aria-label="설문 제목" placeholder="제목을 입력하세요" value={doc.title} maxLength={200}
                                autoFocus={!doc.title && !mobile}
                                onChange={(e) => dispatch({ type: "meta", title: e.target.value })}
                                className="w-full rounded-lg border border-transparent bg-transparent px-1 py-1 text-[22px] font-bold outline-none placeholder:text-[var(--color-text-muted)] hover:border-[var(--color-border)] focus:border-[var(--color-border-highlight)] focus:bg-white md:text-[26px]" />
                            <textarea aria-label="설명" placeholder="설명 (안 써도 돼요)" value={doc.description} rows={doc.description ? Math.min(6, doc.description.split("\n").length) : 1}
                                onChange={(e) => dispatch({ type: "meta", description: e.target.value })}
                                className="w-full resize-none rounded-lg border border-transparent bg-transparent px-1 py-1 text-base text-[var(--color-text-secondary)] outline-none hover:border-[var(--color-border)] focus:border-[var(--color-border-highlight)] focus:bg-white md:text-[15px]" />
                            <p className="self-start rounded-xl border border-[var(--color-border)] bg-white px-3.5 py-2 text-[13px] text-[var(--color-text-secondary)]">
                                {summary}
                            </p>
                            {s.anonymity === "NAMED" && (
                                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 rounded-xl border border-[var(--color-border)] bg-white px-4 py-3">
                                    <b className="text-[15px]">이름</b>
                                    <span className="text-xs text-[var(--color-text-secondary)]">실명 설문이라 자동으로 들어가는 칸 · 로그인하면 자동 입력</span>
                                </div>
                            )}
                            <DndContext sensors={sensors} collisionDetection={closestCenter}
                                onDragStart={(e) => setDragId(String(e.active.id))} onDragOver={onDragOver} onDragEnd={onDragEnd}
                                onDragCancel={() => { setDragId(null); setDropHint(null); }}>
                                {/* 카드는 제자리에 두고 자리 표시 선만 — 페이지 머리·구분선 사이로 끌어도 화면이 뒤섞이지 않게 */}
                                <SortableContext items={flat} strategy={() => null}>
                                    {schema.pages.map((p, i) => <PageBlock key={p.id} page={p} i={i} ui={ui} />)}
                                </SortableContext>
                                <DragOverlay dropAnimation={null}>
                                    {dragQ && (
                                        <div className="rounded-xl border-2 border-[var(--color-accent)] bg-white px-4 py-3 shadow-xl">
                                            <b className="text-[15px]">{dragQ.title || "제목 없는 질문"}</b>
                                            <span className="ml-2 text-xs text-[var(--color-text-secondary)]">{questionSummary(dragQ)}</span>
                                        </div>
                                    )}
                                </DragOverlay>
                            </DndContext>
                            {!mobile && (
                                <>
                                    <div className="mt-1 flex gap-2">
                                        <button type="button" onClick={addAtEnd}
                                            className="h-[50px] flex-[2] rounded-2xl border-[1.5px] border-dashed border-[var(--color-border-highlight)] bg-white text-[15px] font-bold hover:bg-[var(--color-hover)]">
                                            + 질문 추가
                                        </button>
                                        <button type="button" onClick={addPage}
                                            className="h-[50px] flex-1 rounded-2xl border-[1.5px] border-dashed border-violet-300 bg-violet-50/60 text-[15px] font-bold text-violet-700 hover:bg-violet-50">
                                            + 페이지 추가
                                        </button>
                                    </div>
                                    <p className="text-center text-xs text-[var(--color-text-secondary)]">
                                        질문은 바로 생기고 종류는 카드 오른쪽 위에서 바꿔요 · 질문 사이에 마우스를 올리면 그 자리에 추가
                                    </p>
                                </>
                            )}
                        </div>
                    )}
                </main>

                {!mobile && <aside aria-label="기수원에게 보이는 모습" className="sticky top-[88px] hidden w-[290px] shrink-0 xl:block">{preview(false)}</aside>}
            </div>

            {mobile && tab === "edit" && (
                <div className="fixed inset-x-0 z-30 border-t border-[var(--color-border)] bg-white/95 px-3 pt-2 backdrop-blur-md"
                    style={{ bottom: kbInset, paddingBottom: kbInset ? 8 : "max(8px, env(safe-area-inset-bottom))" }}>
                    {active ? (
                        <div role="toolbar" aria-label="질문 도구" className="flex items-center gap-1">
                            <button type="button" aria-haspopup="listbox" onClick={() => setSheetOpen(true)} aria-label={`질문 종류: ${registry[active.q.type].label} — 바꾸기`}
                                className="flex h-11 min-w-0 flex-1 items-center justify-between gap-1 rounded-lg border border-[var(--color-border)] px-2 text-sm font-semibold">
                                <span className="truncate">{registry[active.q.type].label}</span><ChevronDown className="h-4 w-4 shrink-0" aria-hidden />
                            </button>
                            {active.q.type !== "info" && (
                                <button type="button" aria-pressed={!!active.q.required} {...keepFocus}
                                    onClick={() => dispatch({ type: "updateQuestion", q: { ...active.q, required: !active.q.required } })}
                                    className={cn("h-11 shrink-0 rounded-lg border px-2.5 text-sm font-semibold",
                                        active.q.required ? "border-[var(--color-accent)] bg-[var(--color-accent-dim)] text-[var(--color-accent-hover)]" : "border-[var(--color-border)]")}>
                                    필수
                                </button>
                            )}
                            {choiceWithOther && (
                                <button type="button" aria-pressed={!!active.q.config.allow_other} {...keepFocus}
                                    onClick={() => dispatch({ type: "updateQuestion", q: { ...active.q, config: { ...active.q.config, allow_other: !active.q.config.allow_other } } })}
                                    className={cn("h-11 shrink-0 rounded-lg border px-2.5 text-sm",
                                        active.q.config.allow_other ? "border-[var(--color-accent)] text-[var(--color-accent-hover)]" : "border-[var(--color-border)]")}>
                                    + 기타
                                </button>
                            )}
                            <button type="button" aria-label="질문 접기" onClick={() => setActive(null)}
                                className="flex h-11 w-10 shrink-0 items-center justify-center rounded-lg border border-[var(--color-border)]">
                                <Check className="h-5 w-5" />
                            </button>
                            <button type="button" onClick={addPage} aria-label="페이지 추가"
                                className="h-11 shrink-0 rounded-lg border border-violet-300 bg-violet-50 px-2 text-xs font-bold text-violet-700">
                                +페이지
                            </button>
                            <button type="button" onClick={nextQuestionNow} {...keepFocus}
                                className="h-11 shrink-0 rounded-lg bg-[var(--color-text-primary)] px-3 text-sm font-bold text-white">
                                다음 질문
                            </button>
                            <TypeSheet open={sheetOpen} onOpenChange={setSheetOpen} value={active.q.type}
                                onPick={(t) => { setSheetOpen(false); dispatch({ type: "changeType", qid: active.q.id, qtype: t }); }} />
                        </div>
                    ) : (
                        <div className="flex gap-2">
                            <button type="button" onClick={addAtEnd}
                                className="flex h-12 flex-[2] items-center justify-center gap-1 rounded-xl bg-[var(--color-text-primary)] text-[15px] font-bold text-white">
                                <Plus className="h-4 w-4" />질문
                            </button>
                            <button type="button" onClick={addPage}
                                className="flex h-12 flex-1 items-center justify-center gap-1 rounded-xl border border-violet-300 bg-violet-50 text-[15px] font-bold text-violet-700">
                                <Plus className="h-4 w-4" />페이지
                            </button>
                        </div>
                    )}
                </div>
            )}

            <AlertDialog open={conflictOpen} onOpenChange={setConflictOpen}>
                <AlertDialogContent className="max-w-md">
                    <AlertDialogHeader>
                        <AlertDialogTitle>다른 운영진이 먼저 저장했어요</AlertDialogTitle>
                        <AlertDialogDescription>
                            {editors.length ? `${editors.join(", ")}님이 ` : ""}이 설문을 고쳐 저장했어요. 어느 쪽으로 할까요?
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter className="flex-col gap-2 sm:flex-col sm:space-x-0">
                        <AlertDialogAction className="h-11" onClick={overwrite}>내 것으로 덮어쓰기</AlertDialogAction>
                        <AlertDialogAction className="h-11 border border-[var(--color-border)] bg-white text-[var(--color-text-primary)] hover:bg-[var(--color-hover)]" onClick={reloadDiscard}>
                            다시 불러오기 (내 수정 버림)
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
            <AlertDialog open={leaveAsk} onOpenChange={setLeaveAsk}>
                <AlertDialogContent className="max-w-sm">
                    <AlertDialogHeader>
                        <AlertDialogTitle>저장 안 됐어요 — 그래도 나갈까요?</AlertDialogTitle>
                        <AlertDialogDescription>나가면 방금 고친 내용이 사라질 수 있어요.</AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel className="h-11">계속 고치기</AlertDialogCancel>
                        <AlertDialogAction className="h-11 bg-red-600 hover:bg-red-700" onClick={leave}>그래도 나가기</AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </div>
    );
}
