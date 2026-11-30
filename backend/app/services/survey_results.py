"""설문 결과 집계·상점 미리보기 (순수 함수, DB 없음). 응답 = {"answers": {...}, "team_id": int|None}."""
from collections import Counter

from openpyxl.cell.cell import ILLEGAL_CHARACTERS_RE

from app.services.survey_answers import rank_scores
from app.services.survey_schema import iter_questions, walk_path


def _people_cfg(q):
    cfg = q.get("config") or {}
    if q.get("type") == "people":
        return cfg
    if q.get("type") == "rank" and isinstance(cfg.get("people_source"), dict):
        return cfg["people_source"]
    return None


def no_year(q):
    """날짜 질문의 '연도도 받기'를 끈 경우 — 저장은 YYYY-MM-DD 지만 보여줄 땐 월·일만."""
    return (q.get("config") or {}).get("with_year") is False


def month_day(s):
    """'2026-12-19' / '12-19' → '12/19'"""
    m, d = s[-5:].split("-")
    return f"{int(m)}/{int(d)}"


def _vals(responses, qid):
    return [v for r in responses if (v := (r.get("answers") or {}).get(qid))]


def _ranking(orders, top_n):
    """종합 순위표 — 점수 > 1위 표 수 > 평균 순위(낮을수록 위). 셋 다 같으면 tie."""
    sc = rank_scores(orders, top_n)
    rows = [{"key": k, **v} for k, v in sc.items()]
    rows.sort(key=lambda r: (-r["score"], -r["first"], r["avg"], str(r["key"])))
    sig = Counter((r["score"], r["first"], r["avg"]) for r in rows)
    for r in rows:
        r["tie"] = sig[(r["score"], r["first"], r["avg"])] > 1
    return rows


def _one(q, responses):
    t, cfg = q["type"], q.get("config") or {}
    vals = _vals(responses, q["id"])
    out = {"id": q["id"], "type": t, "title": q.get("title", ""), "hidden": bool(q.get("hidden")), "n": len(vals)}
    if t in ("single", "dropdown", "multi"):
        c, other = Counter(), []
        for v in vals:
            if t == "multi":
                c.update(v.get("options") or [])
            elif v.get("option") is not None:
                c[v["option"]] += 1
            if v.get("other"):
                other.append(v["other"])
        opts = cfg.get("options") or []
        out["options"] = [{"id": o["id"], "label": o.get("label", ""), "count": c.get(o["id"], 0),
                           "deleted": bool(o.get("deleted"))} for o in opts]
        known = {o["id"] for o in opts}
        for oid in c:  # 선택지 정의에서 사라진 ID 도 버리지 않는다
            if oid not in known:
                out["options"].append({"id": oid, "label": oid, "count": c[oid], "deleted": True})
        out["counts"] = {o["id"]: o["count"] for o in out["options"]}
        out["deleted"] = [o["id"] for o in out["options"] if o["deleted"]]
        out["other"] = other
    elif t == "people":
        out["counts"] = dict(Counter(i for v in vals for i in v.get("ids") or []).most_common())
        if cfg.get("source") == "SAME_TEAM":
            bt = {}
            for r in responses:
                ids = ((r.get("answers") or {}).get(q["id"]) or {}).get("ids") or []
                if ids and r.get("team_id") is not None:
                    bt.setdefault(str(r["team_id"]), Counter()).update(ids)
            out["by_team"] = {k: dict(c.most_common()) for k, c in bt.items()}
    elif t == "rank":
        orders = [v["order"] for v in vals if v.get("order")]
        longest = max((len(o) for o in orders), default=0)
        # 몇 위까지가 후보보다 많으면(작은 팀) 실제로 매긴 수가 N — 응답 검사 rank_top_n 과 같은 상한
        top_n = min([n for n in (cfg.get("top_n"), longest) if n], default=0)
        out["ranking"] = _ranking(orders, top_n)
        out["top_n"] = top_n
        ps = cfg.get("people_source")
        if isinstance(ps, dict) and ps.get("source") == "SAME_TEAM":
            out["by_team"] = {}
            for tid in {r.get("team_id") for r in responses if r.get("team_id") is not None}:
                os_ = [((r.get("answers") or {}).get(q["id"]) or {}).get("order") for r in responses if r.get("team_id") == tid]
                out["by_team"][str(tid)] = _ranking([o for o in os_ if o], top_n)
        lab = {o["id"]: o.get("label", "") for o in cfg.get("options") or []}
        for row in out["ranking"]:
            if row["key"] in lab:
                row["label"] = lab[row["key"]]
    elif t in ("scale", "stars"):
        nums = [v["value"] for v in vals if v.get("value") is not None]
        out["avg"] = round(sum(nums) / len(nums), 2) if nums else None
        out["dist"] = {str(k): v for k, v in sorted(Counter(nums).items())}
    elif t in ("short", "long", "name"):
        out["answers"] = [v["text"] for v in vals if v.get("text")]
    elif t in ("date", "time"):
        # 연도 안 받는 날짜는 저장된 연도(올해·윤년 보정)를 버리고 월-일로 묶는다
        key = (lambda s: s[5:]) if t == "date" and no_year(q) else (lambda s: s)
        out["counts"] = dict(sorted(Counter(key(v[t]) for v in vals if v.get(t)).items()))
    elif t == "grid":
        g = {}
        for v in vals:
            for row, cols in (v.get("rows") or {}).items():
                for c in cols:
                    g.setdefault(row, Counter())[c] += 1
        out["grid"] = {r: dict(c) for r, c in g.items()}
    elif t == "file":
        out["count"] = sum(len(v.get("file_ids") or []) for v in vals)
    return out


