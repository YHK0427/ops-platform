"""설문 시작 틀. 호출마다 새 ID를 발급해 같은 프리셋에서 만든 설문끼리 ID가 겹치지 않는다."""
import secrets
import string

_B62 = string.ascii_letters + string.digits
BEST_DESC = (
    "♥ 베스트협력상이란?\n팀 분위기를 위해 이바지하며, 좋은 결과물을 도출하기 위해 팀을 잘 이끈 협력왕에게 주는 상\n\n"
    "이번 발표를 준비하면서, 협력왕으로 활약했던 팀원을 직접 선정해주세요!\n(본인 제외 투표입니다)"
)


def _id(prefix):
    return prefix + "_" + "".join(secrets.choice(_B62) for _ in range(8))


def _q(typ, title, required=True, **config):
    return {"id": _id("q"), "type": typ, "title": title, "description": "", "image": None,
            "required": required, "hidden": False, "config": config}


def _schema(questions, description=""):
    return {"pages": [{"id": _id("p"), "title": "", "description": description,
                       "next": {"type": "next"}, "questions": questions}]}


def _settings(**kw):
    return {"audience": "MEMBERS_STAFF", "anonymity": "NAMED", "allow_edit": True, "one_per_person": True,
            "remind_hours": 3, "show_progress": True, "shuffle_questions": False,
            "confirm_message": "응답 고마워요!", **kw}


def _people(title, source, count, reason):
    return _q("people", title, source=source, session_id=None, count_mode="EXACT", count=count,
              exclude_self=True, reward={"score": 1, "reason": reason})


def _blank():
    return _schema([]), _settings()


def _best():
    q = _people("당신의 협력왕에게 투표하세요", "SAME_TEAM", 1, "베스트협력상")
    return _schema([q], BEST_DESC), _settings(anonymity="ANON")


def _pick():
    return _schema([_people("이번 발전왕을 골라주세요", "COHORT", 2, "발전왕")]), _settings()


def _schedule():
    opts = [{"id": _id("o"), "label": f"날짜 {i}", "goto": None, "deleted": False} for i in (1, 2, 3)]
    return _schema([_q("multi", "가능한 날짜를 모두 골라주세요", options=opts)]), _settings()


def _satisfaction():
    qs = [_q("scale", "오늘 세션은 어땠나요?", min=1, max=5, min_label="별로", max_label="최고"),
          _q("scale", "발표 준비는 충분했나요?", min=1, max=5),
          _q("long", "하고 싶은 말", required=False)]
    return _schema(qs), _settings()


PRESETS = {"blank": _blank, "best_cooperation": _best, "people_pick": _pick,
           "schedule": _schedule, "satisfaction": _satisfaction}
