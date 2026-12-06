import asyncio
import json
import logging
import os
from datetime import datetime, timezone
from typing import Any, List, Optional

from google.oauth2 import service_account
from googleapiclient.discovery import build
from googleapiclient.http import MediaIoBaseDownload, MediaIoBaseUpload
from playwright.async_api import async_playwright
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.models import Cohort, Session
from app.services.naver_session import get_valid_requests_session
from app.services.naver_session import _build_requests_session
# _build_requests_session은 Session 객체가 없으므로
# Playwright storage_state를 얻기 위해 DB조회 함수가 필요함.
from sqlalchemy import select
from app.models import NaverSession

logger = logging.getLogger(__name__)


def get_drive_service():
    """서비스 어카운트 JSON으로 Drive API 클라이언트 생성"""
    if not settings.GOOGLE_SERVICE_ACCOUNT_JSON:
        raise ValueError("GOOGLE_SERVICE_ACCOUNT_JSON is not set")
        
    creds_info = json.loads(settings.GOOGLE_SERVICE_ACCOUNT_JSON)
    creds = service_account.Credentials.from_service_account_info(
        creds_info, scopes=["https://www.googleapis.com/auth/drive"]
    )
    return build("drive", "v3", credentials=creds)


def create_drive_folder(folder_name: str, parent_id: str | None = None) -> str:
    """Google Drive에 폴더 생성 후 폴더 ID 반환"""
    service = get_drive_service()
    parent = parent_id or settings.GOOGLE_DRIVE_FOLDER_ID
    if not parent:
        raise ValueError("GOOGLE_DRIVE_FOLDER_ID is not set")

    metadata = {
        "name": folder_name,
        "mimeType": "application/vnd.google-apps.folder",
        "parents": [parent],
    }
    folder = service.files().create(body=metadata, fields="id").execute()
    return folder["id"]


def upload_file_to_drive(file_bytes: bytes, filename: str, folder_id: str, mime_type: str = "application/octet-stream") -> str:
    """Google Drive에 파일 업로드 후 file_id 반환"""
    import io
    service = get_drive_service()
    metadata = {
        "name": filename,
        "parents": [folder_id],
    }
    media = MediaIoBaseUpload(io.BytesIO(file_bytes), mimetype=mime_type, resumable=True)
    uploaded = service.files().create(body=metadata, media_body=media, fields="id").execute()
    return uploaded["id"]


def copy_drive_file(source_file_id: str, dest_folder_id: str, new_name: str | None = None) -> str:
    """Google Drive 파일을 다른 폴더로 복사 후 file_id 반환"""
    service = get_drive_service()
    body: dict = {"parents": [dest_folder_id]}
    if new_name:
        body["name"] = new_name
    copied = service.files().copy(fileId=source_file_id, body=body, fields="id").execute()
    return copied["id"]


def download_drive_file_bytes(file_id: str) -> tuple[bytes, str]:
    """Drive 파일을 메모리로 다운로드, (bytes, filename) 반환"""
    import io
    service = get_drive_service()
    # 파일 메타 조회
    meta = service.files().get(fileId=file_id, fields="name,mimeType").execute()
    filename = meta.get("name", "download")

    # Google Workspace 파일은 export, 일반 파일은 get_media
    mime = meta.get("mimeType", "")
    if mime.startswith("application/vnd.google-apps."):
        # Google Slides → pptx export
        export_map = {
            "application/vnd.google-apps.presentation": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
            "application/vnd.google-apps.document": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            "application/vnd.google-apps.spreadsheet": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        }
        export_mime = export_map.get(mime, "application/pdf")
        request = service.files().export_media(fileId=file_id, mimeType=export_mime)
        ext_map = {
            "application/vnd.openxmlformats-officedocument.presentationml.presentation": ".pptx",
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
            "application/pdf": ".pdf",
        }
        ext = ext_map.get(export_mime, "")
        if not filename.endswith(ext):
            filename += ext
    else:
        request = service.files().get_media(fileId=file_id)

    buf = io.BytesIO()
    downloader = MediaIoBaseDownload(buf, request)
    done = False
    while not done:
        _, done = downloader.next_chunk()
    return buf.getvalue(), filename


