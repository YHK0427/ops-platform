"""영상 압축 서비스 — Intel iGPU 하드웨어 가속 (VAAPI) 우선, libx264 fallback.

방침:
- 1순위: h264_vaapi — HW 디코드 + HW 인코드. Rate control: CQP, QP 28.
  이 서버 드라이버(low_power)는 CQP 만 지원 → 비트레이트 상한(VBR)을 못 건다.
  QP 22 일 때 노이즈 많은 폰 영상(HEVC 28Mbps)은 압축본이 원본보다 커졌다(2026-11-29 세션 39).
- 2순위 fallback: libx264 CRF 23 — VAAPI 실패 시 (device 없음, driver 이슈 등)
- 1080p 다운스케일: 입력이 1080p 초과면 긴 변을 1920px로 축소(업스케일 안 함).
  네이버 카페 영상엔 4K 불필요 — 출력 크기·인코딩 부하 동시 감소.
- 30fps 상한: 발표 영상에 60fps 불필요. 30 미만 원본은 그대로(프레임 복제 안 함).
- 오디오는 128k AAC 재인코딩, +faststart: moov atom 앞으로(웹 스트리밍 빠름)
- 압축 전 원본은 _originals/ 에 하드링크로 남긴다 — 화질이 나쁘면 되돌릴 수 있게.

GPU VPP(scale_vaapi) 미가용 환경 대응:
  iHD 드라이버에서 VideoProc 엔트리포인트가 없어 scale_vaapi 사용 불가.
  대신 hwdownload → CPU(스케일+nv12 변환) → hwupload. 디코드·인코드는 GPU 유지.
"""
from __future__ import annotations

import asyncio
import logging
import os
import shutil
import subprocess

logger = logging.getLogger(__name__)

# 이 크기(MB) 초과 파일만 압축 시도
COMPRESS_THRESHOLD_MB = 300

# VAAPI 품질 파라미터 (CQP 모드)
# 낮을수록 고화질·대용량. 28 + 30fps: 12분 발표 영상 기준 120~400MB, 슬라이드 글씨 선명(2026-11-29 확인).
VAAPI_QP = 28
VAAPI_DEVICE = "/dev/dri/renderD128"

# libx264 fallback CRF
LIBX264_CRF = 23

# 네이버 카페 영상 1개 상한 (모바일 편집기 infraConfig.video.maxVideoUploadSize, 2026-11-29 확인)
NAVER_VIDEO_MAX_BYTES = 1073741824  # 1GB
# 1차 압축 결과가 상한을 넘으면 한 단계 더 낮은 화질로 원본에서 다시 압축.
# QP 32 는 QP 28 의 절반 이하 용량(세션 39 의 59번 30초: 21MB → 7.6MB).
VAAPI_QP_STRONG = 32
LIBX264_CRF_STRONG = 28

# 다운스케일 — 긴 변 기준 상한(px). 초과 시 비율 유지하며 축소, 미만이면 그대로.
# scale 필터 표현식: 1920×1920 박스에 decrease-fit → 가로/세로 영상 모두 안전.
DOWNSCALE_VF = (
    "scale=w='min(1920,iw)':h='min(1920,ih)'"
    ":force_original_aspect_ratio=decrease:force_divisible_by=2"
)
# 30fps 상한 — source_fps 는 ffmpeg 7.x. 24fps 원본은 24 유지(배포 서버 7.1 에서 확인).
FPS_CAP_VF = "fps=fps='min(source_fps,30)'"
VIDEO_VF = f"{FPS_CAP_VF},{DOWNSCALE_VF}"

# 압축 대기 표시 — 락 대기로 미뤄진 압축은 .compressed.tmp 가 아직 없어서
# '압축 중'으로 안 보였고, 그 사이 네이버 업로드가 원본(2.4GB)을 올리려 했다.
# 큐에 넣는 순간 켜고, 압축 태스크가 끝나면(성공·실패·스킵) 끈다.
PENDING_TTL = 7200


def pending_key(path: str) -> str:
    return f"compress:pending:{path}"


async def enqueue_compress(pool, *, session_id: int, member_id: int, path: str) -> None:
    """압축 큐잉은 반드시 이걸로 — 대기 표시를 같이 켠다."""
    await pool.set(pending_key(path), "1", ex=PENDING_TTL)
    await pool.enqueue_job("task_compress_video", session_id=session_id, member_id=member_id, path=path)


