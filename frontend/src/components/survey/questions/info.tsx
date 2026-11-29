import { NoSettings, type AnswerProps } from "./common";

// 안내 글: 제목·설명은 질문 카드가 그리므로 여기서는 이미지(있으면)만. 답은 없다.
export function Editor() {
    return <NoSettings />;
}

export function Answer({ q }: AnswerProps) {
    return q.image ? <img src={q.image} alt="" className="max-h-80 w-full rounded-md object-contain" /> : null;
}

export function Result() {
    return null;
}