def aggregate(schema: dict, responses: list[dict], anonymity: str) -> dict:
    """질문별 집계. 숨김 질문·지운 선택지도 포함(hidden/deleted 표시). 응답자 정보는 어떤 단계에서도 담지 않는다.
    seen = 그 질문이 있는 페이지를 지난 응답 수 (건너뜀 = seen - n, 분기로 못 본 사람은 빼고)."""
    paths = [set(walk_path(schema or {}, r.get("answers") or {})) for r in responses]
    out = {}
    for page, q in iter_questions(schema or {}):
        if q.get("type") == "info":
            continue
        out[q["id"]] = _one(q, responses) | {"seen": sum(page["id"] in p for p in paths)}
    return out


# ── 상점 미리보기 ─────────────────────────────────────────────────────────────

def _reward_n(q):
    cfg = q.get("config") or {}
    if q.get("type") == "rank":
        return (cfg.get("reward") or {}).get("count") or 1
    return cfg.get("count") or 1


def _top(items, n):
    """items [(id, 표, 동점키)] -> rows. 동점키(큰 쪽이 위)가 상위 n 의 마지막과 같은 사람(경계 동점)은 모두 checked, tie."""
    ranked = sorted(((m, v, k) for m, v, k in items if v > 0), key=lambda x: (tuple(-z for z in x[2]), x[0]))
    if not ranked:
        return []
    cut = ranked[min(n, len(ranked)) - 1][2]
    inc = sum(1 for _, _, k in ranked if k >= cut)
    return [{"member_id": m, "votes": v, "checked": k >= cut, "tie": k == cut and inc > n} for m, v, k in ranked]


def _count_items(votes):
    return [(m, v, (v,)) for m, v in votes.items()]


def _rank_items(ranking):
    # 순위표 기준: 점수 > 1위 표 수 > 평균 순위(낮을수록 위). 셋 다 같을 때만 동점
    return [(r["key"], r["score"], (r["score"], r["first"], -r["avg"])) for r in ranking]


def reward_preview(schema: dict, responses: list[dict], snapshot: dict) -> list[dict]:
    out = []
    teams = (snapshot or {}).get("teams") or {}
    for _, q in iter_questions(schema or {}):
        pc = _people_cfg(q)
        if not pc or pc.get("source") == "STAFF":  # 운영진 후보는 기수원이 아니라 상점 대상 아님
            continue
        rw = (q.get("config") or {}).get("reward") or {}
        item = {"question_id": q["id"], "title": q.get("title", ""), "hidden": bool(q.get("hidden")),
                "default_score": rw.get("score") or 1, "default_reason": rw.get("reason") or q.get("title", "")}
        a = _one(q, responses)
        if pc.get("source") == "SAME_TEAM":
            rows, by = [], a.get("by_team") or {}
            for tid in teams or by:
                tid = str(tid)
                its = _count_items(by.get(tid) or {}) if q["type"] == "people" else _rank_items(by.get(tid) or [])
                rows += [{**r, "team_id": int(tid)} for r in _top(its, 1)]
            item.update(kind="team", rows=rows)
        else:
            its = _count_items(a["counts"]) if q["type"] == "people" else _rank_items(a["ranking"])
            item.update(kind="top", rows=_top(its, _reward_n(q)))
        out.append(item)
    return out


# ── 엑셀용 ────────────────────────────────────────────────────────────────────

def answer_text(q: dict, a: dict | None, mnames: dict, unames: dict) -> str:
    """한 응답의 한 답 -> 셀 문자열. 지운 선택지도 라벨로 보인다."""
    if not a:
        return ""
    t, cfg = q["type"], q.get("config") or {}
    lab = {o["id"]: o.get("label", o["id"]) for o in cfg.get("options") or []}
    pc = _people_cfg(q)
    nm = unames if pc and pc.get("source") == "STAFF" else mnames
    if t in ("single", "dropdown"):
        return str(lab.get(a["option"], a["option"])) if a.get("option") is not None else str(a.get("other", ""))
    if t == "multi":
        return ", ".join([str(lab.get(o, o)) for o in a.get("options") or []] + ([a["other"]] if a.get("other") else []))
    if t == "people":
        return ", ".join(str(nm.get(i, i)) for i in a.get("ids") or [])
    if t == "rank":
        return " > ".join(str((nm if pc else lab).get(i, i)) for i in a.get("order") or [])
    if t in ("short", "long", "name"):
        return a.get("text", "")
    if t in ("scale", "stars"):
        return str(a.get("value", ""))
    if t == "date" and no_year(q) and a.get("date"):
        return month_day(a["date"])
    if t in ("date", "time"):
        return a.get(t, "")
    if t == "grid":
        def m(key):
            return {(x["id"] if isinstance(x, dict) else x): (x.get("label", x["id"]) if isinstance(x, dict) else x)
                    for x in cfg.get(key) or []}
        rl, cl = m("rows"), m("cols")
        return "; ".join(f"{rl.get(r, r)}: {', '.join(str(cl.get(c, c)) for c in cs)}" for r, cs in (a.get("rows") or {}).items())
    if t == "file":
        return f"파일 {len(a.get('file_ids') or [])}개"
    return ""


def safe_cell(v):
    """엑셀 칸 글자 — 엑셀이 못 담는 제어 문자(벨 문자 등 → openpyxl IllegalCharacterError 로 500)는 지우고,
    수식 주입 방지로 = + - @ 탭 CR 로 시작하면 앞에 ' 를 붙인다 (제어 문자를 지운 뒤에 본다)."""
    if not isinstance(v, str):
        return v
    v = ILLEGAL_CHARACTERS_RE.sub("", v)
    return "'" + v if v[:1] in ("=", "+", "-", "@", "\t", "\r") else v
