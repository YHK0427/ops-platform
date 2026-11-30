"""응답이 있는 설문의 수정 분류(설계 5장). 순수 함수, DB 없음."""
import copy
from dataclasses import dataclass, field
from datetime import datetime, timezone

from app.services.survey_schema import iter_questions

_ANON = {"NAMED": 0, "ANON": 1, "ANON_STRICT": 2}
_AUD = {"SELECTED": 0, "MEMBERS": 1, "MEMBERS_STAFF": 2, "ANYONE": 3}
_ROSTER_KEYS = ("source", "session_id", "board_id", "people_source")
_ROSTER_SETS = ("pick_ids", "exclude_ids")


@dataclass
class Change:
    kind: str
    ref: str
    detail: dict = field(default_factory=dict)


def _dt(s):
    if not s:
        return None
    d = datetime.fromisoformat(str(s).replace("Z", "+00:00"))
    return d if d.tzinfo else d.replace(tzinfo=timezone.utc)


def _qmap(schema):
    return {q["id"]: q for _, q in iter_questions(schema)}


def _opts(q):
    return {o["id"]: o for o in (q.get("config") or {}).get("options") or []}


def _bounds(q):
    """질문이 허용하는 답 개수 구간 (lo, hi). hi None = 제한 없음. 이전 답이 새 구간을 벗어날 수 있으면 count_reduced."""
    c = q.get("config") or {}
    t = q.get("type")
    num = lambda k: c[k] if isinstance(c.get(k), int) and not isinstance(c.get(k), bool) else None
    if t == "multi":
        if num("exact") is not None:
            return (c["exact"], c["exact"])
        return (num("min") or 0, num("max"))
    if t == "people":
        n = num("count")
        if n is None:
            return (0, None)
        mode = c.get("count_mode") or "EXACT"
        return (0, n) if mode == "MAX" else (n, None) if mode == "MIN" else (n, n)
    if t == "rank":
        n = num("top_n")
        return (n, n) if n is not None else (0, None)
    return (0, None)


def _wider(old, new):
    """new 구간이 old 구간을 모두 포함하면 True."""
    return new[0] <= old[0] and (new[1] is None or (old[1] is not None and old[1] <= new[1]))


def _live(x):
    return not (x.get("hidden") or x.get("deleted"))


