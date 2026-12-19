"""Command-line interface: ``stegovault hide | reveal | capacity``.

Passwords are never accepted as command-line argument values (they would end up
in shell history and process listings). Sources, in order:

1. ``--password-stdin``: first line of stdin is the password; in deniable mode
   the second line is the decoy password.
2. Environment ``STEGOVAULT_PASSWORD`` (and ``STEGOVAULT_DECOY_PASSWORD``).
3. An interactive ``getpass`` prompt (with confirmation when hiding).
"""

from __future__ import annotations

import argparse
import getpass
import mimetypes
import os
import re
import sys
from pathlib import Path

from . import __version__
from .errors import StegoError
from .image import load_rgba, save_png
from .payload import Payload
from .stealth import capacity, embed, extract

ENV_PASSWORD = "STEGOVAULT_PASSWORD"
ENV_DECOY_PASSWORD = "STEGOVAULT_DECOY_PASSWORD"
MIN_PASSWORD_CHARS = 8
_COMMON = {
    "password", "password1", "12345678", "123456789", "1234567890", "qwertyuiop",
    "iloveyou", "11111111", "00000000", "abcdefgh", "letmein1", "sunshine",
    "princess", "football", "baseball", "welcome1", "passw0rd", "trustno1",
}  # fmt: skip
_WIN_RESERVED = re.compile(r"^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$", re.IGNORECASE)


class CliError(Exception):
    pass


# ---------------------------------------------------------------- passwords


class _Passwords:
    def __init__(self, from_stdin: bool) -> None:
        self._lines: list[str] | None = None
        if from_stdin:
            data = sys.stdin.buffer.read().decode("utf-8")
            self._lines = [ln.rstrip("\r") for ln in data.split("\n")]

    def get(self, index: int, env: str, prompt: str, confirm: bool) -> str:
        if self._lines is not None:
            if index >= len(self._lines) or not self._lines[index]:
                raise CliError(f"--password-stdin: expected password on line {index + 1}")
            return self._lines[index]
        if os.environ.get(env):
            return os.environ[env]
        if not sys.stdin.isatty():
            raise CliError(f"no password: use --password-stdin, set {env}, or run interactively")
        pw = getpass.getpass(prompt)
        if confirm and getpass.getpass("Repeat to confirm: ") != pw:
            raise CliError("passwords do not match")
        return pw


def check_password_strength(pw: str) -> None:
    """Block trivially weak passwords (the web app has a fuller zxcvbn-style meter)."""
    if len(pw) < MIN_PASSWORD_CHARS or pw.lower() in _COMMON or len(set(pw)) < 4:
        raise StegoError(
            "WEAK_PASSWORD",
            f"password is too weak: use at least {MIN_PASSWORD_CHARS} characters, "
            "ideally a passphrase of 4+ random words (override with --allow-weak)",
        )


# ---------------------------------------------------------------- helpers


def sanitize_filename(name: str) -> str:
    """Make an embedded file name safe to create in a directory."""
    name = name.replace("\\", "/").split("/")[-1]
    name = "".join(ch for ch in name if ch.isprintable() and ch not in '<>:"|?*')
    name = name.strip(" .")
    if _WIN_RESERVED.match(name):
        name = "_" + name
    while len(name.encode("utf-8")) > 200:
        name = name[:-1]
    return name or "revealed.bin"


def _write_new(path: Path, data: bytes, force: bool) -> None:
    if path.exists() and not force:
        raise CliError(f"{path} exists; use --force to overwrite")
    with open(path, "wb" if force else "xb") as f:
        f.write(data)


def _read_payload(message: str | None, file: str | None, mime: str | None) -> Payload:
    if file is not None:
        p = Path(file)
        data = p.read_bytes()
        guessed = mime or mimetypes.guess_type(p.name)[0] or "application/octet-stream"
        return Payload.from_file(p.name, guessed, data)
    return Payload.from_text(message or "")


# ---------------------------------------------------------------- commands


def cmd_hide(args: argparse.Namespace) -> int:
    if args.message_file is not None:
        text = Path(args.message_file).read_text(encoding="utf-8")
        payload = Payload.from_text(text)
    else:
        payload = _read_payload(args.message, args.file, args.mime)
    decoy_payload = None
    if args.decoy_message is not None or args.decoy_file is not None:
        decoy_payload = _read_payload(args.decoy_message, args.decoy_file, None)

    out = Path(args.output)
    if out.exists() and not args.force:
        raise CliError(f"{out} exists; use --force to overwrite")
    cover = load_rgba(args.cover)

    pws = _Passwords(args.password_stdin)
    password = pws.get(0, ENV_PASSWORD, "Password: ", confirm=True)
    if not args.allow_weak:
        check_password_strength(password)
    decoy = None
    if decoy_payload is not None:
        d_pw = pws.get(1, ENV_DECOY_PASSWORD, "Decoy password: ", confirm=True)
        if not args.allow_weak:
            check_password_strength(d_pw)
        decoy = (d_pw, decoy_payload)

    res = embed(cover, password, payload, decoy=decoy, compress=args.compress)
    save_png(res.image, out)
    psnr = "inf" if res.psnr == float("inf") else f"{res.psnr:.2f} dB"
    print(
        f"wrote {out}  bits={res.bits_written}  changed={res.changed_slots}  "
        f"fill={100 * res.fill:.3f}%  psnr={psnr}",
        file=sys.stderr,
    )
    return 0


