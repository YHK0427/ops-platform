"""응답이 있는 설문의 수정 분류(설계 5장). 순수 함수, DB 없음."""
import copy
from dataclasses import dataclass, field
from datetime import datetime, timezone

from app.services.survey_schema import iter_questions

_ANON = {"NAMED": 0, "ANON": 1, "ANON_STRICT": 2}
_AUD = {"SELECTED": 0, "MEMBERS": 1, "MEMBERS_STAFF": 2, "ANYONE": 3}
_COUNT_KEYS = ("count", "max", "exact", "top_n")  # 줄이면 확인 필요
_ROSTER_KEYS = ("source", "session_id", "people_source")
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


def _live(x):
    return not (x.get("hidden") or x.get("deleted"))


def classify(old, new, old_settings, new_settings):
    """(확인 필요, 막음) 반환. 이미 hidden/deleted인 것의 삭제는 무시."""
    ack, blocked = [], []
    nq = _qmap(new)
    for qid, q in _qmap(old).items():
        title = q.get("title", "")
        if qid not in nq:
            if _live(q):
                ack.append(Change("question_removed", qid, {"title": title}))
            continue
        n = nq[qid]
        if q.get("type") != n.get("type"):
            blocked.append(Change("type_changed", qid, {"title": title, "old": q.get("type"), "new": n.get("type")}))
            continue
        if not q.get("required") and n.get("required"):
            ack.append(Change("made_required", qid, {"title": title}))
        oc, nc = q.get("config") or {}, n.get("config") or {}
        for k in _COUNT_KEYS:
            if isinstance(oc.get(k), int) and isinstance(nc.get(k), int) and nc[k] < oc[k]:
                ack.append(Change("count_reduced", qid, {"title": title, "field": k, "old": oc[k], "new": nc[k]}))
        if any(oc.get(k) != nc.get(k) for k in _ROSTER_KEYS) or any(
                set(oc.get(k) or []) != set(nc.get(k) or []) for k in _ROSTER_SETS):
            blocked.append(Change("roster_changed", qid, {"title": title}))
        no = _opts(n)
        for oid, o in _opts(q).items():
            if oid not in no and _live(o):
                ack.append(Change("option_removed", f"{qid}/{oid}", {"title": title, "label": o.get("label", "")}))

    oa_, na_ = old_settings.get("anonymity"), new_settings.get("anonymity")
    if _ANON.get(na_, 0) < _ANON.get(oa_, 0):
        blocked.append(Change("anonymity_weakened", "anonymity", {"old": oa_, "new": na_}))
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


def apply_acks(old, new, acks):
    """확인받은 삭제를 hidden/deleted: true로 되살려 넣은 저장용 schema. 입력은 불변. 누락 ack면 ValueError."""
    needs, _ = classify(old, new, {}, {})
    have = {(a["kind"], a["ref"]) for a in acks}
    missing = [c for c in needs if c.kind in ("option_removed", "question_removed") and (c.kind, c.ref) not in have]
    if missing:
        raise ValueError(f"확인되지 않은 변경: {[(c.kind, c.ref) for c in missing]}")
    out = copy.deepcopy(new)
    oq, nq = _qmap(old), _qmap(out)
    for c in needs:
        if c.kind == "question_removed":
            q = copy.deepcopy(oq[c.ref])
            q["hidden"] = True
            pid = next(p["id"] for p, x in iter_questions(old) if x["id"] == c.ref)
            # 페이지째 사라졌으면 마지막 페이지에 붙인다
            page = next((p for p in out["pages"] if p["id"] == pid), out["pages"][-1])
            page["questions"].append(q)
        elif c.kind == "option_removed":
            qid, oid = c.ref.split("/")
            o = copy.deepcopy(_opts(oq[qid])[oid])
            o["deleted"] = True
            nq[qid].setdefault("config", {}).setdefault("options", []).append(o)
    return out
