import { TeamsChangedNotice } from "@/components/survey/TeamsChangedNotice";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { Link, Navigate, useNavigate, useParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { DndContext, DragOverlay, PointerSensor, TouchSensor, closestCenter, useSensor, useSensors, type DragEndEvent, type DragOverEvent } from "@dnd-kit/core";
import { SortableContext } from "@dnd-kit/sortable";
import { toast } from "sonner";
import { AlertCircle, Check, ChevronDown, ChevronLeft, ClipboardPaste, Download, Loader2, Plus, RotateCw, Users, X } from "lucide-react";
import api from "@/lib/api";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
    AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { surveyKeys, useCanManage, useCreateSurvey, useSaveSurvey, useSurvey } from "@/hooks/useSurveys";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { newId, type Blocked, type NeedsAck, type QuestionType, type Survey, type SurveyQuestion } from "@/types/survey";
import { newQuestion, registry } from "@/components/survey/questions/registry";
import { hasPeopleQuestion, settingsOf, useEditorState, type EditorDoc } from "@/components/survey/editor/useEditorState";
import { PageBlock, type EditorUI } from "@/components/survey/editor/PageBlock";
import { questionSummary } from "@/components/survey/editor/QuestionCard";
import { Outline, dropTarget, flatIds } from "@/components/survey/editor/Outline";
import { PreviewPhone } from "@/components/survey/editor/PreviewPhone";
import { TypeSheet } from "@/components/survey/editor/TypeMenu";
import { cyclePages, pageLabel, typing as typingIn } from "@/components/survey/editor/PageBlock";
import { pasteable, useClipboard } from "@/components/survey/editor/useClipboard";
import { MobileSelection, SelectionBar, type SelectionActions } from "@/components/survey/editor/SelectionBar";
import { ANON_LABEL, AUD_LABEL, SettingsSheet, sameTeamSessionCount } from "@/components/survey/editor/SettingsSheet";
import { PublishDialog, ShareDialog, StatusActions, fmtWhen } from "@/components/survey/editor/PublishDialog";
import { BlockedDialog, EditRulesList, NeedsAckDialog } from "@/components/survey/editor/EditWarnDialog";
import { ImportDialog } from "@/components/survey/editor/ImportDialog";

const docOf = (s: Survey): EditorDoc => ({
    title: s.title, description: s.description ?? "",
    schema: s.schema?.pages?.length ? s.schema : { pages: [{ id: newId("p"), title: "", description: "", next: { type: "next" }, questions: [] }] },
    settings: settingsOf(s),
});

const STATUS: Record<string, string> = { DRAFT: "작성 중", SCHEDULED: "예약됨", OPEN: "응답 받는 중", PAUSED: "잠시 멈춤", CLOSED: "마감" };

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
    const manage = useCanManage();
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
    // 열람 전용은 편집 못 함(서버도 403) — 시작한 설문은 결과로, 작성 중이면 목록으로
    if (!manage) return <Navigate replace to={data.status === "DRAFT" ? "/announcements?tab=survey" : `/surveys/${sid}/results`} />;
    return <EditorScreen key={`${sid}:${gen}`} survey={data} offline={isError} onReload={reload} />;
}

