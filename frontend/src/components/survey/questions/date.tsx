import { Input } from "@/components/ui/input";
import { Bars, ErrorText, NoResult, NoSettings, inputCls, type AnswerProps, type ResultProps } from "./common";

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

/** 날짜·시간 공통 결과 — 값별 인원 */
export function Result({ data }: ResultProps) {
    const rows = Object.entries(data?.counts ?? {}).map(([k, count]) => ({ key: k, label: k, count }));
    if (!rows.length) return <NoResult />;
    return <Bars rows={rows} total={data?.n} />;
}
