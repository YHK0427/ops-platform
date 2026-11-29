"""공개 설문 방어 — 메모리 가짜 redis (fakeredis 미설치)."""
import asyncio
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from app.services import survey_guard as g

MB = 1024 * 1024


class FakeRedis:
    def __init__(self):
        self.d, self.ttl = {}, {}

    async def exists(self, k):
        return int(k in self.d)

    async def get(self, k):
        return self.d.get(k)

    async def set(self, k, v, ex=None, nx=False):
        if nx and k in self.d:
            return None
        self.d[k] = v
        self.ttl[k] = ex
        return True

    async def delete(self, *ks):
        for k in ks:
            self.d.pop(k, None)

    async def incrby(self, k, n):
        self.d[k] = int(self.d.get(k, 0)) + n
        return self.d[k]

    async def incr(self, k):
        return await self.incrby(k, 1)

    async def expire(self, k, s):
        self.ttl[k] = s


class FakeDb:
    commits = 0

    async def commit(self):
        self.commits += 1


@pytest.fixture(autouse=True)
def _free_disk(monkeypatch):
    monkeypatch.setattr(g.shutil, "disk_usage", lambda p: SimpleNamespace(free=500 * g.GB))

    async def noop(*a, **k):
        noop.calls.append(k)
    noop.calls = []
    monkeypatch.setattr(g, "record_manual_event", noop)
    return noop


def run(c):
    return asyncio.run(c)


def test_shared_ip_40_guests_not_blocked():
    async def go():
        r, db, s = FakeRedis(), FakeDb(), SimpleNamespace(id=1, guest_uploads_blocked=False)
        for _ in range(40):  # 조회 + 제출 + 파일 2개 (같은 와이파이 40명)
            await g.guard_request(r, "1.1.1.1")
            await g.guard_request(r, "1.1.1.1")
            await g.guard_upload(r, db, s, "1.1.1.1", 2 * MB)
        assert "survey_ban:1.1.1.1" not in r.d and not s.guest_uploads_blocked
    run(go())


def test_ip_over_300_in_10min_banned():
    async def go():
        r = FakeRedis()
        for _ in range(300):
            await g.guard_request(r, "2.2.2.2")
        with pytest.raises(HTTPException) as e:
            await g.guard_request(r, "2.2.2.2")
        assert e.value.status_code == 429 and r.ttl["survey_ban:2.2.2.2"] == 3600
        with pytest.raises(HTTPException) as e:  # 차단 중엔 카운트와 무관하게 거절
            await g.guard_request(r, "2.2.2.2")
        assert e.value.status_code == 429
        await g.guard_request(r, "3.3.3.3")  # 다른 IP 는 영향 없음
    run(go())


def test_survey_upload_over_300_per_hour_blocks_survey(_free_disk):
    async def go():
        r, db, s = FakeRedis(), FakeDb(), SimpleNamespace(id=7, guest_uploads_blocked=False, cohort_id=1)
        for i in range(300):  # IP 를 바꿔가며 — IP 한도(100)는 안 걸리고 설문 한도만 걸린다
            await g.guard_upload(r, db, s, f"10.0.{i // 50}.{i % 50}", MB)
        with pytest.raises(HTTPException) as e:
            await g.guard_upload(r, db, s, "10.9.9.9", MB)
        assert e.value.status_code == 403 and s.guest_uploads_blocked and db.commits == 1
        assert len(_free_disk.calls) == 1
        with pytest.raises(HTTPException) as e:  # 이후엔 곧바로 거절
            await g.guard_upload(r, db, s, "10.9.9.8", MB)
        assert e.value.status_code == 403
    run(go())


def test_reenable_after_block_lets_next_upload_through():
    async def go():
        r, db, s = FakeRedis(), FakeDb(), SimpleNamespace(id=11, guest_uploads_blocked=False, cohort_id=1)
        for i in range(300):
            await g.guard_upload(r, db, s, f"10.1.{i // 50}.{i % 50}", MB)
        with pytest.raises(HTTPException):
            await g.guard_upload(r, db, s, "10.9.9.9", MB)
        assert s.guest_uploads_blocked
        s.guest_uploads_blocked = False  # 운영진 '다시 켜기'
        await g.reset_survey_counters(r, 11)
        await g.guard_upload(r, db, s, "10.9.9.9", MB)  # 다시 막히지 않는다
        assert not s.guest_uploads_blocked
    run(go())


def test_ip_over_300_files_429():
    async def go():
        r, db, s = FakeRedis(), FakeDb(), SimpleNamespace(id=8, guest_uploads_blocked=False, cohort_id=1)
        for _ in range(300):  # IP 한도가 설문 한도보다 먼저 본다 — 301번째에 IP 429
            await g.guard_upload(r, db, s, "4.4.4.4", MB)
        with pytest.raises(HTTPException) as e:
            await g.guard_upload(r, db, s, "4.4.4.4", MB)
        assert e.value.status_code == 429 and not s.guest_uploads_blocked
    run(go())


def test_get_not_counted_but_ban_applies():
    async def go():
        r = FakeRedis()
        for _ in range(1000):  # 조회는 세지 않는다
            await g.guard_request(r, "6.6.6.6", count=False)
        assert "survey_rate:6.6.6.6" not in r.d
        await r.set("survey_ban:6.6.6.6", "1")
        with pytest.raises(HTTPException):
            await g.guard_request(r, "6.6.6.6", count=False)
    run(go())


def test_disk_low_rejects(monkeypatch):
    monkeypatch.setattr(g.shutil, "disk_usage", lambda p: SimpleNamespace(free=10 * g.GB))

    async def go():
        with pytest.raises(HTTPException) as e:
            g.check_disk()
        assert e.value.status_code == 503
    run(go())
