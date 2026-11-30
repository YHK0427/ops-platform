"""설문 응답 검증·정리 (순수 함수, DB 없음)."""
import math
import re
from dataclasses import dataclass
from datetime import date

from app.services.survey_schema import iter_questions, walk_path


@dataclass
class RespondentCtx:
    kind: str
    member_id: int | None = None
    user_id: int | None = None
    team_id: int | None = None
    cohort_id: int | None = None
    preview: bool = False
    guest_hash: str | None = None  # kind == "GUEST": guest_token 의 해시
    guest_name: str | None = None
    ip: str | None = None


class AnswerError(Exception):
    def __init__(self, missing=None, invalid=None):
        self.missing = missing or []
        self.invalid = invalid or {}
        super().__init__(f"missing={self.missing} invalid={self.invalid}")


_PHONE = re.compile(r"^01\d-?\d{3,4}-?\d{4}$")
_EMAIL = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
_TIME = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")
_UUID = re.compile(r"^[0-9a-fA-F-]{32,36}$")
_DATE = re.compile(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$")  # 화면 date 칸 모양만 (fromisoformat 은 20261130·2026-W48 도 받는다)


def _opts(cfg):
    return {o["id"] for o in cfg.get("options") or [] if not o.get("deleted")}


def _is_int(v):
    return isinstance(v, int) and not isinstance(v, bool)


def _range(lo, hi):
    if lo is not None and hi is not None:
        return f"{lo}~{hi}"
    return f"{lo} 이상" if lo is not None else f"{hi} 이하"


def _text(v, cfg):
    t = v.get("text")
    if not isinstance(t, str):
        raise ValueError("텍스트가 필요합니다.")
    t = t.strip()
    if not t:
        return None
    val = cfg.get("validate") or {}
    kind, lo, hi = val.get("kind"), val.get("min"), val.get("max")
    if kind == "phone" and not _PHONE.match(t):
        raise ValueError("전화번호 형식이 올바르지 않습니다.")
    if kind == "email" and not _EMAIL.match(t):
        raise ValueError("이메일 형식이 올바르지 않습니다.")
    if kind == "number":
        try:
            n = float(t)
        except ValueError:
            raise ValueError("숫자를 입력해주세요.")
        if not math.isfinite(n):
            raise ValueError("숫자를 입력해주세요.")
        if (lo is not None and n < lo) or (hi is not None and n > hi):
            raise ValueError(f"{_range(lo, hi)} 범위의 숫자를 입력해주세요.")
    elif (lo is not None and len(t) < lo) or (hi is not None and len(t) > hi):
        raise ValueError(f"{_range(lo, hi)}자로 입력해주세요.")
    if val.get("pattern") and not re.search(val["pattern"], t):
        raise ValueError("입력 형식이 올바르지 않습니다.")
    return {"text": t}


def _people_ids(ids, cfg, cands, ctx):
    if not isinstance(ids, list) or not all(_is_int(i) for i in ids):
        raise ValueError("선택 값이 올바르지 않습니다.")
    if len(set(ids)) != len(ids):
        raise ValueError("중복 선택할 수 없습니다.")
    me = ctx.user_id if cfg.get("source") == "STAFF" else ctx.member_id  # STAFF 후보는 user id
    if cfg.get("exclude_self") and me is not None and me in ids:
        raise ValueError("본인은 선택할 수 없습니다.")
    if any(i not in cands for i in ids):
        raise ValueError("선택할 수 없는 대상이 포함되어 있습니다.")
    return ids


def _check_count(n, cfg):
    mode, c = cfg.get("count_mode"), cfg.get("count")
    if mode == "EXACT" and n != c:
        raise ValueError(f"정확히 {c}명을 선택해주세요.")
    if mode == "MAX" and n > c:
        raise ValueError(f"최대 {c}명까지 선택할 수 있습니다.")
    if mode == "MIN" and n < c:
        raise ValueError(f"최소 {c}명을 선택해주세요.")


def rank_top_n(cfg, cands):
    """매길 순위 수 — 사람 명단이면 후보 수, 아니면 보기 수가 풀. 몇 위까지(top_n)는 풀보다 클 수 없다.
    (사람 명단으로 바꿔도 숨은 보기가 config 에 남아 있으니 보기 수를 보면 안 된다)"""
    pool = len(cands) if isinstance(cfg.get("people_source"), dict) else len(_opts(cfg))
    return min(cfg.get("top_n") or pool, pool)


def _clean_one(q, v, ctx, cands):
    """값 -> 정리된 값. 비어 있으면 None. 형식 오류는 ValueError(사유)."""
    t, cfg = q["type"], q.get("config") or {}
    if not isinstance(v, dict):
        raise ValueError("답변 형식이 올바르지 않습니다.")
    if t in ("short", "long", "name"):
        return _text(v, cfg)
    if t in ("single", "dropdown"):
        if v.get("option") is not None:
            if v["option"] not in _opts(cfg):
                raise ValueError("선택할 수 없는 항목입니다.")
            return {"option": v["option"]}
        o = v.get("other")
        if o is not None and str(o).strip():
            if not cfg.get("allow_other"):
                raise ValueError("기타 입력이 허용되지 않습니다.")
            return {"other": str(o).strip()}
        return None
    if t == "multi":
        sel = v.get("options") or []
        other = str(v.get("other") or "").strip()
        if not isinstance(sel, list) or len(set(sel)) != len(sel) or any(s not in _opts(cfg) for s in sel):
            raise ValueError("선택할 수 없는 항목입니다.")
        if other and not cfg.get("allow_other"):
            raise ValueError("기타 입력이 허용되지 않습니다.")
        n = len(sel) + bool(other)
        if n == 0:
            return None
        if cfg.get("exact") is not None and n != cfg["exact"]:
            raise ValueError(f"정확히 {cfg['exact']}개를 선택해주세요.")
        if cfg.get("min") is not None and n < cfg["min"]:
            raise ValueError(f"최소 {cfg['min']}개를 선택해주세요.")
        if cfg.get("max") is not None and n > cfg["max"]:
            raise ValueError(f"최대 {cfg['max']}개까지 선택할 수 있습니다.")
        return {"options": sel, **({"other": other} if other else {})}
    if t == "people":
        ids = _people_ids(v.get("ids") or [], cfg, set(cands), ctx)
        if not ids:
            return None
        _check_count(len(ids), cfg)
        return {"ids": ids}
    if t == "rank":
        order = v.get("order") or []
        if not order:
            return None
        if not isinstance(order, list) or len(set(map(str, order))) != len(order):
            raise ValueError("순위에 중복이 있습니다.")
        src = cfg.get("people_source")
        top_n = rank_top_n(cfg, cands)
        if isinstance(src, dict):
            _people_ids(order, src, set(cands), ctx)
        elif any(o not in _opts(cfg) for o in order):
            raise ValueError("선택할 수 없는 항목입니다.")
        if len(order) != top_n:
            raise ValueError(f"{top_n}개를 순위대로 골라주세요.")
        return {"order": order}
    if t in ("scale", "stars"):
        n = v.get("value")
        if n is None:
            return None
        lo, hi = (cfg.get("min", 1), cfg.get("max", 5)) if t == "scale" else (1, cfg.get("max", 5))
        if not _is_int(n) or not lo <= n <= hi:
            raise ValueError(f"{lo}~{hi} 사이 값을 선택해주세요.")
        return {"value": n}
    if t == "date":
        if not v.get("date"):
            return None
        try:
            if not _DATE.fullmatch(v["date"]):
                raise ValueError
            date.fromisoformat(v["date"])
        except (ValueError, TypeError):
            raise ValueError("날짜 형식이 올바르지 않습니다.")
        return {"date": v["date"]}
    if t == "time":
        if not v.get("time"):
            return None
        if not isinstance(v["time"], str) or not _TIME.fullmatch(v["time"]):
            raise ValueError("시간 형식이 올바르지 않습니다.")
        return {"time": v["time"]}
    if t == "grid":
        rows = {r["id"] if isinstance(r, dict) else r for r in cfg.get("rows") or []}
        cols = {c["id"] if isinstance(c, dict) else c for c in cfg.get("cols") or []}
        got = {r: c for r, c in (v.get("rows") or {}).items() if c}
        for r, cs in got.items():
            if r not in rows or not isinstance(cs, list) or any(c not in cols for c in cs):
                raise ValueError("표 응답 값이 올바르지 않습니다.")
            if not cfg.get("multi_per_row") and len(cs) > 1:
                raise ValueError("행마다 하나만 선택할 수 있습니다.")
        if cfg.get("row_required") and got.keys() != rows and (got or q.get("required")):
            raise ValueError("모든 행에 응답해주세요.")
        return {"rows": got} if got else None
    if t == "file":
        ids = v.get("file_ids") or []
        if not isinstance(ids, list) or not all(isinstance(i, str) and _UUID.match(i) for i in ids):
            raise ValueError("파일 값이 올바르지 않습니다.")
        if cfg.get("max_files") and len(ids) > cfg["max_files"]:
            raise ValueError(f"파일은 최대 {cfg['max_files']}개까지 올릴 수 있습니다.")
        return {"file_ids": ids} if ids else None
    raise ValueError("지원하지 않는 질문입니다.")


def clean_answers(schema, answers, ctx, candidates):
    """지나간 페이지의 숨기지 않은 질문만 남긴 정리된 답. 오류는 AnswerError."""
    if answers is None:
        answers = {}
    if not isinstance(answers, dict):
        raise AnswerError(invalid={"_": "응답 형식이 올바르지 않습니다."})
    path = set(walk_path(schema, {k: (v if isinstance(v, dict) else {}) for k, v in answers.items()}))
    out, missing, invalid = {}, [], {}
    for page, q in iter_questions(schema):
        if page["id"] not in path or q.get("hidden") or q.get("type") == "info":
            continue
        qid = q["id"]
        try:
            raw = answers.get(qid)
            v = None if raw is None else _clean_one(q, raw, ctx, candidates.get(qid) or [])
        except ValueError as e:
            invalid[qid] = str(e)
            continue
        except (TypeError, AttributeError, KeyError):
            invalid[qid] = "답변 형식이 올바르지 않습니다."
            continue
        if v is None:
            if q.get("required"):
                missing.append(qid)
        else:
            out[qid] = v
    if missing or invalid:
        raise AnswerError(missing, invalid)
    return out


def unseen_changes(schema, answers, seen):
    """응답 중 설문이 바뀌었을 때 응답자가 모르는 변경 (명세 8장 마지막 줄).
    seen = 응답자 화면이 지나온 질문 ID. added = 지금 경로에 있는데 못 본 질문,
    removed = 답했는데 지금은 없어졌거나(지움·숨김) 경로에서 빠져 버려질 질문."""
    answers = answers if isinstance(answers, dict) else {}
    seen = {x for x in seen if isinstance(x, str)}
    path = set(walk_path(schema, {k: (v if isinstance(v, dict) else {}) for k, v in answers.items()}))
    live = [q["id"] for p, q in iter_questions(schema)
            if p.get("id") in path and not q.get("hidden") and q.get("type") != "info"]
    return {"added": [i for i in live if i not in seen],
            "removed": [k for k in answers if k in seen and k not in set(live)]}


def rank_scores(orders, top_n):
    """순위 목록들 -> 항목별 {score(1위 top_n점...), first(1위 횟수), avg(평균 순위)}."""
    acc = {}
    for order in orders:
        for i, k in enumerate(order[:top_n]):
            a = acc.setdefault(k, {"score": 0, "first": 0, "pos": []})
            a["score"] += top_n - i
            a["first"] += i == 0
            a["pos"].append(i + 1)
    return {k: {"score": a["score"], "first": a["first"], "avg": sum(a["pos"]) / len(a["pos"])} for k, a in acc.items()}