class NaverSessionExpiredError(Exception):
    pass


async def _get_naver_storage_state(db: AsyncSession) -> dict:
    """DB에서 유효한 네이버 세션 storage_json 가져오기"""
    stmt = select(NaverSession).where(NaverSession.is_valid == True).order_by(NaverSession.id.desc()).limit(1)
    result = await db.execute(stmt)
    session = result.scalar_one_or_none()
    if not session:
        raise ValueError("유효한 네이버 세션이 없습니다.")
    # 쿠키에 적힌 만료일이 지나면 브라우저(Playwright)는 쿠키를 버리고 로그인 페이지로 튕긴다.
    # 네이버 서버 쪽 로그인은 그보다 오래 살아 있어서(세션 점검은 requests 라 만료일을 안 보고 '정상'),
    # 업로드만 '세션 만료'로 실패했다(2026-09-09 만료 쿠키). 진짜 유효한지는 서버가 판단하게 만료일을 지운다.
    storage = session.storage_json or {}
    return {**storage, "cookies": [{**c, "expires": -1} for c in storage.get("cookies", [])]}


# 네이버 카페 모바일 편집기 설정값 (app.*.js infraConfig.video, 2026-11-29 확인).
# 넘으면 네이버가 업로드를 받지 않는데, 예전엔 '업로드 완료!'만 5분 기다리다 시간초과로만 찍혔다.
# 용량 상한은 압축(1GB 넘으면 재압축)과 같은 값을 쓴다.
from app.services.video_compress import NAVER_VIDEO_MAX_BYTES  # noqa: E402
NAVER_VIDEO_MAX_SECONDS = 3600      # 60분


def _probe_duration(path: str) -> float | None:
    import subprocess
    try:
        out = subprocess.run(
            ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path],
            capture_output=True, text=True, timeout=30,
        ).stdout.strip()
        return float(out) if out else None
    except Exception:
        return None  # ffprobe 없음/실패 — 길이 검사는 건너뛴다(크기 검사는 유지)


def naver_limit_error(size_bytes: int, duration_s: float | None) -> str | None:
    """네이버 카페 영상 제한 초과 사유. 통과면 None."""
    if size_bytes > NAVER_VIDEO_MAX_BYTES:
        # 300MB 넘는 영상은 자동 압축(1GB 넘으면 한 번 더 강하게)되므로, 여기 걸리면 그래도 큰 것
        return (f"네이버 카페 영상 용량 제한(1GB) 초과: {size_bytes / 1024 / 1024:.0f}MB — "
                f"자동 압축 후에도 큼. 영상을 잘라서 올려주세요")
    if duration_s is not None and duration_s > NAVER_VIDEO_MAX_SECONDS:
        return f"네이버 카페 영상 길이 제한(60분) 초과: {duration_s / 60:.0f}분"
    return None


def upload_timeout_s(size_bytes: int) -> int:
    """'업로드 완료!' 대기 시간 — 고정 5분이면 큰 파일은 와이파이 상태에 따라 시간초과.
    MB 당 1.5초(≈0.7MB/s 최악 가정, 평소 실측 ~7MB/s), 최소 5분 · 최대 30분."""
    return int(min(1800, max(300, size_bytes / 1024 / 1024 * 1.5)))


