import { Textarea } from "@/components/ui/textarea";
import { ErrorText, NumField, cfgSetter, textOf, type AnswerProps, type EditorProps } from "./common";
export { Result } from "./short";

export function Editor({ q, onChange }: EditorProps) {
    const set = cfgSetter(q, onChange);
    const v = q.config.validate ?? {};
    const patch = (p: { min?: number | null; max?: number | null }) => set({ validate: { ...v, ...p } });
    return (
        <div className="space-y-1">
            <NumField label="최소 글자 수" value={v.min} onChange={(n) => patch({ min: n })} />
            <NumField label="최대 글자 수" value={v.max} onChange={(n) => patch({ max: n })} />
        </div>
    );
}

export function Answer({ q, value, onChange, error }: AnswerProps) {
    return (
        <div>
            <Textarea className="min-h-[120px] text-base sm:text-sm" aria-label={q.title} value={textOf(value)}
                onChange={(e) => onChange(e.target.value === "" ? undefined : { text: e.target.value })} />
            <ErrorText error={error} />
        </div>
    );
}