def classify(old, new, old_settings, new_settings, answered=None):
    """(확인 필요, 막음) 반환. 이미 hidden/deleted인 것의 삭제는 무시.
    answered: 답이 하나라도 있는 질문 ID — 여기 없는 질문(응답 뒤 새로 넣은 질문 등)은 받은 답과 무관해 무엇이든 바로 바꾼다.
    None 이면 모든 질문을 답 있는 것으로 본다."""
    ack, blocked = [], []
    nq = _qmap(new)
    for qid, q in _qmap(old).items():
        title = q.get("title", "")
        if qid not in nq:
            if _live(q):
                ack.append(Change("question_removed", qid, {"title": title}))
            continue
        if answered is not None and qid not in answered:
            continue
        n = nq[qid]
        if _live(q) and not _live(n):  # 지우지 않고 hidden 만 켜서 보내도 지우기다 (충돌 창 "내 것으로 덮어쓰기" 등)
            ack.append(Change("question_removed", qid, {"title": title}))
            continue
        if q.get("type") != n.get("type"):
            blocked.append(Change("type_changed", qid, {"title": title, "old": q.get("type"), "new": n.get("type")}))
            continue
        if not q.get("required") and n.get("required"):
            ack.append(Change("made_required", qid, {"title": title}))
        oc, nc = q.get("config") or {}, n.get("config") or {}
        ob, nb = _bounds(q), _bounds(n)
        if not _wider(ob, nb):
            ack.append(Change("count_reduced", qid, {"title": title, "old": list(ob), "new": list(nb)}))
        if any(oc.get(k) != nc.get(k) for k in _ROSTER_KEYS) or any(
                set(oc.get(k) or []) != set(nc.get(k) or []) for k in _ROSTER_SETS):
            blocked.append(Change("roster_changed", qid, {"title": title}))
        no = _opts(n)
        for oid, o in _opts(q).items():
            if _live(o) and (oid not in no or not _live(no[oid])):
                ack.append(Change("option_removed", f"{qid}/{oid}", {"title": title, "label": o.get("label", "")}))

    oa_, na_ = old_settings.get("anonymity"), new_settings.get("anonymity")
    if _ANON.get(na_, 0) < _ANON.get(oa_, 0):
        blocked.append(Change("anonymity_weakened", "anonymity", {"old": oa_, "new": na_}))
    elif _ANON.get(na_, 0) > _ANON.get(oa_, 0):  # 이미 받은 응답도 익명으로 바꾼다 (되돌릴 수 없음)
        ack.append(Change("anonymity_strengthened", f"anonymity:{na_}", {"old": oa_, "new": na_}))  # ref 에 목표 — 다른 단계로의 확인은 무효
    ot, nt = old_settings.get("team_session_id"), new_settings.get("team_session_id")
    if ot != nt:
        blocked.append(Change("team_session_changed", "team_session_id", {"old": ot, "new": nt}))

    oc, nc = _dt(old_settings.get("closes_at")), _dt(new_settings.get("closes_at"))
    if nc and (oc is None or nc < oc):
        ack.append(Change("closes_earlier", "closes_at",
                          {"old": old_settings.get("closes_at"), "new": new_settings.get("closes_at")}))

    oa, na = old_settings.get("audience"), new_settings.get("audience")
    reduced = _AUD.get(na, 2) < _AUD.get(oa, 2)
    if oa == na == "SELECTED":
        reduced = any(set(old_settings.get(k) or []) - set(new_settings.get(k) or [])
                      for k in ("audience_member_ids", "audience_user_ids"))
    if reduced:
        ack.append(Change("audience_reduced", "audience", {"old": oa, "new": na}))
    return ack, blocked


def apply_acks(old, new, acks, answered=None):
    """저장용 schema: new에 빠진 old의 질문·선택지를 hidden/deleted: true로 되살린다. 입력은 불변.

    이미 hidden/deleted인 항목이 new에서 빠진 경우는 ack 없이 보존한다(결과 보존).
    여기서는 삭제 ack(option_removed/question_removed)만 강제하고 누락이면 ValueError.
    made_required 등 나머지 needs_ack 종류는 호출자(API)가 직접 강제해야 한다.
    """
    needs, _ = classify(old, new, {}, {}, answered)
    have = {(a["kind"], a["ref"]) for a in acks}
    missing = [c for c in needs if c.kind in ("option_removed", "question_removed") and (c.kind, c.ref) not in have]
    if missing:
        raise ValueError(f"확인되지 않은 변경: {[(c.kind, c.ref) for c in missing]}")
    out = copy.deepcopy(new)
    nq = _qmap(out)
    for page, q in iter_questions(old):
        if q["id"] not in nq:
            r = copy.deepcopy(q)
            r["hidden"] = True
            target = next((p for p in out["pages"] if p["id"] == page["id"]), None)
            if target is None:  # 페이지째 사라졌으면 마지막 페이지, 페이지가 하나도 없으면 껍데기 페이지
                if not out["pages"]:
                    out["pages"].append({"id": page["id"], "title": page.get("title", ""), "questions": []})
                target = out["pages"][-1]
            target["questions"].append(r)
            continue
        if answered is not None and q["id"] not in answered:  # 아무도 안 답한 질문 — 지운 선택지를 남길 이유 없음
            continue
        have_o = _opts(nq[q["id"]])
        for oid, o in _opts(q).items():
            if oid not in have_o:
                r = copy.deepcopy(o)
                r["deleted"] = True
                nq[q["id"]].setdefault("config", {}).setdefault("options", []).append(r)
    return out
