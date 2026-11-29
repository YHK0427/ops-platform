import { Input } from "@/components/ui/input";
import { ErrorText, inputCls, type AnswerProps } from "./common";
export { Editor, Result } from "./date";

export function Answer({ q, value, onChange, error }: AnswerProps) {
    const v = value && "time" in value ? value.time : "";
    return (
        <div>
            <Input type="time" className={`${inputCls} max-w-[180px]`} aria-label={q.title} value={v}
                onChange={(e) => onChange(e.target.value ? { time: e.target.value } : undefined)} />
            <ErrorText error={error} />
        </div>
    );
}
