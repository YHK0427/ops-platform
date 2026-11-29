"""공개 설문(계정 없음) 공격 방어 — 스펙 14장 12번 수치.

같은 강의실 WiFi 는 공인 IP 하나로 뭉치므로 IP 한도는 넉넉하게(쓰기 10분 300회, 조회는 안 셈) 두고,
넘으면 1시간 차단한다. 업로드는 IP·설문 단위로 따로 센다.
"""
import shutil

from fastapi import HTTPException

from app.audit_hook import record_manual_event

GB = 1024 ** 3
REQ_LIMIT, REQ_WINDOW, BAN_SECONDS = 300, 600, 3600
IP_FILES, IP_BYTES = 300, 2 * GB  # IP 당 1시간
SURVEY_FILES, SURVEY_BYTES = 300, 5 * GB  # 설문당 1시간 파일 수 / 누적 바이트
MIN_FREE = 20 * GB
FILES_DIR = "/app/files"


async def guard_request(redis, ip: str, *, count: bool = True) -> None:
    """count=False (조회 GET) 는 차단만 확인하고 세지 않는다 — 40명이 새로고침해도 쓰기 한도를 먹지 않게."""
    if await redis.exists(f"survey_ban:{ip}"):
        raise HTTPException(429, "요청이 너무 많아요. 잠시 후 다시 시도해 주세요")
    if not count:
        return
    n = await _count(redis, f"survey_rate:{ip}", 1, REQ_WINDOW)
    if n > REQ_LIMIT:
        await redis.set(f"survey_ban:{ip}", "1", ex=BAN_SECONDS)
        raise HTTPException(429, "요청이 너무 많아요. 잠시 후 다시 시도해 주세요")


async def _count(redis, key: str, by: int, ttl: int | None) -> int:
    # SET NX EX 로 키와 만료를 한 번에 만든 뒤 INCRBY — 사이에 죽어도 만료 없는 키가 남지 않는다.
    if ttl:
        await redis.set(key, 0, ex=ttl, nx=True)
    return await redis.incrby(key, by)


def check_disk() -> None:
    """디스크 여유 20GB 미만이면 모든 업로드(계정 없음·로그인) 거절 — store_upload 가 부른다."""
    if shutil.disk_usage(FILES_DIR).free < MIN_FREE:
        raise HTTPException(503, "지금은 파일을 올릴 수 없어요. 잠시 후 다시 시도해 주세요")


async def reset_survey_counters(redis, survey_id: int) -> None:
    """운영진이 업로드를 다시 켤 때 — 안 지우면 다음 업로드에서 곧바로 또 막힌다."""
    await redis.delete(f"survey_up_sn:{survey_id}", f"survey_up_sb:{survey_id}")


async def guard_upload(redis, db, survey, ip: str, size: int) -> None:
    if survey.guest_uploads_blocked:
        raise HTTPException(403, "업로드가 잠시 막혔어요")
    n = await _count(redis, f"survey_up_n:{ip}", 1, 3600)
    b = await _count(redis, f"survey_up_b:{ip}", size, 3600)
    if n > IP_FILES or b > IP_BYTES:
        raise HTTPException(429, "파일을 너무 많이 올렸어요. 잠시 후 다시 시도해 주세요")
    sn = await _count(redis, f"survey_up_sn:{survey.id}", 1, 3600)
    # ponytail: 누적 바이트는 Redis 카운터(재시작하면 0). 정확한 합계가 필요하면 survey_files 합산으로 교체.
    sb = await _count(redis, f"survey_up_sb:{survey.id}", size, None)
    if sn > SURVEY_FILES or sb > SURVEY_BYTES:
        survey.guest_uploads_blocked = True
        await record_manual_event(db, "UPDATE", "surveys", f"설문 {survey.id} 공개 업로드 자동 차단",
                                  row_id=str(survey.id), cohort_id=survey.cohort_id, changes={"guest_uploads_blocked": [False, True],
                                                                  "files_per_hour": sn, "bytes": sb})
        await db.commit()
        raise HTTPException(403, "업로드가 잠시 막혔어요")
