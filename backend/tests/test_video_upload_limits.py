"""영상 업로드 — 네이버 제한 사전검사, 대기시간, 압축 대기 표시, 원본 보관 경로."""
import asyncio

from app.services.crawler_video import naver_limit_error, upload_timeout_s
from app.services.video_compress import is_compressing, originals_path, pending_key

MB = 1024 * 1024


def test_naver_limit_size_and_duration():
    assert naver_limit_error(1024 * MB, 3600) is None  # 정확히 1GB·60분은 통과
    assert "1GB" in naver_limit_error(1436 * MB, 750)  # 세션 39 의 54번(1.4GB) — 예전엔 5분 시간초과로만 찍혔다
    assert "60분" in naver_limit_error(500 * MB, 3700)
    assert naver_limit_error(500 * MB, None) is None  # 길이를 못 읽으면 크기만 본다


def test_upload_timeout_scales_with_size():
    assert upload_timeout_s(100 * MB) == 300  # 최소 5분
    assert upload_timeout_s(1024 * MB) == 1536  # 1GB → 25분 남짓
    assert upload_timeout_s(5000 * MB) == 1800  # 최대 30분


def test_originals_path_is_outside_session_dir():
    assert originals_path("/app/files/video/session_39/58_a.mp4") == "/app/files/video/_originals/session_39/58_a.mp4"


class _FakeRedis:
    def __init__(self, keys):
        self.keys = set(keys)

    async def exists(self, k):
        return int(k in self.keys)


def test_is_compressing_sees_queued_job_without_tmp(tmp_path):
    f = tmp_path / "58_a.mp4"
    f.write_bytes(b"x")
    p = str(f)
    # 락 대기 중(큐에만 있음) — tmp 가 없어도 압축 중으로 본다. 이게 없어서 원본이 올라갈 뻔했다
    assert asyncio.run(is_compressing(_FakeRedis({pending_key(p)}), p)) is True
    assert asyncio.run(is_compressing(_FakeRedis(set()), p)) is False
    (tmp_path / "58_a.mp4.compressed.tmp").write_bytes(b"y")
    assert asyncio.run(is_compressing(None, p)) is True
