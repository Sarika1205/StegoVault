"""Command-line interface: ``stegovault hide | reveal | capacity | analyze | watermark``.

Passwords are never accepted as command-line argument values (they would end up
in shell history and process listings). Sources, in order:

1. ``--password-stdin``: first line of stdin is the password; in deniable mode
   the second line is the decoy password.
2. Environment ``STEGOVAULT_PASSWORD`` (and ``STEGOVAULT_DECOY_PASSWORD``).
3. An interactive ``getpass`` prompt (with confirmation when hiding).

Watermark keys follow the same rules (``--key-stdin``, ``STEGOVAULT_WATERMARK_KEY``,
``getpass``).
"""

from __future__ import annotations

import argparse
import getpass
import json
import mimetypes
import os
import re
import sys
from pathlib import Path

from . import __version__
from .analysis import analyze
from .errors import StegoError
from .image import load_rgba, save_png
from .payload import Payload, safe_filename
from .stealth import capacity, embed, extract
from .watermark import WatermarkError, watermark_detect, watermark_embed

ENV_PASSWORD = "STEGOVAULT_PASSWORD"  # noqa: S105 (env var name)
ENV_DECOY_PASSWORD = "STEGOVAULT_DECOY_PASSWORD"  # noqa: S105
ENV_WATERMARK_KEY = "STEGOVAULT_WATERMARK_KEY"
MAX_ID_BYTES = 8
MIN_PASSWORD_CHARS = 8
_COMMON = {
    "password", "password1", "12345678", "123456789", "1234567890", "qwertyuiop",
    "iloveyou", "11111111", "00000000", "abcdefgh", "letmein1", "sunshine",
    "princess", "football", "baseball", "welcome1", "passw0rd", "trustno1",
}  # fmt: skip


class CliError(Exception):
    pass


# ---------------------------------------------------------------- passwords


class _Passwords:
    def __init__(
        self, from_stdin: bool, flag: str = "--password-stdin", what: str = "password"
    ) -> None:
        self._flag, self._what = flag, what
        self._lines: list[str] | None = None
        if from_stdin:
            data = sys.stdin.buffer.read().decode("utf-8")
            self._lines = [ln.rstrip("\r") for ln in data.split("\n")]

    def get(self, index: int, env: str, prompt: str, confirm: bool) -> str:
        if self._lines is not None:
            if index >= len(self._lines) or not self._lines[index]:
                raise CliError(f"{self._flag}: expected {self._what} on line {index + 1}")
            return self._lines[index]
        if os.environ.get(env):
            return os.environ[env]
        if not sys.stdin.isatty():
            raise CliError(f"no {self._what}: use {self._flag}, set {env}, or run interactively")
        pw = getpass.getpass(prompt)
        if confirm and getpass.getpass("Repeat to confirm: ") != pw:
            raise CliError(f"{self._what}s do not match")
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


def sanitize_filename(name: str | None) -> str:
    """Untrusted embedded file name -> one safe path component (see payload.safe_filename)."""
    return safe_filename(name)


_TERMINAL_UNSAFE = re.compile(r"[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]")


