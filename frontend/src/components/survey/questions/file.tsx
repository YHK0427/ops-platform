import { useContext, useRef, useState } from "react";
import { Loader2, Paperclip, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
    ErrorText, NoResult, NumField, SelectField, SurveyFileContext, cfgSetter,
    type AnswerProps, type EditorProps, type ResultProps,
} from "./common";

type Accept = "ANY" | "IMAGE" | "PDF";
const ACCEPT_ATTR: Record<Accept, string | undefined> = { ANY: undefined, IMAGE: "image/png,image/jpeg,image/gif,image/webp", PDF: "application/pdf" };
const HARD_MAX_MB = 50;
/** 서버 _BLOCKED_EXT 와 같은 목록 — 다 올린 뒤에 거절되지 않게 화면에서 먼저 거른다 (바이트 검사는 서버 몫) */
const BLOCKED_EXT = /\.(exe|bat|cmd|msi|sh|ps1|apk|dll|js|vbs|scr|com|jar|hta|pif|cpl|wsf|lnk|reg|msp|jse)$/i;
function typeError(f: File, accept: Accept): string | undefined {
    if (BLOCKED_EXT.test(f.name)) return `${f.name}: 올릴 수 없는 파일 형식이에요.`;
    const ok = ACCEPT_ATTR[accept]?.split(",");
    if (ok && f.type && !ok.includes(f.type)) return `${f.name}: ${accept === "IMAGE" ? "이미지만" : "PDF만"} 올릴 수 있어요.`;
    return undefined;
}

export function Editor({ q, onChange }: EditorProps) {
    const set = cfgSetter(q, onChange);
    const [capped, setCapped] = useState(false);
    // 서버가 50MB 넘는 값은 시작할 때 거절한다 — 칠 때 바로 50으로 맞추고 알려 준다
    const setMb = (n: number | null) => {
        setCapped(n !== null && n > HARD_MAX_MB);
        set({ max_mb: n === null ? null : Math.min(Math.max(1, Math.round(n)), HARD_MAX_MB) });
    };
    return (
        <div className="space-y-1">
            <SelectField<Accept> label="파일 종류" value={q.config.accept ?? "ANY"}
                options={[["ANY", "모든 파일"], ["IMAGE", "이미지"], ["PDF", "PDF"]]} onChange={(accept) => set({ accept })} />
            <NumField label="최대 몇 개" value={q.config.max_files} min={1} onChange={(n) => set({ max_files: n })} />
            <NumField label={`파일당 최대 크기(MB, ${HARD_MAX_MB} 이하)`} value={q.config.max_mb} min={1} max={HARD_MAX_MB} onChange={setMb} />
            {capped && <p role="status" className="text-right text-xs text-amber-700">파일당 최대 {HARD_MAX_MB}MB까지 정할 수 있어서 {HARD_MAX_MB}으로 맞췄어요</p>}
        </div>
    );
}

export function Answer({ q, value, onChange, error }: AnswerProps) {
    const { upload } = useContext(SurveyFileContext);
    const input = useRef<HTMLInputElement>(null);
    const [names, setNames] = useState<Record<string, string>>({});
    const [busy, setBusy] = useState(false);
    const [localErr, setLocalErr] = useState<string>();
    const ids = (value && "file_ids" in value ? value.file_ids : []) as string[];
    const maxFiles = q.config.max_files ?? null;
    const maxMb = Math.min(q.config.max_mb ?? HARD_MAX_MB, HARD_MAX_MB);
    const set = (next: string[]) => onChange(next.length ? { file_ids: next } : undefined);

    async function pick(files: FileList | null) {
        if (!files?.length || !upload) return;
        setLocalErr(undefined);
        setBusy(true);
        let cur = ids;
        try {
            for (const f of Array.from(files)) {
                if (maxFiles !== null && cur.length >= maxFiles) { setLocalErr(`파일은 최대 ${maxFiles}개까지 올릴 수 있어요.`); break; }
                if (f.size > maxMb * 1024 * 1024) { setLocalErr(`${f.name}: 파일은 ${maxMb}MB 이하만 가능해요.`); continue; }
                const bad = typeError(f, q.config.accept ?? "ANY");
                if (bad) { setLocalErr(bad); continue; }
                try {
                    const r = await upload(q.id, f);
                    setNames((n) => ({ ...n, [r.id]: r.name }));
                    cur = [...cur, r.id];
                    set(cur);
                } catch (e) {
                    const d = (e as { response?: { data?: { detail?: unknown } } }).response?.data?.detail;
                    setLocalErr(typeof d === "string" ? d : `${f.name}: 올리지 못했어요. 다시 해주세요.`);
                }
            }
        } finally {
            setBusy(false);
            if (input.current) input.current.value = "";
        }
    }

    return (
        <div className="space-y-2">
            {ids.map((id, i) => (
                <div key={id} className="flex min-h-[44px] items-center justify-between gap-2 rounded-md border border-[var(--color-border)] px-3 text-sm">
                    <span className="min-w-0 break-all">{names[id] ?? `파일 ${i + 1}`}</span>
                    <button type="button" aria-label="파일 빼기" onClick={() => set(ids.filter((x) => x !== id))}
                        className="flex h-11 w-11 shrink-0 items-center justify-center"><X className="h-4 w-4" /></button>
                </div>
            ))}
            <input ref={input} type="file" className="hidden" multiple={maxFiles !== 1} accept={ACCEPT_ATTR[q.config.accept ?? "ANY"]}
                onChange={(e) => void pick(e.target.files)} />
            <Button type="button" variant="outline" className="h-11" disabled={busy || !upload || (maxFiles !== null && ids.length >= maxFiles)}
                onClick={() => input.current?.click()}>
                {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Paperclip className="mr-2 h-4 w-4" />}
                {busy ? "올리는 중..." : "파일 고르기"}
            </Button>
            <p className="text-xs text-[var(--color-text-muted)]">파일당 {maxMb}MB 이하{maxFiles ? ` · 최대 ${maxFiles}개` : ""}</p>
            <ErrorText error={localErr ?? error} />
        </div>
    );
}

export function Result({ data }: ResultProps) {
    if (!data || !data.count) return <NoResult />;
    return (
        <div className="space-y-1">
            <p className="text-sm">
                올라온 파일 <b className="text-base tabular-nums">{data.count}</b>개 · 올린 사람 <b className="text-base tabular-nums">{data.n}</b>명
            </p>
            <p className="text-xs text-[var(--color-text-muted)]">파일 목록은 &apos;질문별&apos; 탭에서 볼 수 있어요.</p>
        </div>
    );
}