async def _upload_single(page, video_path: str, cafe_title: str) -> str | None:
    """Playwright 2단계 업로드 (모바일 웹) — 페이지 1개 재사용. 성공 None, 실패 사유 문자열."""
    url = (f"https://m.cafe.naver.com/ca-fe/web/cafes/{settings.NAVER_CAFE_ID}"
           f"/menus/{settings.NAVER_CAFE_MENU_VIDEO}/articles/write?boardType=L")

    await page.goto(url)

    if "nid.naver.com" in page.url:
        raise NaverSessionExpiredError("로그인 페이지 리다이렉트됨 (세션 만료)")

    await page.wait_for_load_state("networkidle")
    # 2026-12 네이버가 placeholder 를 '제목' → '제목을 입력해주세요' 로 바꾸고 클래스도 지워 정확일치가 깨졌다
    await page.locator("textarea[placeholder*='제목'],.textarea_input").first.fill(cafe_title)

    # 영상 업로드 중 네이버가 돌려준 오류 응답 — 화면 문구만 보면 무슨 일인지 모른 채 시간초과로 끝난다
    net_errors: list[str] = []

    # 파일을 실어 보내는 POST/PUT 만 본다 — 썸네일·로그 같은 GET 404 로 멀쩡한 업로드를 실패시키지 않게
    def _is_upload_req(req) -> bool:
        return req.method in ("POST", "PUT", "PATCH") and any(k in req.url for k in ("video", "upload", "vod"))

    def _on_response(r):
        if r.status >= 400 and _is_upload_req(r.request):
            net_errors.append(f"HTTP {r.status} {r.url.split('?')[0][:120]}")

    def _on_request_failed(req):
        if _is_upload_req(req):
            net_errors.append(f"{req.failure or '요청 실패'} {req.url.split('?')[0][:120]}")

    page.on("response", _on_response)
    page.on("requestfailed", _on_request_failed)
    try:
        async with page.expect_file_chooser() as fc_info:
            await page.locator("button[aria-label*='동영상'],button:has-text('동영상')").first.click()

        file_chooser = await fc_info.value
        await file_chooser.set_files(video_path)

        # 업로드 완료 대기 — 파일 크기 비례. 네이버 오류 응답이 오면 기다리지 않고 바로 실패
        timeout_s = upload_timeout_s(os.path.getsize(video_path))
        done = page.get_by_text("업로드 완료!", exact=False)
        loop = asyncio.get_running_loop()
        deadline = loop.time() + timeout_s
        while not await done.first.is_visible():
            if net_errors:
                raise RuntimeError(f"네이버 업로드 오류: {net_errors[-1]}")
            if loop.time() > deadline:
                raise TimeoutError(f"'업로드 완료!' {timeout_s // 60}분 대기 초과")
            await asyncio.sleep(2)

        # 등록 버튼 클릭 (1단계)
        await page.locator("button:has-text('등록'),button:has-text('완료'),.btn_done").first.click()
        await asyncio.sleep(3)

    except Exception as e:
        logger.error(f"1단계 업로드 실패: {e}" + (f" | 네이버 응답: {net_errors[-3:]}" if net_errors else ""))
        return f"업로드 실패: {e}"
    finally:
        page.remove_listener("response", _on_response)
        page.remove_listener("requestfailed", _on_request_failed)

    await asyncio.sleep(2)

    try:
        # 최종 등록 (2단계)
        await page.locator("button:has-text('등록'),.GnbBntRight__green,.btn_register").first.click()
        await page.wait_for_url(lambda u: "/articles/write" not in u, timeout=30_000)
        return None
    except Exception as e:
        logger.error(f"2단계 등록 실패: {e}")
        return f"등록 실패: {e}"


async def _set_progress(redis, job_id: str, progress: list) -> None:
    """Redis에 개별 영상 진행률 저장 (TTL 1시간)"""
    if not redis or not job_id:
        return
    try:
        await redis.set(
            f"upload_progress:{job_id}",
            json.dumps(progress, ensure_ascii=False),
            ex=3600,
        )
    except Exception as e:
        logger.warning(f"Failed to set progress in Redis: {e}")


