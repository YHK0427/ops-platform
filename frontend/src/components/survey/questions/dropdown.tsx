import { Input } from "@/components/ui/input";
import {
    ErrorText, OptionsEditor, ToggleRow, cfgSetter, inputCls, liveOptions,
    type AnswerProps, type EditorProps,
} from "./common";
export { Result } from "./single";

const OTHER = "__other__";

export function Editor({ q, onChange }: EditorProps) {
    const set = cfgSetter(q, onChange);
    return (
        <div className="space-y-2">
            <OptionsEditor q={q} onChange={onChange} />
            <ToggleRow label="기타 직접 입력 칸 넣기" checked={!!q.config.allow_other} onChange={(v) => set({ allow_other: v })} />
            <ToggleRow label="선택지 순서 섞어서 보여주기" checked={!!q.config.shuffle} onChange={(v) => set({ shuffle: v })} />
        </div>
    );
}

// 휴대폰에서는 기기 기본 선택창이 가장 편해서 <select> 를 그대로 쓴다.
export function Answer({ q, value, onChange, error }: AnswerProps) {
    const v = value as { option?: string; other?: string } | undefined;
    const otherOn = v?.other !== undefined;
    return (
        <div>
            <select aria-label={q.title} value={v?.option ?? (otherOn ? OTHER : "")}
                onChange={(e) => {
                    const x = e.target.value;
                    onChange(x === "" ? undefined : x === OTHER ? { other: "" } : { option: x });
                }}
                className="h-11 w-full rounded-md border border-input bg-background px-3 text-base sm:text-sm">
                <option value="">선택해주세요</option>
                {liveOptions(q).map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
                {q.config.allow_other && <option value={OTHER}>기타</option>}
            </select>
            {otherOn && (
                <Input className={`${inputCls} mt-2`} placeholder="직접 입력" value={v?.other ?? ""} autoFocus
                    onChange={(e) => onChange({ other: e.target.value })} />
            )}
            <ErrorText error={error} />
        </div>
    );
}
