"""설문 schema 검증·분기 경로 (순수 함수, DB 없음)."""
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


def _page_targets(pages, i):
    """페이지 i에서 갈 수 있는 대상 page_id / 'submit' 목록 (next + 선택지 goto)."""
    page = pages[i]
    out = [_next_of(pages, i)]
    for q in page.get("questions", []):
        for o in q.get("config", {}).get("options") or []:
            if o.get("goto"):
                out.append(o["goto"])
    return out


def validate_schema(schema):
    errs = []
    pages = schema.get("pages") or []
    if not pages:
        return ["페이지가 없습니다."]
    seen = set()

    def check_id(x, prefix):
        if not isinstance(x, str) or not _ID_RE.match(x) or x[0] != prefix:
            errs.append(f"ID 형식 오류: {x!r}")
        elif x in seen:
            errs.append(f"ID 중복: {x}")
        seen.add(x)

    same_team = set()
    for p in pages:
        check_id(p.get("id"), "p")
        if (p.get("next") or {}).get("type", "next") not in _NEXT_TYPES:
            errs.append(f"페이지 next 종류 오류: {p.get('id')}")
        for q in p.get("questions", []):
            check_id(q.get("id"), "q")
            t, c = q.get("type"), q.get("config") or {}
            if t not in QUESTION_TYPES:
                errs.append(f"질문 종류 오류: {q.get('id')} ({t})")
            for o in c.get("options") or []:
                check_id(o.get("id"), "o")
            if t == "multi" and c.get("min") is not None and c.get("max") is not None and c["min"] > c["max"]:
                errs.append(f"복수선택 min이 max보다 큽니다: {q.get('id')}")
            if t == "scale" and not c.get("min", 1) < c.get("max", 5):
                errs.append(f"척도 min은 max보다 작아야 합니다: {q.get('id')}")
            if t == "file" and (c.get("max_mb") or 0) > 50:
                errs.append(f"파일 최대 용량은 50MB입니다: {q.get('id')}")
            ps = c.get("people_source")
            src = c if t == "people" else (ps if isinstance(ps, dict) else {})
            if src.get("source") == "SAME_TEAM":
                same_team.add(src.get("session_id"))
    if len(same_team) > 1:
        errs.append("같은 팀 질문의 회차(session_id)는 설문 내에서 하나만 쓸 수 있습니다.")

    ids = {p.get("id") for p in pages}
    graph = {}
    for i, p in enumerate(pages):
        graph[p.get("id")] = _page_targets(pages, i)
        for tgt in graph[p.get("id")]:
            if tgt != "submit" and tgt not in ids:
                errs.append(f"이동 대상 페이지가 없습니다: {tgt}")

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
    by_id = {p["id"]: i for i, p in enumerate(pages)}
    path, cur = [], 0
    while cur is not None and len(path) <= len(pages):
        page = pages[cur]
        path.append(page["id"])
        target = None
        for q in page.get("questions", []):  # 마지막 질문의 goto가 우선
            if q.get("hidden") or q.get("type") not in ("single", "dropdown"):
                continue
            oid = (answers.get(q["id"]) or {}).get("option")
            for o in q.get("config", {}).get("options") or []:
                if o.get("id") == oid and not o.get("deleted") and o.get("goto"):
                    target = o["goto"]
        if target is None:
            target = _next_of(pages, cur)
        cur = None if target == "submit" else by_id.get(target)
    return path


def _next_of(pages, i):
    nxt = pages[i].get("next") or {"type": "next"}
    if nxt.get("type") == "page":
        return nxt.get("page_id")
    if nxt.get("type") == "submit":
        return "submit"
    return pages[i + 1]["id"] if i + 1 < len(pages) else "submit"
