/* eslint-disable react-refresh/only-export-components -- fmtDate 헬퍼를 같이 둔다 (HMR 경고일 뿐) */
import { useState } from "react";
import { Input } from "@/components/ui/input";
import {
    Bars, ErrorText, NoResult, NoSettings, ToggleRow, TopLine, cfgSetter, inputCls, type AnswerProps, type EditorProps, type ResultProps,
} from "./common";

// 시간 질문도 이 Editor 를 쓴다 (time.tsx) — 연도 옵션은 날짜에만
export function Editor({ q, onChange }: EditorProps) {
    if (q.type !== "date") return <NoSettings />;
    const set = cfgSetter(q, onChange);
    return (
        <div className="space-y-1">
            <ToggleRow label="연도도 받기 (끄면 월·일만 — 생일 같은 질문)" checked={q.config.with_year !== false} onChange={(v) => set({ with_year: v })} />
        </div>
    );
}

const leap = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
/**
 * 월·일만 받을 때 저장할 날짜 — 서버는 YYYY-MM-DD 만 받으므로 올해 연도를 붙인다.
 * ponytail: 2/29 는 올해가 윤년이 아니면 바로 앞 윤년으로 (결과에 그 연도가 보인다). 연도 없는 값을 따로 두려면 서버 날짜 검사부터.
 */
function monthDay(m: number, d: number) {
    let y = new Date().getFullYear();
    if (m === 2 && d === 29) while (!leap(y)) y--;
    return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}
const selCls = "h-11 rounded-md border border-input bg-background px-2 text-base sm:text-sm";

export function Answer({ q, value, onChange, error }: AnswerProps) {
    const v = value && "date" in value ? value.date : "";
    if (q.config.with_year === false) return <MonthDay q={q} v={v} onChange={onChange} error={error} />;
    return (
        <div>
            <Input type="date" className={`${inputCls} max-w-[220px]`} aria-label={q.title} value={v}
                onChange={(e) => onChange(e.target.value ? { date: e.target.value } : undefined)} />
            <ErrorText error={error} />
        </div>
    );
}

/** 월·일 두 칸 — 하나만 고른 동안은 답이 없는 상태 (필수면 걸린다) */
function MonthDay({ q, v, onChange, error }: Omit<AnswerProps, "value"> & { v: string }) {
    const saved = /^\d{4}-(\d{2})-(\d{2})$/.exec(v);
    const [part, setPart] = useState<{ m: number; d: number }>(() => ({ m: saved ? Number(saved[1]) : 0, d: saved ? Number(saved[2]) : 0 }));
    const m = saved ? Number(saved[1]) : part.m, d = saved ? Number(saved[2]) : part.d;
    const days = m ? new Date(2000, m, 0).getDate() : 31; // 2000 = 윤년 → 2월 29일까지
    const pick = (nm: number, nd: number) => {
        if (nd > (nm ? new Date(2000, nm, 0).getDate() : 31)) nd = 0;
        setPart({ m: nm, d: nd });
        onChange(nm && nd ? { date: monthDay(nm, nd) } : undefined);
    };
    return (
        <div>
            <div className="flex gap-2">
                <select aria-label={`${q.title} 월`} className={selCls} value={m} onChange={(e) => pick(Number(e.target.value), d)}>
                    <option value={0}>월</option>
                    {Array.from({ length: 12 }, (_, i) => <option key={i} value={i + 1}>{i + 1}월</option>)}
                </select>
                <select aria-label={`${q.title} 일`} className={selCls} value={d} onChange={(e) => pick(m, Number(e.target.value))}>
                    <option value={0}>일</option>
                    {Array.from({ length: days }, (_, i) => <option key={i} value={i + 1}>{i + 1}일</option>)}
                </select>
            </div>
            <ErrorText error={error} />
        </div>
    );
}

const WEEK = "일월화수목금토";

/** "2026-12-19" → "12/19 (토)" — 올해가 아니면 앞에 연도 */
export function fmtDate(k: string) {
    const noYear = /^(\d{2})-(\d{2})$/.exec(k);
    if (noYear) return `${Number(noYear[1])}/${Number(noYear[2])}`; // 연도 안 받는 날짜 ("12-19")
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(k);
    if (!m) return k;
    const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    const md = `${mo}/${d} (${WEEK[new Date(y, mo - 1, d).getDay()]})`;
    return y === new Date().getFullYear() ? md : `${y}/${md}`;
}

/** 날짜·시간 공통 결과 — 날짜·시각 순으로, 가장 많은 값 강조 */
export function Result({ q, data }: ResultProps) {
    // 키가 YYYY-MM-DD · HH:MM 이라 글자 순서 = 시간 순서
    const rows = Object.entries(data?.counts ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, count]) => ({ key: k, name: q.type === "date" ? fmtDate(k) : k, count }));
    if (!rows.length) return <NoResult />;
    return (
        <div className="space-y-3">
            <TopLine rows={rows} total={data?.n} />
            <Bars total={data?.n} rows={rows.map((r) => ({ key: r.key, label: r.name, count: r.count }))} />
        </div>
    );
}
