from datetime import datetime, timedelta, timezone

from app.services.survey_export import build_workbook

KST = timezone(timedelta(hours=9))
SCHEMA = {"pages": [{"id": "p_1aa", "next": {"type": "next"}, "questions": [
    {"id": "q_one", "type": "single", "title": "만족도", "config": {"options": [{"id": "o_a", "label": "좋음"}, {"id": "o_b", "label": "보통"}]}},
    {"id": "q_sc", "type": "scale", "title": "점수", "config": {"min": 1, "max": 5}},
    {"id": "q_txt", "type": "short", "title": "한마디", "config": {}},
    {"id": "q_pp", "type": "people", "title": "투표", "config": {"source": "SAME_TEAM"}},
]}]}
ROWS = [
    {"name": "가", "kind": "MEMBER", "team_id": 7, "submitted_at": datetime(2026, 11, 30, 14, 5, tzinfo=KST),
     "answers": {"q_one": {"option": "o_a"}, "q_sc": {"value": 4}, "q_txt": {"text": "=1+1"}, "q_pp": {"ids": [2]}}},
    {"name": "나", "kind": "USER", "team_id": 7, "submitted_at": datetime(2026, 11, 30, 15, 0, tzinfo=KST),
     "answers": {"q_one": {"option": "o_a"}, "q_sc": {"value": 2}, "q_txt": {"text": "=1+1"}, "q_pp": {"ids": [2]}}},
]


def wb(anon):
    return build_workbook(title="테스트", schema=SCHEMA, anonymity=anon, rows=ROWS, mn={2: "다"}, un={},
                          team_names={7: "1조"}, exported_at=datetime(2026, 11, 30, 16, 0))


def test_named_sheet_kinds_team_numbers():
    w = wb("NAMED")
    assert w.sheetnames == ["요약", "응답"]
    ws = w["응답"]
    head = [c.value for c in ws[1]]
    assert head[:4] == ["이름", "구분", "팀", "제출 시각"]
    r = [c.value for c in ws[2]]
    assert r[1] == "기수원" and r[2] == "1조" and [c.value for c in ws[3]][1] == "운영진"
    assert r[4 + 1] == 4 and isinstance(r[4 + 1], int)          # 점수는 숫자 칸
    assert r[4 + 2] == "=1+1" and ws.cell(2, 4 + 3).data_type == "s"  # 수식 아닌 글자 칸 (' 없이 그대로)
    assert ws.freeze_panes == "B2"


def test_anon_has_no_identity_columns():
    ws = wb("ANON")["응답"]
    head = [c.value for c in ws[1]]
    assert head[:2] == ["번호", "제출 날짜"] and "이름" not in head and "팀" not in head
    assert [c.value for c in ws[2]][1].isoformat() == "2026-11-30"  # 날짜만 (시각 없음)


def test_summary_counts_and_grouped_text():
    vals = [[c.value for c in row] for row in wb("ANON")["요약"].iter_rows()]
    flat = [v for row in vals for v in row if v is not None]
    assert "1. 만족도" in flat and ["좋음", 2, 1.0] in [r[:3] for r in vals]
    assert ["=1+1", 2] in [r[:2] for r in vals]                # 같은 글 답 묶음
    assert ["1조", "다", 2] in [r[:3] for r in vals]            # 팀 1등


def test_control_characters_do_not_break_export():
    import io
    rows = [{**ROWS[0], "answers": {"q_txt": {"text": "벨\x07소리\x1b"}}}, {**ROWS[1], "answers": {"q_txt": {"text": "\x07=1+1"}}}]
    w = build_workbook(title="제목\x00", schema=SCHEMA, anonymity="NAMED", rows=rows, mn={}, un={},
                       team_names={7: "1조"}, exported_at=datetime(2026, 11, 30, 16, 0))
    w.save(io.BytesIO())
    col = [c.value for c in w["응답"]["G"]][1:]
    assert col == ["벨소리", "=1+1"]  # 제어 문자를 지운 뒤에도 수식은 막는다
    from openpyxl import load_workbook
    buf = io.BytesIO()
    w.save(buf)
    back = load_workbook(io.BytesIO(buf.getvalue()))["응답"]["G3"]
    assert back.value == "=1+1" and back.data_type == "s"  # 다시 열어도 수식이 아니다


def test_date_without_year_shows_month_day():
    schema = {"pages": [{"id": "p_1aa", "next": {"type": "next"}, "questions": [
        {"id": "q_bd", "type": "date", "title": "생일", "config": {"with_year": False}}]}]}
    rows = [{"name": "가", "kind": "MEMBER", "team_id": None, "submitted_at": None, "answers": {"q_bd": {"date": "2026-12-19"}}},
            {"name": "나", "kind": "MEMBER", "team_id": None, "submitted_at": None, "answers": {"q_bd": {"date": "2024-12-19"}}}]
    w = build_workbook(title="t", schema=schema, anonymity="NAMED", rows=rows, mn={}, un={}, team_names={},
                       exported_at=datetime(2026, 11, 30))
    assert [c.value for c in w["응답"][2]][-1] == "12/19"
    assert ["12/19", 2] in [[c.value for c in r][:2] for r in w["요약"].iter_rows()]  # 연도 달라도 같은 날로 묶임
