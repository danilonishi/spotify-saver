from threading import Event
import asyncio
import xml.etree.ElementTree as ET
from pathlib import Path

from spotifysaver.config.setting_environment import Config
from spotifysaver.api.config import APIConfig
from spotifysaver.api.services.video_download_service import VideoDownloadService
from yt_dlp.utils import DownloadCancelled


def test_video_format_selector_requires_video_and_audio_in_combined_fallback():
    for video_format in ("mp4", "mkv", "webm"):
        service = VideoDownloadService(video_format=video_format)
        assert service._format_selector().endswith(
            "/best[vcodec!=none][acodec!=none]"
        )

    limited_service = VideoDownloadService(
        video_format="mp4",
        video_resolution=720,
    )
    assert limited_service._format_selector().endswith(
        "/best[height<=720][vcodec!=none][acodec!=none]"
    )


def test_video_download_does_not_resume_stale_partial_files():
    service = VideoDownloadService()

    assert service._ydl_opts("video.%(ext)s")["continuedl"] is False


def test_video_download_options_use_the_shared_bandwidth_cap(monkeypatch):
    monkeypatch.setattr(APIConfig, "MAX_CONCURRENT_DOWNLOADS", 3)
    monkeypatch.setattr(APIConfig, "BANDWIDTH_LIMIT_MIB_PER_SECOND", 6)

    options = VideoDownloadService()._ydl_opts("video.%(ext)s")

    assert options["ratelimit"] == 2 * 1024 * 1024


def test_video_download_uses_cookies_only_when_configured(monkeypatch):
    service = VideoDownloadService()
    monkeypatch.setattr(Config, "YTDLP_COOKIES_PATH", None)

    assert service._ydl_opts("video.%(ext)s")["cookiefile"] is None

    cookie_path = Path("/config/cookies.txt")
    monkeypatch.setattr(Config, "YTDLP_COOKIES_PATH", cookie_path)
    assert service._ydl_opts("video.%(ext)s")["cookiefile"] == str(cookie_path)


def test_video_url_with_playlist_context_resolves_as_one_video(monkeypatch):
    url = "https://www.youtube.com/watch?v=video-id&list=playlist-id&index=1"
    observed_options = {}
    video_info = {
        "id": "video-id",
        "title": "Sample Video",
        "webpage_url": "https://www.youtube.com/watch?v=video-id",
    }

    class FakeYoutubeDL:
        def __init__(self, options):
            observed_options.update(options)

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

        def extract_info(self, requested_url, download):
            assert requested_url == url
            assert download is False
            return video_info

    monkeypatch.setattr(
        "spotifysaver.api.services.video_download_service.yt_dlp.YoutubeDL",
        FakeYoutubeDL,
    )

    collection, entries = VideoDownloadService()._resolve_entries(url)

    assert collection == ""
    assert entries == [video_info]
    assert observed_options["noplaylist"] is True


def test_remove_partial_downloads_only_removes_matching_video_parts(tmp_path):
    channel_dir = tmp_path / "channel"
    channel_dir.mkdir()
    partial_files = [
        channel_dir / "Sample Video.f308.webm.part",
        channel_dir / "Sample Video.en.srt.part",
    ]
    for path in partial_files:
        path.touch()
    completed_file = channel_dir / "Sample Video.mp4"
    unrelated_partial = channel_dir / "Another Video.f308.webm.part"
    completed_file.touch()
    unrelated_partial.touch()

    VideoDownloadService._remove_partial_downloads(channel_dir, "Sample Video")

    assert all(not path.exists() for path in partial_files)
    assert completed_file.exists()
    assert unrelated_partial.exists()


def test_video_cancellation_hook_uses_yt_dlp_cancel_signal():
    cancellation_event = Event()
    service = VideoDownloadService()
    options = {}
    service.cancellation_event = cancellation_event
    service._cancel_hook(options)
    cancellation_event.set()

    try:
        options["progress_hooks"][0]({})
    except DownloadCancelled:
        pass
    else:
        raise AssertionError("Expected yt-dlp's dedicated cancellation exception")


