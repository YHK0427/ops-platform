/* eslint-disable react-refresh/only-export-components -- fmtDate 헬퍼를 같이 둔다 (HMR 경고일 뿐) */
import { Input } from "@/components/ui/input";
import { Bars, ErrorText, NoResult, NoSettings, TopLine, inputCls, type AnswerProps, type ResultProps } from "./common";

export function Editor() {
    return <NoSettings />;
}

export function Answer({ q, value, onChange, error }: AnswerProps) {
    const v = value && "date" in value ? value.date : "";
    return (
        <div>
            <Input type="date" className={`${inputCls} max-w-[220px]`} aria-label={q.title} value={v}
                onChange={(e) => onChange(e.target.value ? { date: e.target.value } : undefined)} />
            <ErrorText error={error} />
        </div>
    );
}

const WEEK = "일월화수목금토";

/** "2026-12-19" → "12/19 (토)" — 올해가 아니면 앞에 연도 */
export function fmtDate(k: string) {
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
