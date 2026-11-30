"""설문 schema 검증·분기 경로 (순수 함수, DB 없음)."""
import copy
import re

QUESTION_TYPES = frozenset(
    "single multi dropdown people rank short long scale stars date time grid file info name".split()
)
_ID_RE = re.compile(r"^[pqo]_[A-Za-z0-9]{2,24}$")
_NEXT_TYPES = {"next", "page", "submit"}


def iter_questions(schema):
    for page in schema.get("pages", []):
        for q in page.get("questions", []):
            yield page, q


def find_question(schema, qid):
    return next((q for _, q in iter_questions(schema) if q.get("id") == qid), None)


def _live_gotos(page):
    """walk_path와 검증이 공유하는 '유효한 goto': 숨김 질문·지운 선택지 제외, single/dropdown만."""
    for q in page.get("questions", []):
        if q.get("hidden") or q.get("type") not in ("single", "dropdown"):
            continue
        for o in (q.get("config") or {}).get("options") or []:
            if o.get("goto") and not o.get("deleted"):
                yield q, o


def _next_of(pages, i):
    nxt = pages[i].get("next") or {"type": "next"}
    if nxt.get("type") == "page":
        return nxt.get("page_id")
    if nxt.get("type") == "submit":
        return "submit"
    return pages[i + 1].get("id") if i + 1 < len(pages) else "submit"


def _page_targets(pages, i):
    """페이지 i에서 갈 수 있는 대상 목록 (next + 유효한 선택지 goto)."""
    return [_next_of(pages, i)] + [o["goto"] for _, o in _live_gotos(pages[i])]


def _is_num(x):
    return isinstance(x, (int, float)) and not isinstance(x, bool)


def _normalize(schema):
    """구조가 깨졌으면 오류 문구, 아니면 None. config/options/questions를 dict/list로 정규화(제자리)."""
    if not isinstance(schema, dict) or not isinstance(schema.get("pages"), list) or not schema["pages"]:
        return "페이지가 없습니다."
    for p in schema["pages"]:
        if not isinstance(p, dict):
            return "페이지 형식 오류"
        if p.get("questions") is None:
            p["questions"] = []
        if not isinstance(p["questions"], list):
            return f"questions 형식 오류: {p.get('id')!r}"
        if p.get("next") is not None and not isinstance(p["next"], dict):
            return f"페이지 next 형식 오류: {p.get('id')!r}"
        for q in p["questions"]:
            if not isinstance(q, dict):
                return "질문 형식 오류"
            if q.get("config") is None:
                q["config"] = {}
            if not isinstance(q["config"], dict):
                return f"config 형식 오류: {q.get('id')!r}"
            if q["config"].get("options") is None:
                q["config"]["options"] = []
            opts = q["config"]["options"]
            if not isinstance(opts, list) or not all(isinstance(o, dict) for o in opts):
                return f"선택지 형식 오류: {q.get('id')!r}"
    return None


