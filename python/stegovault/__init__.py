"""StegoVault — authenticated, keyed LSB-matching steganography (format v2).

See docs/FORMAT.md for the normative byte-level specification.
"""

from .analysis import analyze, diff_heatmap
from .errors import StegoError
from .payload import Payload
from .stealth import EmbedResult, capacity, embed, extract, payload_size
from .watermark import WatermarkError, watermark_detect, watermark_embed

__version__ = "2.0.0"

__all__ = [
    "EmbedResult",
    "Payload",
    "StegoError",
    "WatermarkError",
    "__version__",
    "analyze",
    "capacity",
    "diff_heatmap",
    "embed",
    "extract",
    "payload_size",
    "watermark_detect",
    "watermark_embed",
]