def terminal_safe(text: str) -> str:
    """Neutralise escape sequences / bidi overrides before printing untrusted text to a TTY."""
    return _TERMINAL_UNSAFE.sub("\ufffd", text)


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
            if sys.stdout.isatty():
                text = terminal_safe(text)
            sys.stdout.buffer.write(text.encode("utf-8"))
            if not text.endswith("\n"):
                sys.stdout.buffer.write(b"\n")
            sys.stdout.flush()
        return 0
    # The embedded name is attacker-controlled: it only ever becomes one path
    # component inside the --out directory (default: the current directory).
    safe = sanitize_filename(payload.name)
    out = Path(args.out) if args.out else Path.cwd()
    target = out / safe if out.is_dir() else out
    if out.is_dir() and target.resolve().parent != out.resolve():
        raise CliError("refusing to write outside the output directory")
    _write_new(target, payload.data, args.force)
    print(
        f"wrote file {target} ({len(payload.data)} bytes, type {payload.mime!r}); "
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
    print(capacity(w, h))
    return 0


def verdict(report: dict) -> str:
    """Plain-English summary of an ``analyze`` report."""
    chi, rs = report["chi_square"]["suspicious"], report["rs"]["suspicious"]
    if chi and rs:
        return "likely contains LSB-embedded data (both chi-square and RS tests flag it)"
    if chi or rs:
        which = "chi-square" if chi else "RS"
        return f"possibly modified: the {which} test flags it, the other does not"
    return "no sign of LSB embedding (keyed LSB matching at low fill is not expected to show)"


def cmd_analyze(args: argparse.Namespace) -> int:
    report = analyze(load_rgba(args.image))
    report["verdict"] = verdict(report)
    if args.json:
        print(json.dumps(report, indent=2))
        return 0
    chi, rs = report["chi_square"], report["rs"]
    flag = {True: "  [suspicious]", False: ""}
    print(f"chi-square p   {chi['p_value']:.4f}{flag[chi['suspicious']]}")
    print(f"RS rate        {rs['estimated_rate']:.4f}{flag[rs['suspicious']]}")
    print(f"LSB entropy    {report['lsb_entropy']:.4f} bits/LSB")
    print(f"verdict        {report['verdict']}")
    return 0


def parse_id(id_hex: str | None, id_text: str | None) -> bytes:
    if id_hex is not None:
        try:
            ident = bytes.fromhex(id_hex)
        except ValueError:
            raise CliError("--id-hex must be hex digits, e.g. 0a1b2c") from None
    else:
        ident = (id_text or "").encode("utf-8")
    if not 1 <= len(ident) <= MAX_ID_BYTES:
        raise CliError(f"id must be 1..{MAX_ID_BYTES} bytes (got {len(ident)})")
    return ident


def _watermark_key(args: argparse.Namespace, confirm: bool) -> str:
    return _Passwords(args.key_stdin, "--key-stdin", "key").get(
        0, ENV_WATERMARK_KEY, "Watermark key: ", confirm=confirm
    )


def cmd_watermark_embed(args: argparse.Namespace) -> int:
    ident = parse_id(args.id_hex, args.id_text)
    out = Path(args.output)
    if out.exists() and not args.force:
        raise CliError(f"{out} exists; use --force to overwrite")
    img = load_rgba(args.image)
    key = _watermark_key(args, confirm=True)
    res = watermark_embed(img, key, ident, strength=args.strength)
    save_png(res.image, out)
    note = "" if res.verified else "  WARNING: not verified, the mark may not survive"
    print(f"wrote {out}  psnr={res.psnr:.2f} dB  verified={res.verified}{note}", file=sys.stderr)
    return 0


def cmd_watermark_detect(args: argparse.Namespace) -> int:
    img = load_rgba(args.image)
    res = watermark_detect(img, _watermark_key(args, confirm=False))
    ident = res["id"]
    text = None
    if ident is not None:
        try:
            text = ident.decode("utf-8")
        except UnicodeDecodeError:
            text = None
    if args.json:
        out = {"found": res["found"], "id_hex": ident.hex() if ident is not None else None,
               "id_text": text, "confidence": res["confidence"], "rho": res["rho"]}  # fmt: skip
        print(json.dumps(out, indent=2))
    elif res["found"]:
        shown = f" ({terminal_safe(text)!r})" if text is not None else ""
        print(
            f"found id {ident.hex()}{shown}  confidence={res['confidence']:.3f}  rho={res['rho']:.3f}"
        )
    else:
        print(f"no watermark found  confidence={res['confidence']:.3f}  rho={res['rho']:.3f}")
    return 0 if res["found"] else 3


# ---------------------------------------------------------------- parser


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        prog="stegovault",
        allow_abbrev=False,
        description="Hide an encrypted message in an image (StegoVault format v2).",
    )
    p.add_argument("--version", action="version", version=f"stegovault {__version__}")
    sub = p.add_subparsers(dest="command", required=True)

    h = sub.add_parser("hide", allow_abbrev=False, help="hide a message or file in an image")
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

    r = sub.add_parser(
        "reveal", allow_abbrev=False, help="reveal the message hidden under a password"
    )
    r.add_argument("image")
    r.add_argument("--out", help="write the message/file here (file or directory)")
    r.add_argument("--password-stdin", action="store_true", help="read password from stdin")
    r.add_argument("--force", action="store_true", help="overwrite an existing file")
    r.set_defaults(func=cmd_reveal)

    c = sub.add_parser(
        "capacity", allow_abbrev=False, help="maximum payload bytes per message for an image"
    )
    c.add_argument("image", nargs="?")
    c.add_argument("--size", help="WxH instead of an image")
    c.set_defaults(func=cmd_capacity)

    a = sub.add_parser(
        "analyze", allow_abbrev=False, help="steganalysis: chi-square, RS, LSB entropy"
    )
    a.add_argument("image")
    a.add_argument("--json", action="store_true", help="machine-readable output")
    a.set_defaults(func=cmd_analyze)

    w = sub.add_parser("watermark", allow_abbrev=False, help="robust keyed watermark (short ID)")
    wsub = w.add_subparsers(dest="wm_command", required=True)
    we = wsub.add_parser("embed", allow_abbrev=False, help="embed a 1-8 byte ID")
    we.add_argument("image")
    we.add_argument("-o", "--output", required=True, help="output PNG path")
    ids = we.add_mutually_exclusive_group(required=True)
    ids.add_argument("--id-hex", help="ID as hex (1-8 bytes)")
    ids.add_argument("--id-text", help="ID as UTF-8 text (1-8 bytes)")
    we.add_argument("--strength", type=float, default=1.0, help="0 < s <= 8 (default 1)")
    we.add_argument("--key-stdin", action="store_true", help="read the key from stdin")
    we.add_argument("--force", action="store_true", help="overwrite the output file")
    we.set_defaults(func=cmd_watermark_embed)
    wd = wsub.add_parser("detect", allow_abbrev=False, help="detect and read the ID")
    wd.add_argument("image")
    wd.add_argument("--key-stdin", action="store_true", help="read the key from stdin")
    wd.add_argument("--json", action="store_true", help="machine-readable output")
    wd.set_defaults(func=cmd_watermark_detect)
    return p


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    try:
        return args.func(args)
    except WatermarkError as e:
        print(f"stegovault: {e}", file=sys.stderr)
        return 1
    except StegoError as e:
        print(f"stegovault: {e.code}: {e}", file=sys.stderr)
        return 1
    except (CliError, OSError, UnicodeDecodeError) as e:
        print(f"stegovault: {e}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
