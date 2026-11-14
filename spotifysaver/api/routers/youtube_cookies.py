"""Manage the server-side YouTube cookies file used by yt-dlp."""

from pathlib import Path

from fastapi import APIRouter, HTTPException, Request, Response
from starlette.concurrency import run_in_threadpool

from ...config import Config
from ..config import APIConfig

router = APIRouter()
MAX_COOKIE_FILE_BYTES = 5 * 1024 * 1024
ENV_COOKIES_PATH = Config.YTDLP_COOKIES_PATH


def _managed_cookie_path() -> Path:
    return Path(APIConfig.get_security_db_path()).expanduser().parent / "cookies.txt"


def _cookie_status() -> dict[str, bool]:
    path = Path(Config.YTDLP_COOKIES_PATH).expanduser() if Config.YTDLP_COOKIES_PATH else None
    managed_path = _managed_cookie_path()
    return {
        "configured": bool(path and path.is_file()),
        "uploaded": bool(path and path.resolve() == managed_path.resolve() and path.is_file()),
    }


def initialize_uploaded_cookies() -> None:
    """Restore the persisted uploaded cookie path after a server restart."""
    path = _managed_cookie_path()
    Config.YTDLP_COOKIES_PATH = str(path) if path.is_file() else ENV_COOKIES_PATH


@router.get("/youtube/cookies")
async def get_youtube_cookies_status():
    """Report whether a usable cookies file is configured without exposing its path."""
    return _cookie_status()


def _security_store(request: Request):
    store = getattr(request.app.state, "security_store", None)
    if store is None:
        raise HTTPException(status_code=503, detail="Authentication is unavailable")
    return store


@router.get("/youtube/cookies/extension-token")
async def get_youtube_cookie_extension_token_status(request: Request):
    return {
        "configured": _security_store(request).has_youtube_cookie_extension_token()
    }


@router.post("/youtube/cookies/extension-token")
async def create_youtube_cookie_extension_token(
    request: Request, response: Response
):
    response.headers["Cache-Control"] = "no-store"
    token = _security_store(request).create_youtube_cookie_extension_token()
    return {"token": token}


@router.delete("/youtube/cookies/extension-token")
async def revoke_youtube_cookie_extension_token(request: Request):
    _security_store(request).revoke_youtube_cookie_extension_token()
    return {"configured": False}


@router.put("/youtube/cookies")
async def save_youtube_cookies(request: Request):
    """Save an exported Netscape-format cookies file for future yt-dlp downloads."""
    body = await request.body()
    if not body or len(body) > MAX_COOKIE_FILE_BYTES:
        raise HTTPException(status_code=400, detail="Choose a non-empty cookies file under 5 MB")
    try:
        content = body.decode("utf-8-sig")
    except UnicodeDecodeError as error:
        raise HTTPException(status_code=400, detail="Cookies file must be UTF-8 text") from error
    if not any(
        line.startswith("# Netscape HTTP Cookie File")
        or line.startswith("# HTTP Cookie File")
        for line in content.splitlines()
    ):
        raise HTTPException(
            status_code=400,
            detail="Invalid cookies file. Export cookies in Netscape format.",
        )

    path = _managed_cookie_path()

    def write_cookie_file():
        path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        path.write_text(content, encoding="utf-8")
        path.chmod(0o600)

    await run_in_threadpool(write_cookie_file)
    Config.YTDLP_COOKIES_PATH = str(path)
    return _cookie_status()


@router.delete("/youtube/cookies")
async def remove_youtube_cookies():
    """Remove uploaded cookies and fall back to any environment-configured file."""
    path = _managed_cookie_path()
    if path.exists():
        await run_in_threadpool(path.unlink)
    Config.YTDLP_COOKIES_PATH = ENV_COOKIES_PATH
    return _cookie_status()
