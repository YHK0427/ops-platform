import type { FC } from "react";
import {
    AlignLeft, CalendarDays, Clock, FileUp, Grid3x3, Info, ListOrdered, ListChecks, ChevronDownSquare,
    CircleDot, Star, Gauge, Type, UserCheck, UserRound, type LucideIcon,
} from "lucide-react";
import { newId, type QuestionConfig, type QuestionType } from "@/types/survey";
import type { AnswerProps, EditorProps, ResultProps } from "./common";
import * as single_ from "./single";
import * as multi_ from "./multi";
import * as dropdown_ from "./dropdown";
import * as people_ from "./people";
import * as rank_ from "./rank";
import * as short_ from "./short";
import * as long_ from "./long";
import * as scale_ from "./scale";
import * as stars_ from "./stars";
import * as date_ from "./date";
import * as time_ from "./time";
import * as grid_ from "./grid";
import * as file_ from "./file";
import * as info_ from "./info";
import * as name_ from "./name";

export type QuestionGroup = "choose" | "write" | "etc";

export interface QuestionKind {
    label: string;
    example: string;
    icon: LucideIcon;
    group: QuestionGroup;
    defaultConfig(): QuestionConfig;
    /** 종류별 설정 편집 (제목·필수 같은 공통 칸은 편집기 카드가 맡는다) */
    Editor: FC<EditorProps>;
    /** 응답 화면 — 편집기 미리보기와 실제 응답 화면이 같은 컴포넌트를 쓴다 */
    Answer: FC<AnswerProps>;
    /** 결과 화면 (질문별 집계 그림) */
    Result: FC<ResultProps>;
}

/** 모듈에서 화면 3개만 꺼낸다 (모듈의 다른 export 가 종류 정보에 섞이지 않게) */
const ui = ({ Editor, Answer, Result }: Pick<QuestionKind, "Editor" | "Answer" | "Result">) => ({ Editor, Answer, Result });
const single = ui(single_), multi = ui(multi_), dropdown = ui(dropdown_), people = ui(people_), rank = ui(rank_),
    short = ui(short_), long = ui(long_), scale = ui(scale_), stars = ui(stars_), date = ui(date_), time = ui(time_),
    grid = ui(grid_), file = ui(file_), info = ui(info_), name = ui(name_);

const opts = (n: number) => ({
    options: Array.from({ length: n }, (_, i) => ({ id: newId("o"), label: `선택지 ${i + 1}`, goto: null, deleted: false })),
});

export const registry: Record<QuestionType, QuestionKind> = {
    single: {
        label: "하나 고르기", example: "참석 / 불참", icon: CircleDot, group: "choose",
        defaultConfig: () => ({ ...opts(2), allow_other: false, shuffle: false }), ...single,
    },
    multi: {
        label: "여러 개 고르기", example: "가능한 날짜 모두", icon: ListChecks, group: "choose",
        defaultConfig: () => ({ ...opts(2), allow_other: false, shuffle: false }), ...multi,
    },
    dropdown: {
        label: "목록에서 고르기", example: "보기가 많을 때", icon: ChevronDownSquare, group: "choose",
        defaultConfig: () => ({ ...opts(2), allow_other: false, shuffle: false }), ...dropdown,
    },
    people: {
        label: "사람 고르기", example: "명단에서 N명 — 발전왕", icon: UserCheck, group: "choose",
        defaultConfig: () => ({ source: "COHORT", session_id: null, count_mode: "EXACT", count: 1, exclude_self: true, exclude_ids: [] }), ...people,
    },
    rank: {
        label: "순위 매기기", example: "1위·2위·3위 — 선호 순서, 사람 순위", icon: ListOrdered, group: "choose",
        defaultConfig: () => ({ ...opts(3), top_n: null }), ...rank,
    },
    short: {
        label: "짧은 글", example: "한 줄 — 연락처, 학번", icon: Type, group: "write",
        defaultConfig: () => ({ validate: null }), ...short,
    },
    long: {
        label: "긴 글", example: "의견, 후기", icon: AlignLeft, group: "write",
        defaultConfig: () => ({ validate: null }), ...long,
    },
    scale: {
        label: "점수", example: "1~5", icon: Gauge, group: "etc",
        defaultConfig: () => ({ min: 1, max: 5, min_label: "", max_label: "" }), ...scale,
    },
    stars: {
        label: "별점", example: "별 1~5개", icon: Star, group: "etc",
        defaultConfig: () => ({ max: 5 }), ...stars,
    },
    date: { label: "날짜", example: "날짜 하나", icon: CalendarDays, group: "etc", defaultConfig: () => ({}), ...date },
    time: { label: "시간", example: "시각 하나", icon: Clock, group: "etc", defaultConfig: () => ({}), ...time },
    grid: {
        label: "표로 고르기", example: "행마다 하나", icon: Grid3x3, group: "etc",
        defaultConfig: () => ({
            rows: [{ id: newId("o"), label: "행 1" }, { id: newId("o"), label: "행 2" }],
            cols: [{ id: newId("o"), label: "열 1" }, { id: newId("o"), label: "열 2" }],
            row_required: false, multi_per_row: false,
        }), ...grid,
    },
    file: {
        label: "파일 올리기", example: "사진, 문서", icon: FileUp, group: "etc",
        defaultConfig: () => ({ accept: "ANY", max_files: 1, max_mb: 50 }), ...file,
    },
    info: { label: "안내 글·이미지", example: "읽기만 하는 칸", icon: Info, group: "etc", defaultConfig: () => ({}), ...info },
    name: { label: "이름", example: "실명 설문의 첫 칸", icon: UserRound, group: "etc", defaultConfig: () => ({}), ...name },
};

export const GROUP_LABELS: Record<QuestionGroup, string> = { choose: "고르기", write: "쓰기", etc: "점수·날짜·기타" };

/** 새 질문 한 개 — 종류 기본 설정으로 */
export function newQuestion(type: QuestionType) {
    return { id: newId("q"), type, title: "", description: "", image: null, required: false, hidden: false, config: registry[type].defaultConfig() };
}