/** held = 응답이 있어 확인 창을 기다리는 중 (그동안 자동 저장 멈춤) */
type SaveState = "saved" | "saving" | "error" | "conflict" | "held";
type Warn = { kind: "needs"; items: NeedsAck[] } | { kind: "blocked"; items: Blocked[] } | null;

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
    const [warn, setWarn] = useState<Warn>(null);
    const heldRef = useRef(false);
    useEffect(() => { heldRef.current = !!warn; });
    const [tick, setTick] = useState(0);
    const { markSaved } = st;
    const showConflict = useCallback((v?: number) => {
        if (v) latestVer.current = Math.max(latestVer.current, v);
        setSaveState("conflict");
        setConflictOpen(true);
    }, []);
    const save = useSaveSurvey(sid, {
        onConflict: showConflict,
        // 응답이 들어온 뒤 고친 것 — 확인 창이 닫힐 때까지 자동 저장을 멈춘다 (글자마다 다시 묻지 않게)
        onNeedsAck: (items) => { setSaveState("held"); setWarn({ kind: "needs", items }); },
        onBlocked: (items) => { setSaveState("held"); setWarn({ kind: "blocked", items }); },
    });
    /** d 를 저장 — 이미 저장 중이면 그게 끝나길 기다렸다가. 성공하면 true */
    const doSave = useCallback(async (d: EditorDoc, acks: { kind: string; ref: string }[] = [], notify: string[] = []): Promise<boolean> => {
        while (inFlight.current) await inFlight.current;
        if (d === savedRef.current) return true;
        const run = (async () => {
            setSaveState("saving");
            try {
                const s = await save.mutateAsync({
                    base_version: version.current, title: d.title, description: d.description, schema: d.schema, settings: d.settings, acks,
                    ...(notify.length ? { notify_reselect: notify } : {}),
                });
                version.current = s.schema_version;
                failed.current = null;
                if (notify.length) {
                    if (s.notified) toast.success("고른 사람들에게 \"다시 골라주세요\" 알림을 보냈어요");
                    else toast("알림을 받을 수 있는 기기가 없어 알림은 못 보냈어요");
                }
                if (acks.length && docRef.current === d && s.schema) {
                    // 확인하고 지운 질문·선택지는 서버가 숨김으로 남긴다 — 그 사이 안 고쳤으면 바로 그 모습으로
                    const nd = { ...d, schema: s.schema };
                    docRef.current = nd;
                    savedRef.current = nd;
                    dispatch({ type: "set", doc: nd });
                    markSaved(nd);
                } else {
                    savedRef.current = d;
                    markSaved(d);
                }
                setSaveState("saved");
                return true;
            } catch {
                failed.current = d;
                setSaveState((x) => (x === "conflict" || x === "held" ? x : "error"));
                return false;
            }
        })();
        inFlight.current = run;
        try { return await run; } finally { inFlight.current = null; setTick((t) => t + 1); }
    }, [save, markSaved, dispatch]);
    /** 지금 문서까지 다 저장 (나가기·시작 전에) — 수정 확인 창이 떠 있으면 보내지 않는다 (서버가 또 거절) */
    const flush = useCallback(() => (heldRef.current ? Promise.resolve(false) : doSave(docRef.current)), [doSave]);
    const flushRef = useRef(flush);
    useEffect(() => { flushRef.current = flush; });
    useEffect(() => {
        if (!st.dirty || saveState === "conflict" || saveState === "held" || failed.current === doc) return;
        const t = setTimeout(() => void doSave(doc), 1000);
        return () => clearTimeout(t);
    }, [doc, st.dirty, saveState, tick, doSave]);
    useEffect(() => {
        if (!st.dirty && saveState !== "saving") return;
        const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
        window.addEventListener("beforeunload", warn);
        return () => window.removeEventListener("beforeunload", warn);
    }, [st.dirty, saveState]);
    // 화면을 떠날 때(탭 닫기·새로고침·브라우저 뒤로·iOS 밀어서 뒤로·앱 전환) 기다리던 저장을 바로 보낸다.
    // 저장 요청은 keepalive 라 페이지가 내려가도 끝까지 간다 (useSaveSurvey). 두 이벤트가 다 와도 inFlight 로 한 번만.
    // ponytail: 이미 저장이 나가 있는 동안 닫으면 그 뒤 수정은 응답을 기다리다 페이지와 같이 사라진다 (왕복 한 번 길이)
    useEffect(() => {
        const hide = () => { if (!discard.current) void flushRef.current(); };
        const vis = () => { if (document.visibilityState === "hidden") hide(); };
        // 연결이 돌아오면 실패한 저장을 알아서 다시 (빨간 표시를 못 보고 지나쳐도)
        const online = () => { if (failed.current) { failed.current = null; setTick((t) => t + 1); } };
        document.addEventListener("visibilitychange", vis);
        window.addEventListener("pagehide", hide);
        window.addEventListener("online", online);
        return () => {
            document.removeEventListener("visibilitychange", vis);
            window.removeEventListener("pagehide", hide);
            window.removeEventListener("online", online);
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
    const overwrite = async () => {
        // 나중 저장이 이긴다 — 최신 버전 위에 내 것을 저장.
        // 서버 것을 먼저 다시 받는다: 이어서 뜨는 확인 창의 "취소"가 낡은 서버 모습(예: 되살리기 전 hidden)으로 되돌리면 같은 창이 또 뜬다
        setConflictOpen(false);
        await qc.refetchQueries({ queryKey: surveyKeys.one(sid) }).catch(() => { /* 못 받아도 아는 버전으로 저장 */ });
        const fresh = qc.getQueryData<Survey>(surveyKeys.one(sid));
        version.current = Math.max(latestVer.current, fresh?.schema_version ?? 0, latest.schema_version, version.current);
        failed.current = null;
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
    const numberOf = useMemo(() => new Map(all.filter(({ q }) => !q.hidden).map(({ q }, i) => [q.id, i + 1])), [all]);
    /** 분기가 돌고 도는 페이지 — 작성 중 자동 저장은 막지 않고(서버도 시작할 때 막는다) 화면에 빨갛게 */
    const cycle = useMemo(() => cyclePages(schema), [schema]);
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
    /** 펼친 질문이 없을 때 "지금 위치" = 화면 가운데보다 위로 머리가 올라간 마지막 페이지.
     *  맨 아래까지 내렸으면 마지막 페이지 — 짧은 마지막 페이지는 머리가 가운데 위로 못 올라온다 */
    const pageInView = () => {
        const root = document.documentElement;
        if (window.scrollY + window.innerHeight >= root.scrollHeight - 8) return schema.pages[schema.pages.length - 1].id;
        let id = schema.pages[0].id;
        for (const p of schema.pages) {
            const el = document.getElementById(`page-${p.id}`);
            if (el && el.getBoundingClientRect().top < window.innerHeight / 2) id = p.id;
        }
        return id;
    };
    const addPage = () => {
        // 컴퓨터의 맨 아래 "+ 페이지 추가"는 맨 끝, 휴대폰 아래 고정 막대는 보고 있는 페이지 다음
        const afterPageId = active?.pageId ?? (mobile ? pageInView() : schema.pages[schema.pages.length - 1].id);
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
    // ── 여러 개 선택·복사·붙여넣기 ─────────────────────────────────
    const clip = useClipboard();
    const [sel, setSel] = useState<string[]>([]);
    const [selecting, setSelecting] = useState(false); // 휴대폰 선택 모드
    const visible = useMemo(() => all.filter((x) => !x.q.hidden), [all]);
    const ordered = (ids: string[]) => visible.map((x) => x.q.id).filter((id) => ids.includes(id));
    const targets = () => (sel.length ? ordered(sel) : activeId && visible.some((x) => x.q.id === activeId) ? [activeId] : []);
    const clearSel = () => { setSel([]); setSelecting(false); };
    const toggleSelect = (id: string) => setSel((xs) => (xs.includes(id) ? xs.filter((x) => x !== id)
        : [...(!xs.length && activeId && activeId !== id && !mobile ? [activeId] : xs), id]));
    const startSelect = (id: string) => { setSelecting(true); setActive(null); setSel([id]); };
    const qsOf = (ids: string[]) => ids.map((id) => all.find((x) => x.q.id === id)!.q);
    const copyQs = (ids: string[]) => {
        if (!ids.length) return;
        clip.copy(qsOf(ids), sid);
        toast.success(`질문 ${ids.length}개를 복사했어요`, { description: mobile ? "다른 설문을 열고 맨 아래 \"붙여넣기\"로 넣어요" : "다른 설문을 열면 Ctrl+V 나 맨 아래 \"붙여넣기\"로 넣어요" });
    };
    /** 붙여넣기 — at 이 없으면 고른 질문(없으면 펼친 질문) 바로 뒤, 그것도 없으면 맨 끝 */
    const paste = (qs: SurveyQuestion[] | null, atEnd = false) => {
        if (!qs?.length) return;
        const anchor = atEnd ? undefined : targets().at(-1);
        const loc = anchor ? all.find((x) => x.q.id === anchor) : undefined;
        const page = loc ? schema.pages.find((p) => p.id === loc.pageId)! : schema.pages[schema.pages.length - 1];
        const index = loc ? page.questions.findIndex((q) => q.id === anchor) + 1 : page.questions.length;
        dispatch({ type: "paste", questions: qs, at: { pageId: page.id, index } });
        clearSel();
        if (!mobile) setActive(qs[0].id);
        scrollTo(`q-${qs[0].id}`);
        const ids = qs.map((q) => q.id);
        toast(`질문 ${qs.length}개를 붙여넣었어요`, { action: { label: "되돌리기", onClick: () => dispatch({ type: "remove", ids }) } });
    };
    /** 한 칸 위/아래 — 페이지 맨 위·아래면 옆 페이지로 넘어간다 (숨긴 질문은 건너뜀) */
    const moveBy = (ids: string[], dir: -1 | 1) => {
        if (!ids.length) return;
        const set = new Set(ids);
        const pages = schema.pages;
        const loc = (id: string) => { for (let pi = 0; pi < pages.length; pi++) { const i = pages[pi].questions.findIndex((q) => q.id === id); if (i >= 0) return { pi, i }; } return null; };
        const at = loc(dir < 0 ? ids[0] : ids[ids.length - 1]);
        if (!at) return;
        const p = pages[at.pi];
        const rest = p.questions.filter((q) => !set.has(q.id));
        const before = p.questions.slice(0, at.i).filter((q) => !set.has(q.id)).length;
        let k = dir < 0 ? before - 1 : before;
        while (k >= 0 && k < rest.length && rest[k].hidden) k += dir;
        if (k >= 0 && k < rest.length) dispatch({ type: "move", ids, toPageId: p.id, index: dir < 0 ? k : k + 1 });
        else if (pages[at.pi + dir]) dispatch({ type: "move", ids, toPageId: pages[at.pi + dir].id, index: dir < 0 ? 9999 : 0 });
        scrollTo(`q-${ids[0]}`);
    };
    const pageList = schema.pages.map((p, i) => ({ id: p.id, label: pageLabel(p, i) }));
    const selActions: SelectionActions = {
        count: sel.length, pages: pageList,
        onCopy: () => { copyQs(ordered(sel)); clearSel(); },
        onCut: () => { const ids = ordered(sel); copyQs(ids); removeQuestions(ids); clearSel(); },
        onDuplicate: () => { dispatch({ type: "duplicate", ids: ordered(sel) }); clearSel(); },
        onMoveTo: (pid) => {
            const ids = ordered(sel);
            dispatch({ type: "move", ids, toPageId: pid, index: 9999 });
            clearSel();
            toast(`${pageList.find((x) => x.id === pid)?.label}(으)로 옮겼어요`);
            scrollTo(`q-${ids[0]}`);
        },
        onMove: (dir) => moveBy(ordered(sel), dir),
        onDelete: () => { removeQuestions(ordered(sel)); clearSel(); },
        onClear: clearSel,
        onSelectAll: () => setSel(visible.map((x) => x.q.id)),
    };

    // 단축키 — 편집 화면에서만 (창·시트·메뉴 안, 다른 곳 포커스는 제외). 글 칸 안에서는 Ctrl+C/V/D/Delete 를 브라우저에 맡긴다
    const rootRef = useRef<HTMLDivElement>(null);
    const keys = useRef<(e: KeyboardEvent) => void>(() => {});
    useEffect(() => {
        keys.current = (e: KeyboardEvent) => {
            const t = e.target as HTMLElement;
            if (warn || conflictOpen) return;
            if (t.closest?.("[role=dialog],[role=alertdialog],[role=menu],[data-radix-popper-content-wrapper]")) return;
            if (t !== document.body && !rootRef.current?.contains(t)) return;
            const mod = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
            // Alt+↑↓ 는 한 줄 칸(질문 제목)에서도 — 여러 줄 칸·목록(Alt+↓ = 펼치기)은 브라우저에 맡긴다
            if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
                if (t.closest?.("textarea, select, [contenteditable=true]")) return;
                const ids = targets();
                if (ids.length) { e.preventDefault(); moveBy(ids, e.key === "ArrowUp" ? -1 : 1); }
                return;
            }
            // 글 칸 안의 Ctrl+Z 는 글자만 되돌린다 (편집 기록을 되돌리면 방금 만든 질문이 지워진다)
            if (typingIn(t)) return;
            if (mod && k === "z") { e.preventDefault(); if (e.shiftKey) st.redo(); else st.undo(); return; }
            if (mod && k === "y") { e.preventDefault(); st.redo(); return; }
            if (e.key === "Escape" && sel.length) { clearSel(); return; }
            if (mod && (k === "c" || k === "x")) {
                if (window.getSelection()?.toString()) return; // 글자를 긁어 둔 거면 글자 복사
                const ids = targets();
                if (!ids.length) return;
                e.preventDefault();
                copyQs(ids);
                if (k === "x") { removeQuestions(ids); clearSel(); }
                return;
            }
            if (mod && k === "v") { const qs = clip.read(sid); if (qs) { e.preventDefault(); paste(qs); } return; }
            if (mod && k === "d") { const ids = targets(); if (ids.length) { e.preventDefault(); dispatch({ type: "duplicate", ids }); clearSel(); } return; }
            if (e.key === "Delete") { const ids = targets(); if (ids.length) { e.preventDefault(); removeQuestions(ids); clearSel(); } }
        };
    });
    useEffect(() => {
        const on = (e: KeyboardEvent) => keys.current(e);
        window.addEventListener("keydown", on);
        return () => window.removeEventListener("keydown", on);
    }, []);

    // ── 창들 ──────────────────────────────────────────────────
    const [settingsOpen, setSettingsOpen] = useState(false);
    const [publishOpen, setPublishOpen] = useState(false);
    const [shareOpen, setShareOpen] = useState(false);
    const [importOpen, setImportOpen] = useState(false);
    const duplicate = useCreateSurvey();
    /** 확인 창에서 고른 대로 만든 문서로 바꾸고 저장을 다시 연다 */
    const takeDoc = (d: EditorDoc) => { if (d !== doc) dispatch({ type: "set", doc: d }); failed.current = null; };
    // 사람 고르기가 생겨 "링크 있는 누구나"가 자동으로 바뀌면 알린다 (useEditorState 가 바꾼다)
    const prevAud = useRef(doc.settings.audience);
    useEffect(() => {
        if (prevAud.current === "ANYONE" && doc.settings.audience === "MEMBERS_STAFF" && hasPeopleQuestion(doc.schema)) {
            toast("대상을 '기수원+운영진'으로 바꿨어요", { description: "사람 고르기 질문이 있으면 기수원 이름이 밖에 보여서 로그인한 사람만 받아요" });
        }
        prevAud.current = doc.settings.audience;
    }, [doc.settings.audience, doc.schema]);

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
        selected: new Set(sel), selecting, toggleSelect, startSelect, cycle,
    };

    const s = doc.settings;
    const summary = [AUD_LABEL[s.audience] ?? s.audience, ANON_LABEL[s.anonymity] ?? s.anonymity,
        [s.closes_at && `${fmtWhen(s.closes_at)} 마감`, s.max_responses && `선착순 ${s.max_responses}명`].filter(Boolean).join(" · ") || "마감 없음"].join(" · ");
    const responses = latest.response_count ?? 0;
    const started = ["OPEN", "PAUSED", "CLOSED"].includes(latest.status);
    const choiceWithOther = active && ["single", "multi", "dropdown"].includes(active.q.type);
    /** 키보드 위 막대 버튼 — 눌러도 입력 칸 포커스를 뺏지 않게 (키보드·막대가 같이 내려가지 않게) */
    const keepFocus = { onPointerDown: (e: React.PointerEvent) => e.preventDefault(), onMouseDown: (e: React.MouseEvent) => e.preventDefault() };

    const saveBadge = saveState === "saving" || (st.dirty && saveState === "saved")
        ? <span className="flex items-center gap-1 text-xs text-[var(--color-text-secondary)]"><Loader2 className="h-3 w-3 animate-spin" />저장 중…</span>
        : saveState === "saved"
            ? <span className="flex items-center gap-1 text-xs text-emerald-700"><Check className="h-3 w-3" />{mobile ? "저장됨" : "자동 저장됨"}</span>
            : saveState === "held"
                ? <span className="flex items-center gap-1 text-xs font-semibold text-amber-700"><AlertCircle className="h-3.5 w-3.5" />확인이 필요해요</span>
            : saveState === "conflict"
                ? <button type="button" onClick={() => setConflictOpen(true)} className="flex items-center gap-1 rounded-md bg-red-50 px-2 py-1 text-xs font-semibold text-red-700">
                    <AlertCircle className="h-3.5 w-3.5" />다른 운영진이 먼저 저장 · 고르기
                </button>
                : <button type="button" onClick={() => { failed.current = null; void doSave(doc); }} aria-label="저장 안 됨 · 다시 시도"
                    className="flex items-center gap-1 rounded-md bg-red-50 px-2 py-1 text-xs font-semibold text-red-700">
                    {/* 휴대폰 머리줄은 탭·시작 버튼 사이라 좁다 — 짧게 */}
                    <RotateCw className="h-3.5 w-3.5" />{mobile ? "다시 저장" : "저장 안 됨 · 다시 시도"}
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
        <div ref={rootRef} className="min-h-screen bg-[var(--color-base)]">
            <header className="sticky top-0 z-20 border-b border-[var(--color-border-subtle)] bg-white/90 backdrop-blur-md">
                <div className="mx-auto flex min-h-[56px] max-w-[1280px] items-center gap-x-2 gap-y-1 px-2 py-1.5 md:min-h-[64px] md:flex-wrap md:gap-x-3 md:px-6">
                    <button type="button" onClick={() => void back()} aria-label="설문 목록으로"
                        className="flex h-11 w-11 items-center justify-center rounded-lg hover:bg-[var(--color-hover)]">
                        <ChevronLeft className="h-5 w-5" />
                    </button>
                    {mobile ? (
                        <div role="tablist" aria-label="보기" className="flex shrink-0 whitespace-nowrap rounded-lg bg-[var(--color-muted)] p-1">
                            {(["edit", "preview"] as const).map((t) => (
                                <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => { setTab(t); window.scrollTo({ top: 0 }); }}
                                    className={cn("h-11 rounded-md px-2.5 text-sm", tab === t ? "bg-white font-bold shadow-sm" : "text-[var(--color-text-secondary)]")}>
                                    {t === "edit" ? "편집" : "미리보기"}
                                </button>
                            ))}
                            {started
                                ? <Link to={`/surveys/${sid}/results`} role="tab" aria-selected={false} className="flex h-11 items-center rounded-md px-2.5 text-sm text-[var(--color-text-secondary)]">결과</Link>
                                : <span role="tab" aria-selected={false} aria-disabled title="응답을 받기 시작하면 볼 수 있어요" className="flex h-9 cursor-not-allowed items-center rounded-md px-2.5 text-sm text-[var(--color-text-muted)]">결과</span>}
                        </div>
                    ) : (
                        <>
                            <div role="tablist" aria-label="보기" className="flex rounded-lg bg-[var(--color-muted)] p-1">
                                <span role="tab" aria-selected className="flex h-9 items-center rounded-md bg-white px-3.5 text-sm font-bold shadow-sm">편집</span>
                                {started
                                    ? <Link to={`/surveys/${sid}/results`} role="tab" aria-selected={false} className="flex h-9 items-center rounded-md px-3.5 text-sm text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]">결과</Link>
                                    : <span role="tab" aria-selected={false} aria-disabled title="응답을 받기 시작하면 볼 수 있어요" className="flex h-9 cursor-not-allowed items-center rounded-md px-3.5 text-sm text-[var(--color-text-muted)]">결과</span>}
                            </div>
                            <span className="rounded-md bg-[var(--color-muted)] px-2 py-1 text-xs font-semibold text-[var(--color-text-secondary)]">{STATUS[latest.status] ?? latest.status}</span>
                        </>
                    )}
                    <div className="min-w-0 shrink overflow-hidden whitespace-nowrap">{saveBadge}</div>
                    {offline && <span className="text-xs text-amber-700" role="status">연결이 불안정해요</span>}
                    {!!editors.length && (
                        <span className="flex items-center gap-1 rounded-full bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-800" role="status">
                            <Users className="h-3.5 w-3.5" aria-hidden />{editors.join(", ")}님도 편집 중
                        </span>
                    )}
                    <div className="ml-auto shrink-0">
                        <StatusActions survey={latest} mobile={mobile} onPublish={() => setPublishOpen(true)} onShare={() => setShareOpen(true)}
                            onClosesAtChange={(v) => dispatch({ type: "settings", patch: { closes_at: v } })} />
                    </div>
                </div>
                {responses > 0 && (
                    <div role="status" className="border-t border-amber-200 bg-amber-50 text-amber-900">
                        <div className="mx-auto flex max-w-[1280px] flex-wrap items-center gap-x-2 gap-y-0.5 px-4 py-2.5 text-[13px] md:px-6 md:text-sm">
                            <b>응답 {responses}개가 들어와 있어요.</b>
                            <span>{mobile ? "받은 답에 영향 주는 수정만 물어볼게요." : "글자 고치기·선택지 추가·질문 추가는 바로 돼요. 이미 받은 답에 영향을 주는 수정만 물어볼게요."}</span>
                            <Popover>
                                <PopoverTrigger asChild>
                                    <button type="button" className="h-7 rounded-md px-1.5 font-semibold underline underline-offset-2 hover:bg-amber-100">자세히</button>
                                </PopoverTrigger>
                                <PopoverContent align="start" collisionPadding={12} className="w-[300px]">
                                    <p className="mb-3 text-sm font-bold">응답이 있을 때 고치면</p>
                                    <EditRulesList />
                                </PopoverContent>
                            </Popover>
                        </div>
                    </div>
                )}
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
                            <TeamsChangedNotice s={latest} />
                            <input aria-label="설문 제목" placeholder="제목을 입력하세요" value={doc.title} maxLength={200}
                                autoFocus={!doc.title && !mobile}
                                onChange={(e) => dispatch({ type: "meta", title: e.target.value })}
                                className="w-full rounded-lg border border-transparent bg-transparent px-1 py-1 text-[22px] font-bold outline-none placeholder:text-[var(--color-text-muted)] hover:border-[var(--color-border)] focus:border-[var(--color-border-highlight)] focus:bg-white md:text-[26px]" />
                            <textarea aria-label="설명" placeholder="설명 (안 써도 돼요)" value={doc.description} rows={doc.description ? Math.min(6, doc.description.split("\n").length) : 1}
                                onChange={(e) => dispatch({ type: "meta", description: e.target.value })}
                                className="w-full resize-none rounded-lg border border-transparent bg-transparent px-1 py-1 text-base text-[var(--color-text-secondary)] outline-none hover:border-[var(--color-border)] focus:border-[var(--color-border-highlight)] focus:bg-white md:text-[15px]" />
                            <button type="button" onClick={() => setSettingsOpen(true)}
                                className="min-h-[40px] self-start rounded-xl border border-[var(--color-border)] bg-white px-3.5 py-2 text-left text-[13px] text-[var(--color-text-secondary)] hover:border-[var(--color-border-highlight)]">
                                {summary} <b className="ml-1 text-[var(--color-accent-hover)]">바꾸기</b>
                            </button>
                            {cycle.size > 0 && (
                                <p role="alert" className="flex items-start gap-1.5 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-[13px] text-red-800">
                                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                                    <span>
                                        <b>페이지 이동이 돌고 돌아요</b> ({schema.pages.flatMap((p, i) => (cycle.has(p.id) ? [i + 1] : [])).join("·")}페이지) — 응답자가 같은 페이지를 끝없이 보게 돼요.
                                        빨간 표시된 페이지 끝·선택지 이동을 고쳐주세요. 고치기 전에는 응답 받기를 시작할 수 없어요.
                                    </span>
                                </p>
                            )}
                            {sameTeamSessionCount(schema) > 1 && (
                                <p role="alert" className="flex items-start gap-1.5 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-[13px] text-red-800">
                                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                                    <span><b>'같은 팀원' 질문들의 세션이 서로 달라요</b> — 한 설문에선 한 세션 팀만 쓸 수 있어요. 세션을 하나로 맞춰 주세요. 맞추기 전에는 응답 받기를 시작할 수 없어요.</span>
                                </p>
                            )}
                            {selecting && <p className="px-0.5 text-xs text-[var(--color-text-secondary)]">질문을 길게 누르면 선택 모드 · 눌러서 더 고르기</p>}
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
                                        질문은 바로 생기고 종류는 카드 오른쪽 위에서 바꿔요 · 질문 사이에 마우스를 올리면 그 자리에 추가 · Shift+클릭으로 여러 개 고르기
                                    </p>
                                </>
                            )}
                            {!selecting && (
                                <div className="flex flex-col items-center gap-2">
                                    {clip.count > 0 && (
                                        <div className="flex w-full items-center gap-1 rounded-2xl border-[1.5px] border-dashed border-[var(--color-accent)] bg-rose-50/60">
                                            <button type="button" onClick={() => paste(clip.read(sid), true)}
                                                className="flex h-12 flex-1 items-center justify-center gap-2 text-sm font-bold text-[var(--color-accent-hover)]">
                                                <ClipboardPaste className="h-4 w-4" aria-hidden />복사한 질문 {clip.count}개 — 여기에 붙여넣기
                                            </button>
                                            <button type="button" aria-label="복사한 질문 비우기" onClick={clip.clear}
                                                className="mr-1 flex h-10 w-10 items-center justify-center rounded-lg text-[var(--color-text-secondary)] hover:bg-white">
                                                <X className="h-4 w-4" />
                                            </button>
                                        </div>
                                    )}
                                    <button type="button" onClick={() => setImportOpen(true)}
                                        className="flex h-10 items-center gap-1.5 rounded-lg px-3 text-[13px] text-[var(--color-text-secondary)] hover:bg-[var(--color-hover)] hover:text-[var(--color-text-primary)]">
                                        <Download className="h-4 w-4" aria-hidden />다른 설문에서 질문 가져오기
                                    </button>
                                </div>
                            )}
                        </div>
                    )}
                </main>

                {!mobile && <aside aria-label="기수원에게 보이는 모습" className="sticky top-[88px] hidden w-[290px] shrink-0 xl:block">{preview(false)}</aside>}
            </div>

            {mobile && selecting && <MobileSelection {...selActions} />}
            {!mobile && sel.length > 0 && <SelectionBar {...selActions} top={responses > 0 ? 124 : 76} />}
            {mobile && tab === "edit" && !selecting && (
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
                            {/* +페이지는 접은 뒤 아래 막대에 — 여기 두면 종류 이름이 "하…"로 잘린다 (390px) */}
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

            <SettingsSheet open={settingsOpen} onOpenChange={setSettingsOpen} mobile={mobile} settings={s} schema={schema}
                onChange={(patch) => dispatch({ type: "settings", patch })} responseCount={responses} savedAnonymity={latest.anonymity}
                opensAt={latest.status === "SCHEDULED" ? latest.opens_at : null} surveyId={sid} status={latest.status} />
            {publishOpen && <PublishDialog open onOpenChange={setPublishOpen} survey={latest} settings={s} schema={schema} flush={flush}
                onOpenSettings={() => { setPublishOpen(false); setSettingsOpen(true); }} />}
            <ShareDialog open={shareOpen} onOpenChange={setShareOpen} token={latest.public_token} />
            <ImportDialog open={importOpen} onOpenChange={setImportOpen} currentId={sid} onImport={(qs) => paste(pasteable(qs))} />
            {warn?.kind === "needs" && (
                <NeedsAckDialog items={warn.items} doc={doc} server={latest} mobile={mobile}
                    onSave={(d, acks, notify) => {
                        takeDoc(d); setWarn(null);
                        void doSave(d, acks, notify);
                    }}
                    onCancel={(d, acks) => {
                        takeDoc(d);
                        setWarn(null);
                        if (acks.length) void doSave(d, acks);
                        else setSaveState("saved");
                        toast("바꾸기 전으로 되돌렸어요");
                    }} />
            )}
            {warn?.kind === "blocked" && (
                <BlockedDialog items={warn.items} doc={doc} server={latest} mobile={mobile}
                    onApply={(d, rest) => {
                        takeDoc(d);
                        if (rest.length) setWarn({ kind: "blocked", items: rest });
                        else { setWarn(null); setSaveState("saved"); }
                    }}
                    onDuplicate={(d) => {
                        takeDoc(d);
                        setWarn(null);
                        setSaveState("saved");
                        void duplicate.mutateAsync({ copy_from: sid }).then((c) => {
                            toast.success("설문을 복제했어요", { description: "복제한 설문에서 명단·세션을 바꿔요. 원래 설문은 그대로예요." });
                            nav(`/surveys/${c.id}/edit`);
                        }).catch(() => { /* 훅이 토스트 */ });
                    }} />
            )}
            <AlertDialog open={conflictOpen} onOpenChange={setConflictOpen}>
                <AlertDialogContent className="max-w-md">
                    <AlertDialogHeader>
                        <AlertDialogTitle>다른 운영진이 먼저 저장했어요</AlertDialogTitle>
                        <AlertDialogDescription>
                            {editors.length ? `${editors.join(", ")}님이` : "다른 운영진이"} 이 설문을 고쳐 저장했어요. 어느 쪽으로 할까요?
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
