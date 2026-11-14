import re
from typing import Callable, Optional

from spotifysaver.spotlog.logger import get_logger

_ANSI_ESCAPE = re.compile(r"\x1B(?:\[[0-?]*[ -/]*[@-~]|\][^\x07]*(?:\x07|\x1B\\))")


def strip_ansi_codes(message: object) -> str:
    return _ANSI_ESCAPE.sub("", str(message))


class SDLogger:
    def __init__(
        self, error_callback: Optional[Callable[[str], None]] = None
    ):
        self.logger = get_logger("SpotifyDownloader")
        self.error_callback = error_callback

    def debug(self, msg):
        self.logger.debug(f"[SpotifyDownloader] {strip_ansi_codes(msg)}")

    def info(self, msg):
        self.logger.info(f"[SpotifyDownloader] {strip_ansi_codes(msg)}")

    def warning(self, msg):
        self.logger.warning(f"[SpotifyDownloader] {strip_ansi_codes(msg)}")

    def error(self, msg):
        clean_message = strip_ansi_codes(msg)
        self.logger.error(f"[SpotifyDownloader] {clean_message}")
        if self.error_callback:
            self.error_callback(clean_message)