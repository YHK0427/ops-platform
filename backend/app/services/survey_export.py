"""설문 엑셀 만들기 (순수 함수, DB 없음) — '요약' 시트(질문별 집계) + '응답' 시트(한 사람 한 줄)."""
from collections import Counter
from datetime import date, datetime
import re
import unicodedata

from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter

from app.services.survey_results import aggregate, answer_text, month_day, no_year, safe_cell
from app.services.survey_schema import iter_questions

KIND = {"MEMBER": "기수원", "USER": "운영진", "GUEST": "계정 없음"}
_HEAD_FILL = PatternFill("solid", fgColor="F3F4F6")
_BOLD = Font(bold=True)
_WRAP = Alignment(wrap_text=True, vertical="top")
_PCT = "0%"


def _w(v) -> int:
    """셀 글자 폭 (한글·전각은 2칸) — 열 너비 맞추기용. 줄바꿈이 있으면 가장 긴 줄."""
    s = "" if v is None else str(v)
    return max((sum(2 if unicodedata.east_asian_width(c) in "WF" else 1 for c in line) for line in s.split("\n")), default=0)


def _fit(ws, lo=8, hi=60):
    for col in ws.columns:
        width = max((_w(c.value) for c in col), default=0)
        ws.column_dimensions[get_column_letter(col[0].column)].width = max(lo, min(hi, width + 2))


def _cell(q, a, mn, un):
    """응답 시트 한 칸 — 점수·별점은 숫자, 날짜는 날짜 칸 (엑셀에서 바로 평균·정렬), 나머지는 글자."""
    if a and q["type"] in ("scale", "stars") and isinstance(a.get("value"), int):
        return a["value"]
    if a and q["type"] == "date" and a.get("date") and not no_year(q):
        try:
            return date.fromisoformat(a["date"])
        except ValueError:
            pass
    return safe_cell(answer_text(q, a, mn, un)) or None


def as_text(wb):
    """= + - @ 로 시작하는 답도 글자 그대로 보이게 — openpyxl 은 '=' 로 시작하는 글을 수식으로 쓰므로
    글자 칸(s)으로 되돌리고 quotePrefix 를 켠다 (엑셀에서 칸을 고쳐도 수식으로 안 바뀐다)."""
    for ws in wb.worksheets:
        for row in ws.iter_rows():
            for c in row:
                if isinstance(c.value, str) and c.value[:1] in ("=", "+", "-", "@"):
                    c.data_type = "s"
                    c.quotePrefix = True


def _qtitle(i, q):
    return f"{i}. {q.get('title') or '제목 없는 질문'}" + (" (지운 질문)" if q.get("hidden") else "")