def validate_schema(schema):
    schema = copy.deepcopy(schema)  # 정규화가 입력을 바꾸지 않도록
    bad = _normalize(schema)
    if bad:
        return [bad]
    pages = schema["pages"]
    errs = []
    seen = set()

    def check_id(x, prefix):
        if not isinstance(x, str) or not _ID_RE.match(x) or x[0] != prefix:
            errs.append(f"ID 형식 오류: {x!r}")
        elif x in seen:
            errs.append(f"ID 중복: {x}")
        else:
            seen.add(x)

    same_team = set()
    for p in pages:
        check_id(p.get("id"), "p")
        nxt = p.get("next") or {}
        if not isinstance(nxt.get("type", "next"), str) or nxt.get("type", "next") not in _NEXT_TYPES:
            errs.append(f"페이지 next 종류 오류: {p.get('id')!r}")
        elif nxt.get("type") == "page" and not isinstance(nxt.get("page_id"), str):
            errs.append(f"페이지 {p.get('id')!r}의 next에 이동할 page_id가 없습니다.")
        for q in p["questions"]:
            check_id(q.get("id"), "q")
            t, c = q.get("type"), q["config"]
            if not isinstance(t, str) or t not in QUESTION_TYPES:
                errs.append(f"질문 종류 오류: {q.get('id')!r} ({t!r})")
            for o in c["options"]:
                check_id(o.get("id"), "o")
                if o.get("goto") is not None and not isinstance(o["goto"], str):
                    errs.append(f"선택지 goto 형식 오류: {o.get('id')!r}")
            mn, mx = c.get("min"), c.get("max")
            if t == "multi" and mn is not None and mx is not None:
                if not (_is_num(mn) and _is_num(mx)):
                    errs.append(f"복수선택 min/max는 숫자여야 합니다: {q.get('id')!r}")
                elif mn > mx:
                    errs.append(f"복수선택 min이 max보다 큽니다: {q.get('id')!r}")
            if t == "scale":
                lo, hi = (1 if mn is None else mn), (5 if mx is None else mx)
                if not (_is_num(lo) and _is_num(hi)):
                    errs.append(f"척도 min/max는 숫자여야 합니다: {q.get('id')!r}")
                elif not lo < hi:
                    errs.append(f"척도 min은 max보다 작아야 합니다: {q.get('id')!r}")
                elif lo < 0 or hi > 10:  # 명세 5.4 "1~5 (또는 1~10)" — 편집기도 0~1 / 2~10 만 고르게 한다
                    errs.append(f"'{q.get('title') or q.get('id')}': 점수는 0~10 사이로 정해 주세요.")
            if t == "stars" and mx is not None and not (_is_num(mx) and 2 <= mx <= 10):
                errs.append(f"'{q.get('title') or q.get('id')}': 별은 2~10개로 정해 주세요.")
            if t == "file":
                mb = c.get("max_mb")
                if mb is not None and not _is_num(mb):
                    errs.append(f"파일 max_mb는 숫자여야 합니다: {q.get('id')!r}")
                elif (mb or 0) > 50:
                    errs.append(f"파일 최대 용량은 50MB입니다: {q.get('id')!r}")
            ps = c.get("people_source")
            src = c if t == "people" else (ps if isinstance(ps, dict) else {})
            if src.get("source") == "SAME_TEAM":
                key = ("board", src["board_id"]) if src.get("board_id") else ("session", src.get("session_id"))
                same_team.add(repr(key))
    if len(same_team) > 1:
        errs.append("'같은 팀원' 질문들의 팀(세션·팀빌딩 보드)이 서로 달라요. 한 설문에선 한 곳의 팀만 쓸 수 있어요.")

    ids = {p["id"] for p in pages if isinstance(p.get("id"), str)}
    graph = {}
    for i, p in enumerate(pages):
        pid = p.get("id")
        tg = [t for t in _page_targets(pages, i) if isinstance(t, str)]
        if isinstance(pid, str) and pid not in graph:
            graph[pid] = tg
        for tgt in tg:
            if tgt != "submit" and tgt not in ids:
                errs.append(f"페이지 {pid!r}의 이동 대상 페이지가 없습니다: {tgt}")

    state = {}  # 1=방문중 2=완료

    def dfs(n):
        state[n] = 1
        for m in graph.get(n, []):
            if m in graph:
                if state.get(m) == 1:
                    return True
                if m not in state and dfs(m):
                    return True
        state[n] = 2
        return False

    if any(dfs(n) for n in graph if n not in state):
        errs.append("분기 순환이 있습니다.")
    return errs


def walk_path(schema, answers):
    pages = schema.get("pages") or []
    if not pages:
        return []
    by_id = {p.get("id"): i for i, p in enumerate(pages)}
    path, cur = [], 0
    while cur is not None and len(path) <= len(pages):
        page = pages[cur]
        path.append(page.get("id"))
        target = None
        for q, o in _live_gotos(page):  # 마지막 질문의 goto가 우선
            if o.get("id") == (answers.get(q["id"]) or {}).get("option") and isinstance(o["goto"], str):
                target = o["goto"]
        if target is None:
            target = _next_of(pages, cur)
        cur = by_id.get(target) if isinstance(target, str) and target != "submit" else None
    return path


def respondent_view(schema, shuffle_questions=False, rng=None):
    """응답자에게 줄 schema — 숨긴 질문·지운 선택지·상점 설정 제외, 셔플 적용 (원본은 건드리지 않는다)."""
    import random
    rng = rng or random
    out = copy.deepcopy(schema or {})
    for page in out.get("pages", []):
        qs = [q for q in page.get("questions", []) if not q.get("hidden")]
        for q in qs:
            cfg = q.get("config") or {}
            cfg.pop("reward", None)
            if isinstance(cfg.get("options"), list):
                # 지운 선택지는 못 고르게 빼되, 이미 고른 사람의 "내 답" 요약에 이름이 보이게 라벨만 남긴다
                if gone := {o["id"]: o.get("label", "") for o in cfg["options"] if o.get("deleted")}:
                    cfg["gone"] = gone
                cfg["options"] = [o for o in cfg["options"] if not o.get("deleted")]
                if cfg.get("shuffle"):
                    rng.shuffle(cfg["options"])
        # 분기 질문이 2개 이상인 페이지는 섞지 않는다 — walk_path 는 저장된 순서로 '마지막 goto 우선'을 정해서
        # 화면 순서가 바뀌면 응답자가 본 것과 다른 페이지로 간다 (못 본 질문이 필수 누락으로 422).
        if shuffle_questions and len({q["id"] for q, _ in _live_gotos(page)}) < 2:
            rng.shuffle(qs)
        page["questions"] = qs
    return out
