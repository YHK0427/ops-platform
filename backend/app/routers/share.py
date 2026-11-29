"""공유 링크 랜딩 — 카카오톡·인스타 등에 붙여넣었을 때 미리보기가 뜨게 한다.

왜 서버가 HTML 을 내려줘야 하나:
프론트는 Vite SPA 라 index.html 이 고정이고 제목·설명은 React 가 나중에 채운다.
그런데 카카오톡·슬랙·페이스북의 미리보기 크롤러는 **자바스크립트를 실행하지 않는다.**
그래서 링크를 공유하면 전부 "UnivPT Ops" 하나로만 보인다. 이 라우터가 크롤러에게는
Open Graph 태그가 박힌 HTML 을, 사람에게는 원래 가던 화면으로 보내는 스크립트를 준다.

왜 서명이 붙나:
/go/announcement/12 는 숫자만 바꾸면 되는 주소라, 미리보기를 그냥 열어두면 누구나
공지 제목을 순서대로 긁어갈 수 있다. 동아리 공지엔 사람 이름과 징계 내용이 들어간다.
그래서 공유 버튼이 만든 링크(서명 포함)에만 제목을 보여주고, 서명이 없거나 틀리면
일반적인 문구만 보여준다. 서명은 앱 비밀키로 만든 HMAC 이라 별도 저장이 필요 없다.

본문 발췌는 넣지 않는다. 제목까지가 '어디로 가는 링크인지' 알려주는 최소한이고,
본문은 로그인한 사람만 볼 내용이다.
"""
import hashlib
import hmac
import html

from fastapi import APIRouter, Depends, Request, Response
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.deps import get_db
from app.models import Announcement, ScoringRound, Survey

router = APIRouter(prefix="/go", tags=["share"])

_SITE_NAME = "UnivPT Ops"
_GENERIC_TITLE = "UnivPT 동아리 알림"
_GENERIC_DESC = "동아리 운영 시스템입니다. 로그인 후 확인하세요."


def sign(ann_id: int) -> str:
    """공유 링크에 붙일 짧은 서명. 저장할 게 없도록 앱 비밀키로 만든다."""
    mac = hmac.new(settings.JWT_SECRET_KEY.encode(), f"ann:{ann_id}".encode(), hashlib.sha256)
    return mac.hexdigest()[:12]


def _verify(ann_id: int, sig: str | None) -> bool:
    # compare_digest — 앞자리부터 맞춰보는 식의 추측(타이밍 공격)을 막는다
    return bool(sig) and hmac.compare_digest(sign(ann_id), sig)


def _page(title: str, desc: str, url: str) -> str:
    t, d = html.escape(title), html.escape(desc)
    # 스크립트를 본문에 직접 쓰지 않는다. nginx 가 붙이는 CSP 가 script-src 'self' 라
    # 인라인 스크립트는 실행되지 않는다(카카오톡 인앱 브라우저에서 "이동 중입니다…"
    # 화면에 멈춰 있던 원인). 같은 출처 파일로 빼면 CSP 를 건드리지 않고 통과한다.
    return f"""<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<title>{t}</title>
<meta name="robots" content="noindex, nofollow">
<meta property="og:type" content="article">
<meta property="og:site_name" content="{_SITE_NAME}">
<meta property="og:title" content="{t}">
<meta property="og:description" content="{d}">
<meta property="og:url" content="{html.escape(url)}">
<meta property="og:image" content="/icons/icon-512.png">
<meta name="twitter:card" content="summary">
<meta name="twitter:title" content="{t}">
<meta name="twitter:description" content="{d}">
<style>body{{font-family:system-ui,sans-serif;display:grid;place-items:center;height:100vh;margin:0;color:#475569}}</style>
</head>
<body>
<p id="msg">이동 중입니다…</p>
<noscript><a href="/login">계속하려면 여기를 누르세요</a></noscript>
<script src="/go/redirect.js"></script>
</body>
</html>"""