def _summary(ws, schema, responses, mn, un, team_names):
    agg = aggregate(schema, responses, "")
    n_q = 0
    for _, q in iter_questions(schema):
        if q.get("type") == "info":
            continue
        n_q += 1
        d = agg[q["id"]]
        n, t, cfg = d["n"], q["type"], q.get("config") or {}
        ws.append([safe_cell(_qtitle(n_q, q)), f"응답 {n}명"])
        ws.cell(ws.max_row, 1).font = Font(bold=True, size=12)

        def table(head, rows):
            ws.append(head)
            for c in ws[ws.max_row]:
                c.font, c.fill = _BOLD, _HEAD_FILL
            for r in rows:
                ws.append([safe_cell(x) for x in r])
                for c in ws[ws.max_row]:
                    if isinstance(c.value, float):
                        c.number_format = _PCT

        pct = (lambda c: c / n if n else 0.0)
        pc = (cfg.get("people_source") if t == "rank" else cfg) or {}
        nm = un if pc.get("source") == "STAFF" else mn
        if t in ("single", "dropdown", "multi"):
            table(["선택지", "수", "비율"], [[o["label"] + (" (지운 선택지)" if o["deleted"] else ""), o["count"], pct(o["count"])]
                                          for o in d["options"]])
            if d.get("other"):
                table(["기타 답", "수", ""], [[k, v, ""] for k, v in Counter(x.strip() for x in d["other"]).most_common()])
            if t == "multi":
                ws.append(["※ 여러 개 고를 수 있어 비율 합이 100%를 넘을 수 있어요"])
        elif t == "people":
            table(["이름", "표", "비율"], [[nm.get(int(k), nm.get(k, k)), c, pct(c)] for k, c in d["counts"].items()])
            if d.get("by_team"):
                rows = []
                for tid, cnt in d["by_team"].items():
                    top = max(cnt.values(), default=0)
                    win = [str(nm.get(int(k), k)) for k, c in cnt.items() if c == top]
                    rows.append([str(team_names.get(int(tid), tid)), ", ".join(win) + (" (동점)" if len(win) > 1 else ""), top])
                # 1조, 2조 … 10조 — 숫자는 숫자로 정렬
                rows.sort(key=lambda r: [int(x) if x.isdigit() else x for x in re.split(r"(\d+)", r[0])])
                table(["팀", "팀 1등", "표"], rows)
        elif t == "rank":
            lab = {o["id"]: o.get("label", "") for o in cfg.get("options") or []}
            table(["순위", "항목", "점수", "1위 표", "평균 순위"],
                  [[i, r.get("label") or lab.get(r["key"]) or nm.get(r["key"], r["key"]), r["score"], r["first"], round(r["avg"], 2)]
                   for i, r in enumerate(d["ranking"], 1)])
            ws.append([f"※ 점수 = 1위 {d['top_n']}점 … {d['top_n']}위 1점을 더한 값"])
        elif t in ("scale", "stars"):
            lo, hi = (1, cfg.get("max", 5)) if t == "stars" else (cfg.get("min", 1), cfg.get("max", 5))
            ws.append(["평균", d["avg"]])
            table(["점수", "수", "비율"], [[k, d["dist"].get(str(k), 0), pct(d["dist"].get(str(k), 0))] for k in range(lo, hi + 1)])
        elif t in ("date", "time"):
            show = month_day if t == "date" and no_year(q) else str
            table(["날짜" if t == "date" else "시각", "수", "비율"], [[show(k), c, pct(c)] for k, c in d["counts"].items()])
        elif t == "grid":
            def ids(key):
                return [(x["id"], x.get("label", x["id"])) if isinstance(x, dict) else (x, x) for x in cfg.get(key) or []]
            cols = ids("cols")
            table([""] + [lab for _, lab in cols],
                  [[rlab] + [d["grid"].get(rid, {}).get(cid, 0) for cid, _ in cols] for rid, rlab in ids("rows")])
        elif t in ("short", "long", "name"):
            table(["답", "같은 답 수", ""], [[k, v, ""] for k, v in Counter(x.strip() for x in d["answers"]).most_common()])
        elif t == "file":
            ws.append(["올라온 파일", d.get("count", 0)])
        ws.append([])
    ws.column_dimensions["A"].width = 48
    for col in "BCDE":
        ws.column_dimensions[col].width = 12
    for row in ws.iter_rows():
        for c in row:
            if isinstance(c.value, str) and "\n" in c.value:
                c.alignment = _WRAP


def build_workbook(*, title: str, schema: dict, anonymity: str, rows: list[dict], mn: dict, un: dict,
                   team_names: dict, exported_at: datetime) -> Workbook:
    """rows: [{"name","kind","submitted_at"(KST datetime|None),"team_id","answers"}] — 제출 순서대로.
    익명이면 이름·구분·시각·팀을 아예 쓰지 않는다(번호·날짜만)."""
    schema = schema or {}
    named = anonymity == "NAMED"
    qs = [q for _, q in iter_questions(schema) if q.get("type") != "info"]
    wb = Workbook()

    sm = wb.active
    sm.title = "요약"
    sm.append([safe_cell(title or "제목 없는 설문")])
    sm["A1"].font = Font(bold=True, size=14)
    sm.append([f"응답 {len(rows)}명 · {exported_at:%Y-%m-%d %H:%M} 기준"])
    sm.append([])
    _summary(sm, schema, [{"answers": r["answers"], "team_id": r.get("team_id")} for r in rows], mn, un, team_names)

    ws = wb.create_sheet("응답")
    teams = named and any(r.get("team_id") is not None for r in rows)
    head = (["이름", "구분"] + (["팀"] if teams else []) + ["제출 시각"]) if named else ["번호", "제출 날짜"]
    ws.append([safe_cell(c) for c in head + [_qtitle(i, q) for i, q in enumerate(qs, 1)]])
    for i, r in enumerate(rows, 1):
        at = r.get("submitted_at")
        if named:
            lead = [safe_cell(r.get("name") or ""), KIND.get(r.get("kind"), r.get("kind") or "")]
            if teams:
                lead.append(safe_cell(team_names.get(r.get("team_id"), "")))
            lead.append(at.replace(tzinfo=None) if at else None)
        else:
            lead = [i, at.date() if at else None]
        ws.append(lead + [_cell(q, (r["answers"] or {}).get(q["id"]), mn, un) for q in qs])
    for c in ws[1]:
        c.font, c.fill = _BOLD, _HEAD_FILL
        c.alignment = Alignment(wrap_text=True, vertical="center")
    for row in ws.iter_rows(min_row=2):
        for c in row:
            c.alignment = _WRAP
            if isinstance(c.value, datetime):
                c.number_format = "yyyy-mm-dd hh:mm"
            elif isinstance(c.value, date):
                c.number_format = "yyyy-mm-dd"
    _fit(ws)
    ws.freeze_panes = "B2"
    ws.auto_filter.ref = ws.dimensions
    as_text(wb)
    return wb
