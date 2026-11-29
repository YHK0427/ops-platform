"""영상 압축·네이버 업로드 가드 self-check (dev, 실 HTTP + 실 워커, 테스트 파일은 끝에 정리).

    docker compose exec -T -e PYTHONPATH=/app backend python scripts/check_video_upload_guard.py

1) 압축: 60fps → 30fps, 원본은 _originals/ 에 남음
2) 큐 대기 표시: enqueue_compress 로 켜지고, 워커가 처리하면 꺼짐
3) 영상 목록 API: 큐 대기 중이면 is_compressing=true (tmp 없어도)
4) 네이버 업로드 시작 API: 압축 대기 중 영상이 있으면 409 — 업로드 큐에 안 들어감
"""
import asyncio
import os
import shutil
import subprocess
import time

import httpx
from arq import create_pool
from arq.connections import RedisSettings
from jose import jwt
from sqlalchemy import select

from app.config import settings
from app.database import AsyncSessionLocal
from app.models import Member, Session as SessionModel, User
from app.routers.sessions import VIDEO_DIR
from app.services import video_compress as vc
from app.services.video_compress import compress_in_place, enqueue_compress, originals_path, pending_key

API = "http://localhost:8000/api/v1"


def _fps(path: str) -> str:
    return subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v", "-show_entries", "stream=r_frame_rate",
                           "-of", "csv=p=0", path], capture_output=True, text=True).stdout.strip()


async def main():
    async with AsyncSessionLocal() as db:
        sess = (await db.execute(select(SessionModel).where(SessionModel.cohort_id.in_(
            select(User.cohort_id).where(User.is_active == True))).order_by(SessionModel.id.desc()))).scalars().first()
        user = (await db.execute(select(User).where(User.is_active == True, User.cohort_id == sess.cohort_id)
                                 .order_by(User.id))).scalars().first()
        member = (await db.execute(select(Member).where(Member.cohort_id == user.cohort_id).order_by(Member.id))).scalars().first()
    token = jwt.encode({"sub": user.username, "uid": user.id, "role": "manager", "cohort_id": user.cohort_id,
                        "exp": int(time.time()) + 600}, settings.JWT_SECRET_KEY, algorithm=settings.JWT_ALGORITHM)
    h = {"Authorization": f"Bearer {token}"}

    session_dir = os.path.join(VIDEO_DIR, f"session_{sess.id}")
    os.makedirs(session_dir, exist_ok=True)
    path = os.path.join(session_dir, f"{member.id}___check60fps.mp4")
    assert not os.path.exists(path)
    pool = await create_pool(RedisSettings.from_dsn(settings.REDIS_URL))
    try:
        # 60fps 원본 생성 (고화질로 만들어 압축 이득이 나게)
        subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=60:duration=4",
                        "-f", "lavfi", "-i", "sine=frequency=440:duration=4",
                        "-c:v", "libx264", "-preset", "ultrafast", "-qp", "5", "-c:a", "aac", path], check=True)
        orig_size = os.path.getsize(path)
        assert _fps(path) == "60/1"

        # 1) 압축 — fps 상한 + 원본 보관
        before, after, enc = await compress_in_place(path)
        assert before == orig_size and after < before, (before, after)
        assert _fps(path) == "30/1", _fps(path)
        assert os.path.getsize(originals_path(path)) == orig_size, "원본 보관 안 됨"
        assert not os.path.exists(path + ".compressed.tmp")
        print(f"1) 압축 OK — {enc} {before // 1024}KB → {after // 1024}KB, 60→30fps, 원본 보관")

        # 1-b) 1차 결과가 네이버 상한을 넘으면 원본에서 한 번 더 강하게 — 상한을 잠깐 작게 바꿔 강제
        strong_path = path.replace("__check60fps", "__checkstrong")
        shutil.copy2(originals_path(path), strong_path)
        saved_limit = vc.NAVER_VIDEO_MAX_BYTES
        vc.NAVER_VIDEO_MAX_BYTES = after - 1  # 1차 결과(= after 와 같은 크기)가 상한을 넘게
        try:
            _, strong_after, _ = await compress_in_place(strong_path)
        finally:
            vc.NAVER_VIDEO_MAX_BYTES = saved_limit
        assert strong_after < after, (strong_after, after)
        assert _fps(strong_path) == "30/1"
        print(f"1-b) 재압축 OK — 1차 {after // 1024}KB 가 상한 초과 → 강하게 {strong_after // 1024}KB")

        # 2) 큐 대기 표시 수명 — 워커가 받아서(300MB 이하라 스킵) 끝나면 꺼져야 한다
        await enqueue_compress(pool, session_id=sess.id, member_id=member.id, path=path)
        assert await pool.exists(pending_key(path))
        for _ in range(30):
            if not await pool.exists(pending_key(path)):
                break
            await asyncio.sleep(1)
        assert not await pool.exists(pending_key(path)), "워커가 처리했는데 대기 표시가 안 꺼짐"
        print("2) 큐 대기 표시 OK — 큐잉 시 켜짐, 워커 처리 후 꺼짐")

        async with httpx.AsyncClient(timeout=30) as c:
            def _mine(vs):
                return next(v for v in vs if v["member_id"] == member.id and v["filename"] == "__check60fps.mp4")

            # 3) 목록 API — tmp 없이 대기 표시만 있어도 압축 중
            r = await c.get(f"{API}/sessions/{sess.id}/videos", headers=h)
            assert r.status_code == 200, r.text
            assert _mine(r.json())["is_compressing"] is False
            await pool.set(pending_key(path), "1", ex=120)
            r = await c.get(f"{API}/sessions/{sess.id}/videos", headers=h)
            assert _mine(r.json())["is_compressing"] is True, "큐 대기 중인데 압축 중으로 안 보임"
            print("3) 목록 API OK — 큐 대기 중 is_compressing=true")

            # 4) 업로드 시작 — 대기 중이면 409, 업로드 태스크 안 생김
            body = {"session_id": sess.id, "videos": [{"id": f"local_{member.id}", "name": "__check60fps.mp4",
                                                        "presenter": member.name, "order": 1, "local_path": path}]}
            r = await c.post(f"{API}/crawler/upload-videos", headers=h, json=body)
            assert r.status_code == 409, (r.status_code, r.text)
            assert member.name in r.json()["detail"], r.text
            assert not await pool.get(f"active_upload_task:{sess.id}"), "409 인데 업로드 태스크가 등록됨"
            print(f"4) 업로드 시작 차단 OK — 409: {r.json()['detail']}")
    finally:
        await pool.delete(pending_key(path))
        strong_path = path.replace("__check60fps", "__checkstrong")
        for p in (path, path + ".compressed.tmp", originals_path(path),
                  strong_path, strong_path + ".compressed.tmp", originals_path(strong_path)):
            if os.path.exists(p):
                os.remove(p)
        orig_dir = os.path.dirname(originals_path(path))
        if os.path.isdir(orig_dir) and not os.listdir(orig_dir):
            os.rmdir(orig_dir)
        await pool.aclose()
    print("모두 통과 (테스트 파일 정리 완료)")


asyncio.run(main())
