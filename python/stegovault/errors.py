"""Error type shared by every StegoVault operation (codes match docs/API.md)."""

from __future__ import annotations

from typing import Literal

StegoErrorCode = Literal[
    "NO_MESSAGE",
    "TOO_LARGE",
    "IMAGE_TOO_LARGE",
    "IMAGE_TOO_SMALL",
    "BAD_INPUT",
    "WEAK_PASSWORD",
    "SAME_PASSWORD",
    "UNSUPPORTED_FORMAT",
]

_DEFAULT_MESSAGES: dict[str, str] = {
    "NO_MESSAGE": "no message for this password",
    "TOO_LARGE": "payload does not fit in this image",
    "IMAGE_TOO_LARGE": "image is larger than 50 megapixels",
    "IMAGE_TOO_SMALL": "image must be at least 16x16 pixels",
    "BAD_INPUT": "invalid input",
    "WEAK_PASSWORD": "password is too weak",
    "SAME_PASSWORD": "the real and decoy passwords must differ",
    "UNSUPPORTED_FORMAT": "unsupported image format",
}


class StegoError(Exception):
    """A StegoVault failure with a stable machine-readable ``code``.

    ``NO_MESSAGE`` never carries detail: a wrong password, an image without a
    message and a tampered image are indistinguishable by design.
    """

    def __init__(self, code: StegoErrorCode, message: str | None = None) -> None:
        if code == "NO_MESSAGE":
            message = None  # never leak which step failed
        self.code: StegoErrorCode = code
        super().__init__(message or _DEFAULT_MESSAGES.get(code, code))

    def __repr__(self) -> str:
        return f"StegoError({self.code!r})"
