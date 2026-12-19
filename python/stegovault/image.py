"""Image I/O with Pillow (FORMAT.md §3).

* No colour management: ICC profiles and gamma chunks are ignored; raw sample
  values are used.
* Dimensions are checked from the header, before pixel data is decoded.
* 16-bit samples are reduced to 8 bits by taking the high byte (``v >> 8``).
* Output PNGs carry no ancillary chunks; RGB when every alpha is 255.
"""

from __future__ import annotations

import io
import os
import warnings
from typing import BinaryIO

import numpy as np
from PIL import Image

from .errors import StegoError
from .layout import MAX_PIXELS, validate_dimensions

# Pillow warns above MAX_IMAGE_PIXELS and refuses above twice that; we also check
# explicitly (and earlier) in load_rgba.
Image.MAX_IMAGE_PIXELS = MAX_PIXELS

ACCEPTED_FORMATS = ("PNG", "BMP", "WEBP", "GIF", "TIFF", "JPEG")
MAX_FILE_BYTES = 512 * 1024 * 1024

Source = str | os.PathLike | bytes | bytearray | BinaryIO


def _open(source: Source) -> Image.Image:
    if isinstance(source, (bytes, bytearray)):
        if len(source) > MAX_FILE_BYTES:
            raise StegoError("IMAGE_TOO_LARGE")
        source = io.BytesIO(bytes(source))
    elif isinstance(source, (str, os.PathLike)):
        if os.path.getsize(source) > MAX_FILE_BYTES:
            raise StegoError("IMAGE_TOO_LARGE")
    try:
        with warnings.catch_warnings():
            # Over MAX_IMAGE_PIXELS Pillow only warns; we treat it as a hard error.
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            return Image.open(source, formats=ACCEPTED_FORMATS)
    except (Image.DecompressionBombError, Image.DecompressionBombWarning):
        raise StegoError("IMAGE_TOO_LARGE") from None
    except (OSError, ValueError, SyntaxError):
        raise StegoError("UNSUPPORTED_FORMAT") from None


def load_rgba(source: Source) -> np.ndarray:
    """Decode an image to a (H, W, 4) uint8 RGBA array.

    Raises ``IMAGE_TOO_SMALL`` / ``IMAGE_TOO_LARGE`` from the header alone, and
    ``UNSUPPORTED_FORMAT`` for undecodable or unsupported data.
    """
    im = _open(source)
    with im:
        w, h = im.size
        validate_dimensions(w, h)  # before any pixel data is decoded
        try:
            im.seek(0)
            im.load()
            mode = im.mode
            if mode == "RGBA":
                arr = np.asarray(im, dtype=np.uint8)
            elif mode in ("I;16", "I;16B", "I;16L", "I"):
                grey = np.asarray(im).astype(np.int64)
                if grey.min() < 0 or grey.max() > 0xFFFF:
                    raise StegoError("UNSUPPORTED_FORMAT")
                g8 = (grey >> 8).astype(np.uint8)
                arr = np.dstack([g8, g8, g8, np.full_like(g8, 255)])
            elif mode == "F":
                raise StegoError("UNSUPPORTED_FORMAT")
            else:
                arr = np.asarray(im.convert("RGBA"), dtype=np.uint8)
        except Image.DecompressionBombError:
            raise StegoError("IMAGE_TOO_LARGE") from None
        except (OSError, ValueError, SyntaxError, EOFError):
            raise StegoError("UNSUPPORTED_FORMAT") from None
    if arr.shape != (h, w, 4):
        raise StegoError("UNSUPPORTED_FORMAT")
    return np.ascontiguousarray(arr)


def encode_png(img: np.ndarray) -> bytes:
    """PNG bytes with no ancillary chunks; RGB when fully opaque."""
    if img.dtype != np.uint8 or img.ndim != 3 or img.shape[2] != 4:
        raise StegoError("BAD_INPUT", "image must be a uint8 array of shape (H, W, 4)")
    if np.all(img[..., 3] == 255):
        out = Image.fromarray(np.ascontiguousarray(img[..., :3]))
    else:
        out = Image.fromarray(np.ascontiguousarray(img))
    buf = io.BytesIO()
    out.save(buf, format="PNG", optimize=False, compress_level=9)
    return buf.getvalue()


def save_png(img: np.ndarray, path: str | os.PathLike) -> None:
    data = encode_png(img)
    with open(path, "wb") as f:
        f.write(data)