async def is_compressing(pool, path: str) -> bool:
    """압축 진행 중(.compressed.tmp) 또는 큐 대기 중."""
    if os.path.isfile(path + ".compressed.tmp"):
        return True
    if not pool:
        return False
    try:
        return bool(await pool.exists(pending_key(path)))
    except Exception:
        return False


def originals_path(path: str) -> str:
    """/app/files/video/session_39/58_x.mp4 → /app/files/video/_originals/session_39/58_x.mp4"""
    session_dir = os.path.dirname(path)
    return os.path.join(os.path.dirname(session_dir), "_originals", os.path.basename(session_dir), os.path.basename(path))


def _keep_original(path: str) -> None:
    # ponytail: 원본이 계속 쌓인다(주 ~15GB, 디스크 670GB 여유) — 차면 오래된 세션부터 지우는 정리 추가.
    dst = originals_path(path)
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    if os.path.exists(dst):
        os.remove(dst)  # 같은 이름 재업로드 — 최신 원본으로 교체
    try:
        os.link(path, dst)  # 같은 볼륨이라 복사 없이 즉시. 이후 os.replace 로 path 만 새 파일을 가리킨다
    except OSError:
        shutil.copy2(path, dst)  # 하드링크 안 되는 파일시스템(dev 의 Windows 바인드 마운트 등)


def is_ffmpeg_available() -> bool:
    return shutil.which("ffmpeg") is not None


def is_vaapi_available() -> bool:
    """VAAPI device 가 실제로 존재하고 읽기 가능한지."""
    return os.path.exists(VAAPI_DEVICE) and os.access(VAAPI_DEVICE, os.R_OK | os.W_OK)


def _run_ffmpeg_vaapi(src: str, dst: str, qp: int = VAAPI_QP) -> None:
    """Intel VAAPI 하드웨어 인코딩 — HW 디코드 + HW 인코드 (CQP 모드).

    GPU VPP(VideoProc) 미가용이라 스케일·픽셀포맷 변환만 CPU 경유:
      HW 디코드 → (자동 RAM 다운로드) → CPU(다운스케일+nv12) → hwupload → HW 인코드.

    중요: '-hwaccel_output_format vaapi' 와 수동 'hwdownload' 필터를 쓰지 않는다.
      그 조합은 8비트 입력(디코드 표면 nv12)에 'format=p010le' 를 강제하면
      stride 오독으로 화면 절반이 깨진다(왼쪽 쏠림+초록). 대신 '-hwaccel vaapi'
      만 주면 ffmpeg 가 디코드 프레임을 알맞은 SW 포맷으로 자동 다운로드하므로
      8/10비트 입력 모두 안전하다. (배포 서버 8비트 h264·10비트 HEVC 둘 다 검증)
    """
    cmd = [
        "ffmpeg", "-y",
        # HW 디코드 — hwaccel_output_format 미지정 → 프레임 자동 RAM 다운로드.
        "-hwaccel", "vaapi",
        "-hwaccel_device", VAAPI_DEVICE,
        # hwupload(인코더 입력)용 디바이스.
        "-init_hw_device", f"vaapi=va:{VAAPI_DEVICE}",
        "-filter_hw_device", "va",
        "-i", src,
        "-vf", f"{VIDEO_VF},format=nv12,hwupload",
        # GPU 인코더가 LP(VDEnc) 엔트리포인트만 살아있어 -low_power 1 필수.
        "-c:v", "h264_vaapi",
        "-low_power", "1",
        "-rc_mode", "CQP",
        "-qp", str(qp),
        "-c:a", "aac",
        "-b:a", "128k",
        "-movflags", "+faststart",
        "-f", "mp4",
        "-loglevel", "error",
        dst,
    ]
    subprocess.run(cmd, check=True, capture_output=True, text=True)


def _run_ffmpeg_libx264(src: str, dst: str, crf: int = LIBX264_CRF) -> None:
    """CPU H.264 (libx264) 인코딩 — VAAPI fallback. 다운스케일 + 코어 제한."""
    cmd = [
        "ffmpeg", "-y",
        "-i", src,
        "-vf", VIDEO_VF,
        "-c:v", "libx264",
        "-preset", "medium",
        "-crf", str(crf),
        "-threads", "2",  # 서버 CPU 여유 확보 (최대 2코어만 사용)
        "-c:a", "aac",
        "-b:a", "128k",
        "-movflags", "+faststart",
        "-f", "mp4",
        "-loglevel", "error",
        dst,
    ]
    subprocess.run(cmd, check=True, capture_output=True, text=True)


