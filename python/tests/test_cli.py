"""CLI end-to-end (real scrypt, in a subprocess) plus unit tests of its helpers."""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

import pytest
from conftest import ROOT, noise

from stegovault import StegoError
from stegovault.cli import build_parser, check_password_strength, terminal_safe
from stegovault.image import save_png

PW = "correct horse battery staple"


def run(*args: str, stdin: str = "", env: dict | None = None, cwd: Path | None = None):
    e = {k: v for k, v in os.environ.items() if not k.startswith("STEGOVAULT_")}
    e["PYTHONPATH"] = str(ROOT / "python")
    e["PYTHONIOENCODING"] = "utf-8"
    e.update(env or {})
    return subprocess.run(  # noqa: S603 (fixed argv: this interpreter + our module)
        [sys.executable, "-m", "stegovault", *args],
        input=stdin.encode("utf-8"),
        capture_output=True,
        env=e,
        cwd=cwd,
        timeout=120,
    )


@pytest.fixture
def cover(tmp_path) -> Path:
    p = tmp_path / "cover.png"
    save_png(noise(120, 90, 11), p)
    return p


def test_hide_and_reveal_text_via_stdin(tmp_path, cover):
    out = tmp_path / "stego.png"
    msg = "meet at the old mill — மறை 🗝️"
    r = run("hide", str(cover), "-o", str(out), "-m", msg, "--password-stdin", stdin=PW + "\n")
    assert r.returncode == 0, r.stderr
    assert b"fill=" in r.stderr
    r = run("reveal", str(out), "--password-stdin", stdin=PW + "\n")
    assert r.returncode == 0, r.stderr
    assert r.stdout.decode("utf-8").rstrip("\n") == msg
    r = run("reveal", str(out), "--password-stdin", stdin="wrong password!\n")
    assert r.returncode == 1
    assert r.stderr.decode().strip() == "stegovault: NO_MESSAGE: no message for this password"
    assert r.stdout == b""


def test_deniable_via_two_stdin_lines_and_env(tmp_path, cover):
    out = tmp_path / "d.png"
    r = run("hide", str(cover), "-o", str(out), "-m", "real plan", "--decoy-message",
            "decoy plan", "--password-stdin", stdin="real passphrase 1\ndecoy passphrase 2\n")  # fmt: skip
    assert r.returncode == 0, r.stderr
    r = run("reveal", str(out), env={"STEGOVAULT_PASSWORD": "decoy passphrase 2"})
    assert r.stdout.decode().strip() == "decoy plan"
    r = run("reveal", str(out), env={"STEGOVAULT_PASSWORD": "real passphrase 1"})
    assert r.stdout.decode().strip() == "real plan"


def test_file_payload_lands_inside_out_dir_with_safe_name(tmp_path, cover):
    secret = tmp_path / "CON.txt"  # Windows-reserved name: must be defused on reveal
    secret.write_bytes(b"\x00\x01binary\xff" * 20)
    out = tmp_path / "f.png"
    r = run("hide", str(cover), "-o", str(out), "-f", str(secret),
            env={"STEGOVAULT_PASSWORD": PW})  # fmt: skip
    assert r.returncode == 0, r.stderr
    dest = tmp_path / "revealed"
    dest.mkdir()
    r = run("reveal", str(out), "--out", str(dest), env={"STEGOVAULT_PASSWORD": PW})
    assert r.returncode == 0, r.stderr
    assert [p.name for p in dest.iterdir()] == ["_CON.txt"]
    assert (dest / "_CON.txt").read_bytes() == secret.read_bytes()
    # refuses to overwrite without --force
    r = run("reveal", str(out), "--out", str(dest), env={"STEGOVAULT_PASSWORD": PW})
    assert r.returncode == 2 and b"exists" in r.stderr
    r = run("reveal", str(out), "--out", str(dest), "--force", env={"STEGOVAULT_PASSWORD": PW})
    assert r.returncode == 0


def test_hide_refuses_overwrite_weak_password_and_too_large(tmp_path, cover):
    out = tmp_path / "x.png"
    out.write_bytes(b"keep me")
    r = run("hide", str(cover), "-o", str(out), "-m", "x", env={"STEGOVAULT_PASSWORD": PW})
    assert r.returncode == 2 and out.read_bytes() == b"keep me"
    r = run("hide", str(cover), "-o", str(tmp_path / "y.png"), "-m", "x",
            env={"STEGOVAULT_PASSWORD": "password"})  # fmt: skip
    assert r.returncode == 1 and b"WEAK_PASSWORD" in r.stderr
    r = run("hide", str(cover), "-o", str(tmp_path / "z.png"), "-m", "x" * 20000,
            "--compress", "never", env={"STEGOVAULT_PASSWORD": PW})  # fmt: skip
    assert r.returncode == 1 and b"TOO_LARGE" in r.stderr


def test_no_password_source_is_an_error(tmp_path, cover):
    r = run("reveal", str(cover))  # stdin is not a TTY and no env/--password-stdin
    assert r.returncode == 2 and b"no password" in r.stderr


def test_capacity_command(cover):
    r = run("capacity", str(cover))
    assert r.returncode == 0 and int(r.stdout) == (3 * (120 * 90 // 2) - 128) // 8 - 48
    r = run("capacity", "--size", "1920x1080")
    assert int(r.stdout) == (3 * (1920 * 1080 // 2) - 128) // 8 - 48


def test_password_is_never_an_argument():
    parser = build_parser()
    for argv in (["hide", "c.png", "-o", "o.png", "-m", "x", "--password", "secret"],
                 ["reveal", "s.png", "--password", "secret"],
                 ["hide", "c.png", "-o", "o.png", "-m", "x", "--decoy-password", "secret"]):  # fmt: skip
        with pytest.raises(SystemExit) as e:
            parser.parse_args(argv)
        assert e.value.code == 2


@pytest.mark.parametrize("pw", ["short", "password1", "aaaaaaaaaaaa", "12121212"])
def test_weak_passwords_blocked(pw):
    with pytest.raises(StegoError) as e:
        check_password_strength(pw)
    assert e.value.code == "WEAK_PASSWORD"


def test_strong_password_allowed():
    check_password_strength("violet kettle harbour 42")


def test_terminal_safe_neutralises_escapes():
    assert terminal_safe("ok\n\tline") == "ok\n\tline"
    assert "\x1b" not in terminal_safe("\x1b[2J\x1b]0;pwned\x07")
    assert "\u202e" not in terminal_safe("abc\u202etxt.exe")