def cmd_reveal(args: argparse.Namespace) -> int:
    img = load_rgba(args.image)
    password = _Passwords(args.password_stdin).get(0, ENV_PASSWORD, "Password: ", confirm=False)
    payload = extract(img, password)
    if payload.kind == "text":
        text = payload.text or ""
        if args.out:
            _write_new(Path(args.out), text.encode("utf-8"), args.force)
            print(f"wrote text to {args.out}", file=sys.stderr)
        else:
            sys.stdout.buffer.write(text.encode("utf-8"))
            if not text.endswith("\n"):
                sys.stdout.buffer.write(b"\n")
            sys.stdout.flush()
        return 0
    safe = sanitize_filename(payload.name or "")
    if args.out:
        target = Path(args.out)
        if target.is_dir():
            target = target / safe
    else:
        target = Path(safe)
    _write_new(target, payload.data, args.force)
    print(
        f"wrote file {target} ({len(payload.data)} bytes, {payload.mime}); "
        f"embedded name: {payload.name!r}",
        file=sys.stderr,
    )
    return 0


def cmd_capacity(args: argparse.Namespace) -> int:
    if args.size:
        m = re.fullmatch(r"(\d+)[xX](\d+)", args.size)
        if not m:
            raise CliError("--size must look like 1920x1080")
        w, h = int(m.group(1)), int(m.group(2))
    elif args.image:
        img = load_rgba(args.image)
        h, w = img.shape[:2]
    else:
        raise CliError("give an IMAGE or --size WxH")
    print(capacity(w, h, deniable=args.deniable))
    return 0


# ---------------------------------------------------------------- parser


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        prog="stegovault",
        description="Hide an encrypted message in an image (StegoVault format v2).",
    )
    p.add_argument("--version", action="version", version=f"stegovault {__version__}")
    sub = p.add_subparsers(dest="command", required=True)

    h = sub.add_parser("hide", help="hide a message or file in an image")
    h.add_argument("cover", help="cover image (PNG, BMP, WebP, JPEG, ...)")
    h.add_argument("-o", "--output", required=True, help="output PNG path")
    src = h.add_mutually_exclusive_group(required=True)
    src.add_argument("-m", "--message", help="text message")
    src.add_argument("--message-file", help="read the text message from a UTF-8 file")
    src.add_argument("-f", "--file", help="hide this file (name and type are kept)")
    h.add_argument("--mime", help="MIME type for --file (default: guessed)")
    dec = h.add_mutually_exclusive_group()
    dec.add_argument("--decoy-message", help="deniable mode: decoy text for a second password")
    dec.add_argument("--decoy-file", help="deniable mode: decoy file for a second password")
    h.add_argument("--compress", choices=("auto", "never"), default="auto")
    h.add_argument("--password-stdin", action="store_true",
                   help="read password (and decoy password) from stdin lines")  # fmt: skip
    h.add_argument("--allow-weak", action="store_true", help="skip the weak-password check")
    h.add_argument("--force", action="store_true", help="overwrite the output file")
    h.set_defaults(func=cmd_hide)

    r = sub.add_parser("reveal", help="reveal the message hidden under a password")
    r.add_argument("image")
    r.add_argument("--out", help="write the message/file here (file or directory)")
    r.add_argument("--password-stdin", action="store_true", help="read password from stdin")
    r.add_argument("--force", action="store_true", help="overwrite an existing file")
    r.set_defaults(func=cmd_reveal)

    c = sub.add_parser("capacity", help="maximum payload bytes for an image")
    c.add_argument("image", nargs="?")
    c.add_argument("--size", help="WxH instead of an image")
    c.add_argument("--deniable", action="store_true", help="per-message capacity, deniable mode")
    c.set_defaults(func=cmd_capacity)
    return p


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    try:
        return args.func(args)
    except StegoError as e:
        print(f"stegovault: {e.code}: {e}", file=sys.stderr)
        return 1
    except (CliError, OSError, UnicodeDecodeError) as e:
        print(f"stegovault: {e}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