# 스크립트가 자체적으로 주소에서 id 를 읽는다 — 페이지마다 값을 심을 필요가 없어
# 캐시도 잘 되고, 인라인 없이 CSP 를 통과한다.
#
# 카카오톡 인앱 브라우저를 특별히 다룬다. 인앱 브라우저는 저장소가 따로라 로그인
# 상태가 없다. 그대로 두면 링크를 눌러도 매번 로그인 화면이 뜨고, PWA 를 깔아둬도
# 그쪽으로 넘어가지 않는다(WebView 라 OS 의 링크 연결을 안 거친다).
# 안드로이드는 intent:// 로 기본 브라우저를 띄울 수 있다. iOS 는 방법이 없어
# "다른 브라우저로 열기"를 안내한다.
# 안드로이드에서 링크를 설치된 PWA 로 열리게 하는 건 /.well-known/assetlinks.json 이
# 담당한다(frontend/public/.well-known, 설명은 docs/android-pwa-links.md).
# 여기서 패키지를 직접 지정하지 않는 이유도 그 문서에 적어뒀다.
_REDIRECT_JS = """(function () {
  var ua = navigator.userAgent || "";
  var isKakao = /KAKAOTALK/i.test(ua);
  var inApp = isKakao || /NAVER\\(inapp|Instagram|FBAN|FBAV|Line\\//i.test(ua);
  var isAndroid = /Android/i.test(ua);
  var isIOS = /iPhone|iPad|iPod/i.test(ua);
  var msg = document.getElementById("msg");
  function show(h) { if (msg) msg.innerHTML = h; }

  // 앱이 떠서 이 화면을 벗어났는지. 벗어났으면 다음 단계를 쏘지 않는다.
  // visibilitychange 만 보면 일부 인앱 브라우저에서 신호가 안 와 다음 단계가
  // 덧쏴지고, 결국 브라우저가 한 번 더 열린다. blur/pagehide 도 같이 본다.
  var left = false;
  function markLeft() { left = true; }
  document.addEventListener("visibilitychange", function () {
    if (document.hidden) markLeft();
  });
  window.addEventListener("blur", markLeft);
  window.addEventListener("pagehide", markLeft);

  // ── 인앱 브라우저 처리 ──────────────────────────────────────────────
  // 인앱 브라우저는 저장소가 따로라 로그인 정보가 없다. 그래서 여기서
  // "기수원이냐 운영진이냐"를 판단하면 **항상 비로그인으로 보여** 로그인 화면으로
  // 보내버린다(탈출에 성공해도 공지가 아니라 로그인 화면이 열리던 원인).
  // 판단하지 말고 지금 주소를 그대로 넘긴다 — 세션이 있는 진짜 브라우저에서
  // 이 스크립트가 다시 돌면서 알아서 제자리를 찾아간다.
  if (inApp) {
    var here = location.href;

    if (isAndroid) {
      // 인앱 브라우저를 빠져나간다. 패키지는 지정하지 않는다.
      //
      // 전에는 PWA 패키지(org.chromium.webapk....)를 직접 지정했는데 두 가지로 실패했다.
      // 1) 안드로이드 11 부터 앱은 선언하지 않은 다른 패키지를 볼 수 없다. 카카오톡이
      //    그 패키지를 못 보므로 "설치되지 않음"으로 처리된다.
      // 2) 그 상태에서 fallback 이 없으면 안드로이드는 그 패키지를 받으러
      //    플레이스토어를 연다 — 스토어에 없는 앱이라 "항목을 찾을 수 없습니다"가 떴다.
      //
      // 대신 /.well-known/assetlinks.json 을 올려뒀다. 그러면 안드로이드가 설치된
      // PWA 를 이 주소의 '검증된 처리기'로 인정해서, 아래처럼 평범한 https 주소만
      // 넘겨도 알아서 PWA 를 띄운다. PWA 가 없으면 기본 브라우저로 간다.
      // (검증은 앱 설치·업데이트 시점에 일어난다. 이미 깔아둔 사람은 PWA 를 다시
      //  설치해야 바로 반영된다.)
      var intent = "intent://" + location.host + location.pathname + location.search
        + "#Intent;scheme=" + location.protocol.replace(":", "")
        + ";action=android.intent.action.VIEW"
        + ";category=android.intent.category.BROWSABLE"
        + ";S.browser_fallback_url=" + encodeURIComponent(here)
        + ";end";
      location.href = intent;
    } else if (isIOS) {
      // x-safari-https 는 https 일 때만 의미가 있다. http 에서 치환하면 문자열이
      // 그대로라 같은 주소로 다시 이동 → 스크립트가 또 돌며 무한 새로고침이 된다.
      var safari = location.protocol === "https:"
        ? here.replace(/^https:/, "x-safari-https:") : null;

      if (isKakao) {
        // 카카오톡이 직접 처리하는 네이티브 스킴. WebView 가 아니라 카톡 앱이 받아서
        // 기본 브라우저를 띄운다. 문서화돼 있진 않지만 현재 동작한다.
        location.href = "kakaotalk://web/openExternal?url=" + encodeURIComponent(here);
        // 안 먹으면 애플 비공식 스킴으로 한 번 더(iOS 16 에선 안 통한다).
        if (safari) setTimeout(function () { if (!left) location.href = safari; }, 1200);
      } else if (safari) {
        setTimeout(function () { if (!left) location.href = safari; }, 100);
      }
    }

    setTimeout(function () {
      if (left) return;
      var tip = isIOS
        ? '<br><br><span style="font-size:13px;color:#94a3b8">'
          + '로그인 화면이 계속 나오면 아래 <b>공유 버튼</b>을 눌러 <b>Safari로 열기</b>를 '
          + '선택해 주세요</span>'
        : "";
      show('<a href="' + here + '">눌러서 계속하기</a>' + tip);
    }, 2600);
    return;
  }

  // ── 일반 브라우저 ───────────────────────────────────────────────────
  // 여기는 로그인 정보가 있는 곳이라 목적지를 판단해도 된다.
  var m = location.pathname.match(/\\/go\\/announcement\\/(\\d+)/);
  var id = m ? m[1] : "";
  var to = "/login";
  var f = location.pathname.match(/^\\/f\\/[^\\/]+/);  // 설문 링크는 로그인 여부와 무관하게 그대로
  try {
    if (localStorage.getItem("member_access_token")) to = "/member/announcements/" + id;
    else if (localStorage.getItem("ops_access_token")) to = "/announcements";
  } catch (e) {}
  if (f) to = f[0];

  if (to !== location.pathname) location.replace(to);
  setTimeout(function () {
    if (!left) show('<a href="' + to + '">계속하려면 여기를 누르세요</a>');
  }, 1200);
})();
"""


