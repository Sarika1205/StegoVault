"""StegoVault — authenticated, keyed LSB-matching steganography (format v2).

See docs/FORMAT.md for the normative byte-level specification.
"""

from .errors import StegoError
from .payload import Payload
from .stealth import EmbedResult, capacity, embed, extract, payload_size

__version__ = "2.0.0"

__all__ = [
    "EmbedResult",
    "Payload",
    "StegoError",
    "__version__",
    "capacity",
    "embed",
    "extract",
    "payload_size",
]