async def upload_all_videos(
    session_id: int,
    db: AsyncSession,
    *,
    redis=None,
    job_id: Optional[str] = None,
    videos: Optional[List[dict]] = None,
) -> List[dict]:
    """전체 비디오 업로드 (페이지 1개 재사용 + 순차 업로드, 직접 업로드 영상만)"""
    session = await db.get(Session, session_id)
    if not session:
        raise ValueError(f"Session {session_id} not found")
    cohort = await db.get(Cohort, session.cohort_id)
    cohort_label = cohort.name if cohort else "기수 미상"

    storage = await _get_naver_storage_state(db)
    # DB 는 여기까지만 읽는다. 트랜잭션을 연 채 업로드(수십 분)를 돌면 Postgres 가
    # idle_in_transaction_session_timeout(5분)으로 연결을 끊고, 끝에서 정리하다 작업 전체가 실패로 찍혔다.
    await db.commit()

    if not videos:
        logger.warning(f"No videos provided for session {session_id}")
        return []
    video_items = sorted(videos, key=lambda v: (v.get("group") or 0, v.get("order", 9999)))

    total = len(video_items)
    MAX_UPLOAD_RETRIES = 2

    # 초기 progress
    progress_list = []
    for f in video_items:
        name = f.get("name", f.get("id", "unknown"))
        progress_list.append({
            "file": name,
            "presenter": f.get("presenter", name),
            "order": f.get("order", 9999),
            "status": "pending",
            "error": None,
            "started_at": None,
        })
    await _set_progress(redis, job_id, progress_list)

    results = []

    # 중단 시그널 + browser 참조 (즉시 중단용)
    abort_event = asyncio.Event()
    browser_ref: list = [None]  # mutable container for browser reference

    async def poll_cancel():
        """Redis cancel 플래그를 2초마다 체크 — 감지 시 browser 즉시 종료"""
        while not abort_event.is_set():
            try:
                if redis:
                    flag = await redis.get(f"cancel_upload:{session_id}")
                    if flag:
                        abort_event.set()
                        logger.info("사용자 요청으로 업로드 즉시 중단")
                        await redis.delete(f"cancel_upload:{session_id}")
                        # browser 즉시 종료 → 진행 중인 Playwright에 exception 발생
                        if browser_ref[0]:
                            try:
                                await browser_ref[0].close()
                            except Exception:
                                pass
                        return
            except Exception:
                pass
            await asyncio.sleep(2)

    cancel_poller = asyncio.create_task(poll_cancel())

    # 파일별 메타 미리 계산 + 크기 정보 (모든 영상은 local_path)
    file_metas = []
    for i, video_item in enumerate(video_items):
        raw_name = video_item.get("name", video_item.get("id", "unknown"))
        local_path = video_item.get("local_path")
        size_mb = None
        if local_path and os.path.exists(local_path):
            try:
                size_mb = round(os.path.getsize(local_path) / (1024 * 1024), 1)
            except OSError:
                size_mb = None
        file_metas.append({"raw_name": raw_name, "local_path": local_path, "size_mb": size_mb})
        progress_list[i]["size_mb"] = size_mb

    async with async_playwright() as p:
        browser = await p.chromium.launch(headless=True)
        browser_ref[0] = browser  # cancel poller가 즉시 종료할 수 있도록 참조 저장
        pw_ctx = await browser.new_context(storage_state=storage)
        await pw_ctx.add_init_script(
            "Object.defineProperty(navigator,'webdriver',{get:()=>undefined})"
        )

        page = await pw_ctx.new_page()

        for idx, video_item in enumerate(video_items):
            raw_name = file_metas[idx]["raw_name"]
            local_path = file_metas[idx]["local_path"]
            presenter = video_item.get("presenter", raw_name)

            order = video_item.get("order", 9999)
            cafe_title = video_item.get("cafe_title")
            if not cafe_title:
                group = video_item.get("group")
                if group is not None:
                    order_suffix = f"({group}분반 {order}번째)" if order != 9999 else f"({group}분반)"
                else:
                    order_suffix = f"({order}번째)" if order != 9999 else ""
                cafe_title = f"연합UP {cohort_label} {session.week_num}주차 발표-[{session.title}]-{presenter}{order_suffix}"

            # 중단 체크
            if abort_event.is_set():
                progress_list[idx]["status"] = "cancelled"
                await _set_progress(redis, job_id, progress_list)
                results.append({"file": raw_name, "title": cafe_title, "success": False, "error": "중단"})
                continue

            logger.info(f"[{idx+1}/{total}] 처리 시작: {raw_name} -> {cafe_title}")

            try:
                if not local_path or not os.path.exists(local_path):
                    raise FileNotFoundError(f"local_path 없음 또는 파일 없음: {local_path}")

                # 네이버 제한(1GB·60분) 초과는 올려봐야 실패 — 재시도 없이 바로 사유를 남긴다
                limit_err = naver_limit_error(
                    os.path.getsize(local_path), await asyncio.to_thread(_probe_duration, local_path)
                )
                if limit_err:
                    raise ValueError(limit_err)

                # 업로드 시작
                progress_list[idx]["status"] = "uploading"
                progress_list[idx]["started_at"] = datetime.now(timezone.utc).isoformat()
                await _set_progress(redis, job_id, progress_list)

                ok = False
                fail_reason = None
                for attempt in range(1, MAX_UPLOAD_RETRIES + 1):
                    fail_reason = await _upload_single(page, local_path, cafe_title)
                    ok = fail_reason is None
                    if ok:
                        break
                    if attempt < MAX_UPLOAD_RETRIES:
                        logger.warning(
                            f"[{idx+1}/{total}] {raw_name} 업로드 실패 "
                            f"(시도 {attempt}/{MAX_UPLOAD_RETRIES}), 재시도..."
                        )
                        # page를 닫고 새로 생성 (잔여 상태 완전 초기화)
                        try:
                            await page.close()
                        except Exception:
                            pass
                        page = await pw_ctx.new_page()
                        await asyncio.sleep(3)

                if ok:
                    progress_list[idx]["status"] = "done"
                else:
                    progress_list[idx]["status"] = "failed"
                    progress_list[idx]["error"] = f"{fail_reason} ({MAX_UPLOAD_RETRIES}회 시도)"
                await _set_progress(redis, job_id, progress_list)

                results.append({"file": raw_name, "title": cafe_title, "success": ok})
                logger.info(f"[{idx+1}/{total}] {raw_name}: {'성공' if ok else '실패'}")

                if ok:
                    await asyncio.sleep(10)  # rate limit 방지

            except NaverSessionExpiredError:
                abort_event.set()
                logger.error("네이버 세션 만료 — 남은 영상 업로드 중단")
                progress_list[idx]["status"] = "failed"
                progress_list[idx]["error"] = "세션 만료"
                await _set_progress(redis, job_id, progress_list)
                results.append({"file": raw_name, "title": cafe_title, "success": False, "error": "세션 만료"})

            except Exception as e:
                logger.error(f"[{idx+1}/{total}] {raw_name} 처리 실패: {e}", exc_info=True)
                progress_list[idx]["status"] = "failed"
                progress_list[idx]["error"] = str(e)
                await _set_progress(redis, job_id, progress_list)
                results.append({"file": raw_name, "title": cafe_title, "success": False, "error": str(e)})

        # browser가 cancel poller에 의해 이미 close되었을 수 있음
        if browser.is_connected():
            await browser.close()

    # 정리
    cancel_poller.cancel()

    # 남은 pending → cancelled
    if abort_event.is_set():
        for p in progress_list:
            if p["status"] == "pending":
                p["status"] = "cancelled"

    # 결과 요약
    success_count = sum(1 for r in results if r["success"])
    fail_count = sum(1 for r in results if not r["success"])
    cancelled_count = sum(1 for p in progress_list if p["status"] == "cancelled")
    logger.info(
        f"영상 업로드 완료: 총 {total}개 중 성공 {success_count}개, "
        f"실패 {fail_count}개, 취소 {cancelled_count}개"
    )

    if redis:
        try:
            await redis.set(
                f"upload_result:{session_id}",
                json.dumps(progress_list, ensure_ascii=False),
                ex=86400,
            )

            if job_id:
                if fail_count == 0 and cancelled_count == 0:
                    await redis.delete(f"upload_progress:{job_id}")
                else:
                    failed_items = [p for p in progress_list if p["status"] in ("failed", "cancelled")]
                    logger.warning(
                        f"미완료 영상 목록:\n"
                        + "\n".join(f"  - {p['file']}: {p.get('error') or p['status']}" for p in failed_items)
                    )
                    await redis.set(
                        f"upload_progress:{job_id}",
                        json.dumps(progress_list, ensure_ascii=False),
                        ex=86400,
                    )
                await redis.delete(f"active_upload_task:{session_id}")
        except Exception:
            pass

    return results