@router.get("/redirect.js", include_in_schema=False)
async def redirect_js():
    return Response(
        content=_REDIRECT_JS,
        media_type="application/javascript; charset=utf-8",
        # 짧게 잡는다. 길게 두면 고친 뒤에도 폰에 옛 파일이 남아 그만큼 옛 동작을 한다
        # (크롬 강제로 열리던 버전이 폰에 1시간 남아 있었다).
        headers={"Cache-Control": "public, max-age=60"},
    )


@router.get("/announcement/{ann_id}")
async def announcement_landing(
    ann_id: int,
    response: Response,
    s: str | None = None,
    db: AsyncSession = Depends(get_db),
):
    title, desc = _GENERIC_TITLE, _GENERIC_DESC

    if _verify(ann_id, s):
        ann = await db.get(Announcement, ann_id)
        # 특정 멤버 지정 공지는 제목 자체가 민감할 수 있어 미리보기에서 제외한다.
        if ann and ann.target != "select":
            title = ann.title
            kind = "자료" if getattr(ann, "kind", "notice") == "resource" else "공지"
            author = f" · {ann.created_by}" if ann.created_by else ""
            desc = f"UnivPT {kind}{author} — 눌러서 확인하세요."

    body = _page(title, desc, f"/go/announcement/{ann_id}")
    return Response(
        content=body,
        media_type="text/html; charset=utf-8",
        headers={
            # 검색엔진에 잡히지 않게. 내부 동아리 도구라 노출될 이유가 없다.
            "X-Robots-Tag": "noindex, nofollow",
            # 미리보기 크롤러가 잠깐 캐시해도 되지만, 제목이 바뀌면 곧 반영되게 짧게.
            "Cache-Control": "public, max-age=300",
        },
    )