def test_video_playlist_reports_entries_to_queue_callback(monkeypatch, tmp_path):
    entries = [
        {
            "id": "video-1",
            "title": "First Video",
            "webpage_url": "https://www.youtube.com/watch?v=video-1",
            "channel": "Sample Channel",
            "channel_url": "https://www.youtube.com/@sample",
            "duration": 91,
        },
        {
            "id": "video-2",
            "title": "Second Video",
            "webpage_url": "https://www.youtube.com/watch?v=video-2",
            "channel": "Sample Channel",
            "channel_url": "https://www.youtube.com/@sample",
            "duration": 123,
        },
    ]
    queue_tracks = []

    class FakeYoutubeDL:
        def __init__(self, options):
            self.options = options

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

        def download(self, urls):
            assert len(urls) == 1
            output_path = Path(self.options["outtmpl"].replace("%(ext)s", "mp4"))
            output_path.touch()

    service = VideoDownloadService(output_dir=str(tmp_path))
    monkeypatch.setattr(
        service,
        "_resolve_entries",
        lambda _url: ("Sample Playlist", entries),
    )
    monkeypatch.setattr(service, "_save_channel_cover", lambda *_args: None)
    monkeypatch.setattr(
        "spotifysaver.api.services.video_download_service.yt_dlp.YoutubeDL",
        FakeYoutubeDL,
    )

    result = asyncio.run(
        service.download_from_url(
            "https://www.youtube.com/playlist?list=playlist-id",
            tracks_callback=queue_tracks.extend,
        )
    )

    assert result["completed_tracks"] == 2
    assert queue_tracks == [
        {
            "name": "First Video",
            "artists": ["Sample Channel"],
            "album_name": "Sample Playlist",
            "duration": 91,
            "number": 1,
            "uri": "https://www.youtube.com/watch?v=video-1",
        },
        {
            "name": "Second Video",
            "artists": ["Sample Channel"],
            "album_name": "Sample Playlist",
            "duration": 123,
            "number": 2,
            "uri": "https://www.youtube.com/watch?v=video-2",
        },
    ]


def test_video_download_writes_description_to_jellyfin_nfo(monkeypatch, tmp_path):
    description = "A description with <tags> & special characters."
    entry = {
        "id": "video-id",
        "title": "Sample Video",
        "webpage_url": "https://www.youtube.com/watch?v=video-id",
        "channel": "Sample Channel",
        "channel_url": "https://www.youtube.com/@sample",
        "description": "",
    }

    class FakeYoutubeDL:
        def __init__(self, options):
            self.options = options

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

        def download(self, urls):
            assert urls == [entry["webpage_url"]]
            assert not (tmp_path / "Sample Channel" / "Sample Video.f308.webm.part").exists()
            for hook in self.options.get("progress_hooks", []):
                hook({"info_dict": {"description": description}})
            video_path = Path(self.options["outtmpl"].replace("%(ext)s", "mp4"))
            video_path.touch()

    service = VideoDownloadService(output_dir=str(tmp_path))
    channel_dir = tmp_path / "Sample Channel"
    channel_dir.mkdir()
    (channel_dir / "Sample Video.f308.webm.part").touch()
    monkeypatch.setattr(service, "_resolve_entries", lambda _url: ("", [entry]))
    monkeypatch.setattr(service, "_save_channel_cover", lambda *_args: None)
    monkeypatch.setattr(
        "spotifysaver.api.services.video_download_service.yt_dlp.YoutubeDL",
        FakeYoutubeDL,
    )

    result = service._download_sync(entry["webpage_url"], None, None, None)

    assert result["completed_tracks"] == 1
    nfo_path = tmp_path / "Sample Channel" / "Sample Video.nfo"
    root = ET.parse(nfo_path).getroot()
    assert root.tag == "movie"
    assert root.findtext("title") == "Sample Video"
    assert root.findtext("plot") == description
    assert root.findtext("url") == entry["webpage_url"]


def test_video_download_fetches_missing_description_for_nfo(monkeypatch, tmp_path):
    description = "Description fetched separately."
    entry = {
        "id": "video-id",
        "title": "Sample Video",
        "webpage_url": "https://www.youtube.com/watch?v=video-id",
        "channel": "Sample Channel",
        "channel_url": "https://www.youtube.com/@sample",
        "description": "",
    }
    metadata_requests = []

    class FakeYoutubeDL:
        def __init__(self, options):
            self.options = options

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

        def extract_info(self, _url, download):
            assert download is False
            metadata_requests.append(_url)
            return {**entry, "description": description}

        def download(self, urls):
            video_path = Path(self.options["outtmpl"].replace("%(ext)s", "mp4"))
            video_path.touch()

    service = VideoDownloadService(output_dir=str(tmp_path))
    monkeypatch.setattr(service, "_resolve_entries", lambda _url: ("", [entry]))
    monkeypatch.setattr(service, "_save_channel_cover", lambda *_args: None)
    monkeypatch.setattr(
        "spotifysaver.api.services.video_download_service.yt_dlp.YoutubeDL",
        FakeYoutubeDL,
    )

    result = service._download_sync(entry["webpage_url"], None, None, None)

    assert result["completed_tracks"] == 1
    assert metadata_requests == [entry["webpage_url"]]
    root = ET.parse(tmp_path / "Sample Channel" / "Sample Video.nfo").getroot()
    assert root.findtext("plot") == description