async def compress_in_place(path: str) -> tuple[int, int, str]:
    """파일을 in-place 압축.
    반환: (원본 바이트, 압축 후 바이트, 사용 인코더). 압축이 오히려 커지면 원본 유지.
    중단 시 .compressed.tmp 는 삭제, 원본은 무손실.
    1차 결과가 네이버 상한(1GB)을 넘으면 원본에서 한 번 더 강하게(QP 32) 압축한다.
    """
    if not is_ffmpeg_available():
        raise RuntimeError("ffmpeg 가 설치되어 있지 않습니다")

    original_size = await asyncio.to_thread(os.path.getsize, path)
    tmp_dst = path + ".compressed.tmp"

    encoder_used = await _encode(path, tmp_dst, VAAPI_QP, LIBX264_CRF)
    new_size = await asyncio.to_thread(os.path.getsize, tmp_dst)

    if new_size > NAVER_VIDEO_MAX_BYTES:
        logger.info(
            f"compress_strong path={path} first={new_size // (1024 * 1024)}MB > 1GB — "
            f"QP {VAAPI_QP_STRONG} 로 재압축"
        )
        await asyncio.to_thread(os.remove, tmp_dst)
        encoder_used = await _encode(path, tmp_dst, VAAPI_QP_STRONG, LIBX264_CRF_STRONG)
        new_size = await asyncio.to_thread(os.path.getsize, tmp_dst)

    # 압축 결과가 원본보다 크거나 같으면 원본 유지
    if new_size >= original_size:
        logger.info(f"compress_skipped path={path} original={original_size} compressed={new_size} (크기 이득 없음)")
        await asyncio.to_thread(os.remove, tmp_dst)
        return original_size, original_size, encoder_used

    # 원본 보관 → 교체 (atomic rename). 보관 실패하면 교체하지 않는다(원본을 잃느니 압축을 버린다).
    try:
        await asyncio.to_thread(_keep_original, path)
    except OSError as e:
        await asyncio.to_thread(os.remove, tmp_dst)
        raise RuntimeError(f"원본 보관 실패 — 압축본 폐기, 원본 유지: {e}")
    await asyncio.to_thread(os.replace, tmp_dst, path)
    return original_size, new_size, encoder_used


async def _encode(path: str, tmp_dst: str, qp: int, crf: int) -> str:
    """path → tmp_dst 인코딩. VAAPI 우선, 실패하면 libx264. 반환: 사용 인코더. 실패 시 tmp 정리 후 RuntimeError."""
    encoder_used = "libx264"
    if is_vaapi_available():
        try:
            await asyncio.to_thread(_run_ffmpeg_vaapi, path, tmp_dst, qp)
            encoder_used = "h264_vaapi"
        except subprocess.CalledProcessError as e:
            err_text = (e.stderr or "")[:500]
            logger.warning(f"VAAPI 인코딩 실패 — libx264 fallback 시도: {err_text}")
            # tmp 정리 후 libx264 재시도
            try:
                await asyncio.to_thread(os.remove, tmp_dst)
            except OSError:
                pass
            try:
                await asyncio.to_thread(_run_ffmpeg_libx264, path, tmp_dst, crf)
            except subprocess.CalledProcessError as e2:
                try:
                    await asyncio.to_thread(os.remove, tmp_dst)
                except OSError:
                    pass
                raise RuntimeError(f"ffmpeg 실패 (VAAPI+libx264 모두): {e2.stderr or e2}")
    else:
        # VAAPI device 없음 → libx264 로 직행
        logger.info("VAAPI device 없음 — libx264 사용")
        try:
            await asyncio.to_thread(_run_ffmpeg_libx264, path, tmp_dst, crf)
        except subprocess.CalledProcessError as e:
            try:
                await asyncio.to_thread(os.remove, tmp_dst)
            except OSError:
                pass
            raise RuntimeError(f"ffmpeg 실패: {e.stderr or e}")
    return encoder_used


def cleanup_stale_tmp_files(video_dir: str) -> int:
    """Worker 시작 시 좀비 .compressed.tmp 정리.
    워커가 중간에 죽었을 때 남는 파일. 반환: 삭제된 파일 수."""
    if not os.path.isdir(video_dir):
        return 0
    removed = 0
    for root, _, files in os.walk(video_dir):
        for fname in files:
            if fname.endswith(".compressed.tmp"):
                try:
                    os.remove(os.path.join(root, fname))
                    removed += 1
                except OSError:
                    pass
    return removed