# ── 크롤러 전용 미리보기 ─────────────────────────────────────────────────────
# /s/{token} 같은 주소는 React 가 그리는 화면이라 통째로 서버에 넘기면 폼이 안 뜬다.
# 그래서 nginx 가 '미리보기 크롤러'일 때만 이리로 보낸다(사람은 그대로 SPA 로 간다).
# 덕분에 공유되는 모든 주소가 한 곳에서 제목을 갖는다.

def _preview_page(title: str, desc: str, path: str, escape: bool = False) -> str:
    """크롤러만 받는 페이지. 사람이 어쩌다 열어도 원래 주소로 보내준다."""
    t, d, p = html.escape(title), html.escape(desc), html.escape(path)
    # 카카오톡 인앱 브라우저도 크롤러 UA 로 잡혀 이 페이지를 받는다. 링크만 있으면 제자리를 맴돌므로
    # (설문 /f/ 링크) redirect.js 를 실어 인앱 탈출을 시킨다. 크롤러는 JS 를 안 돌려 영향 없다.
    body = ('<p id="msg">이동 중입니다…</p><script src="/go/redirect.js"></script>' if escape
            else f'<a href="{p}">{t}</a>')
    return f"""<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<title>{t}</title>
<meta name="robots" content="noindex, nofollow">
<meta property="og:type" content="website">
<meta property="og:site_name" content="{_SITE_NAME}">
<meta property="og:title" content="{t}">
<meta property="og:description" content="{d}">
<meta property="og:url" content="{p}">
<meta property="og:image" content="/icons/icon-512.png">
<meta name="twitter:card" content="summary">
<meta name="twitter:title" content="{t}">
<meta name="twitter:description" content="{d}">
</head>
<body>{body}</body>
</html>"""


async def _describe(path: str, db: AsyncSession) -> tuple[str, str]:
    """주소를 보고 미리보기에 쓸 (제목, 설명)을 고른다.

    심사 채점 링크는 토큰 자체가 열쇠다 — 링크를 가진 사람은 이미 들어올 수 있으므로,
    행사 이름을 보여줘도 링크 이상으로 새어나가는 게 없다. 오히려 "무슨 채점인지"가
    보여야 받은 사람이 스팸으로 오해하지 않는다.
    로그인이 필요한 내부 화면들은 전부 일반 문구로 둔다.
    """
    parts = [x for x in path.split("?")[0].split("/") if x]

    if len(parts) >= 2 and parts[0] == "s":
        token = parts[1]
        rnd = (await db.execute(
            select(ScoringRound).where(ScoringRound.public_token == token)
        )).scalar_one_or_none()
        if rnd:
            if len(parts) >= 3 and parts[2] == "feedback":
                return (f"{rnd.name} — 팀별 피드백",
                        "로그인 없이 이름만 입력하면 됩니다. 눌러서 작성하세요.")
            return (f"{rnd.name} — 채점",
                    "로그인 없이 이름만 입력하면 됩니다. 눌러서 참여하세요.")
        return ("채점 링크", "링크가 만료되었거나 잘못된 주소입니다.")

    if len(parts) >= 2 and parts[0] == "f":
        sv = (await db.execute(select(Survey).where(
            Survey.public_token == parts[1], Survey.deleted_at.is_(None),
            Survey.status.in_(("OPEN", "PAUSED", "CLOSED"))))).scalar_one_or_none()
        if sv:
            return (f"{sv.title} — 설문", "눌러서 설문에 참여하세요.")
        return ("설문 링크", "링크가 만료되었거나 잘못된 주소입니다.")

    if parts[:1] == ["login"] or not parts:
        return (_SITE_NAME, "동아리 운영 시스템입니다.")

    return (_GENERIC_TITLE, _GENERIC_DESC)


@router.get("/__preview", include_in_schema=False)
async def crawler_preview(
    request: Request,
    path: str = "/",
    db: AsyncSession = Depends(get_db),
):
    title, desc = await _describe(path, db)
    return Response(
        content=_preview_page(title, desc, path, escape=path.split("?")[0].startswith("/f/")),
        media_type="text/html; charset=utf-8",
        headers={"X-Robots-Tag": "noindex, nofollow", "Cache-Control": "public, max-age=300"},
    )
