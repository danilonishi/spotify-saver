import asyncio
import sqlite3
from types import SimpleNamespace

import pytest
from fastapi import HTTPException, Response
from starlette.requests import Request

from spotifysaver.api.config import APIConfig
from spotifysaver.api.routers import youtube_cookies
from spotifysaver.api.services.security_store import SecurityStore
from spotifysaver.config import Config


def _request(body: bytes, app=None) -> Request:
    async def receive():
        return {"type": "http.request", "body": body, "more_body": False}

    return Request(
        {
            "type": "http",
            "asgi": {"version": "3.0"},
            "http_version": "1.1",
            "method": "PUT",
            "scheme": "http",
            "path": "/api/v1/youtube/cookies",
            "raw_path": b"/api/v1/youtube/cookies",
            "query_string": b"",
            "headers": [],
            "server": ("testserver", 8000),
            "client": ("testclient", 50000),
            "app": app,
        },
        receive,
    )


def test_upload_youtube_cookies_saves_private_netscape_file(monkeypatch, tmp_path):
    database_path = tmp_path / "settings" / "security.sqlite3"
    monkeypatch.setattr(APIConfig, "get_security_db_path", lambda: str(database_path))
    monkeypatch.setattr(Config, "YTDLP_COOKIES_PATH", None)
    content = (
        b"# Netscape HTTP Cookie File\n"
        b".youtube.com\tTRUE\t/\tTRUE\t0\tSID\tsecret\n"
        b"#HttpOnly_.youtube.com\tTRUE\t/\tTRUE\t0\tHSID\thttp-only-secret\n"
    )

    result = asyncio.run(youtube_cookies.save_youtube_cookies(_request(content)))

    cookie_path = database_path.parent / "cookies.txt"
    assert result == {"configured": True, "uploaded": True}
    assert cookie_path.read_bytes() == content
    assert cookie_path.stat().st_mode & 0o777 == 0o600
    assert Config.YTDLP_COOKIES_PATH == str(cookie_path)


def test_initialize_uploaded_cookies_restores_persisted_file(
    monkeypatch, tmp_path
):
    database_path = tmp_path / "settings" / "security.sqlite3"
    monkeypatch.setattr(APIConfig, "get_security_db_path", lambda: str(database_path))
    cookie_path = database_path.parent / "cookies.txt"
    cookie_path.parent.mkdir(parents=True)
    cookie_path.write_text("# Netscape HTTP Cookie File\n", encoding="utf-8")
    monkeypatch.setattr(youtube_cookies, "ENV_COOKIES_PATH", None)
    monkeypatch.setattr(Config, "YTDLP_COOKIES_PATH", None)

    youtube_cookies.initialize_uploaded_cookies()

    assert Config.YTDLP_COOKIES_PATH == str(cookie_path)
    assert youtube_cookies._cookie_status() == {
        "configured": True,
        "uploaded": True,
    }


@pytest.mark.parametrize("body", [b"", b"not a cookie file", b"\xff"])
def test_upload_youtube_cookies_rejects_invalid_file(body, tmp_path, monkeypatch):
    monkeypatch.setattr(
        APIConfig, "get_security_db_path", lambda: str(tmp_path / "security.sqlite3")
    )
    with pytest.raises(HTTPException):
        asyncio.run(youtube_cookies.save_youtube_cookies(_request(body)))


def test_extension_token_is_generated_once_stored_hashed_and_revocable(tmp_path):
    store = SecurityStore(str(tmp_path / "security.sqlite3"))
    store.initialize()
    app = SimpleNamespace(state=SimpleNamespace(security_store=store))
    request = _request(b"", app)

    assert asyncio.run(
        youtube_cookies.get_youtube_cookie_extension_token_status(request)
    ) == {"configured": False}
    result = asyncio.run(
        youtube_cookies.create_youtube_cookie_extension_token(request, Response())
    )
    token = result["token"]
    assert store.is_valid_youtube_cookie_extension_token(token)
    assert asyncio.run(
        youtube_cookies.get_youtube_cookie_extension_token_status(request)
    ) == {"configured": True}

    with sqlite3.connect(store.database_path) as connection:
        stored_hash = connection.execute(
            "SELECT token_hash FROM youtube_cookie_extension_tokens WHERE id = 1"
        ).fetchone()[0]
    assert stored_hash != token

    asyncio.run(youtube_cookies.revoke_youtube_cookie_extension_token(request))
    assert not store.is_valid_youtube_cookie_extension_token(token)
