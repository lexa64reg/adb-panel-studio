"""Build the bundled Android app_process helper with a local JDK and Android SDK D8."""
from __future__ import annotations

import argparse
import hashlib
import os
from pathlib import Path
import subprocess
import tempfile


def binary(java_home: Path, name: str) -> Path:
    return java_home / "bin" / (name + (".exe" if os.name == "nt" else ""))


def main(helper: str = "ethernet", entry_point: str = "EthernetCtl") -> None:
    root = Path(__file__).resolve().parents[1]
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--java-home", type=Path, required=True)
    parser.add_argument("--d8-jar", type=Path, required=True)
    parser.add_argument("--android-jar", type=Path)
    parser.add_argument("--scratch-dir", type=Path)
    parser.add_argument("--output", type=Path, default=root / "assets" / f"{helper}-helper.dex")
    args = parser.parse_args()
    scratch = args.scratch_dir.resolve() if args.scratch_dir else None
    if scratch is not None:
        scratch.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="adb-panel-dex-", dir=scratch) as temporary:
        build = Path(temporary).resolve()
        classes, dex = build / "classes", build / "dex"
        classes.mkdir()
        dex.mkdir()
        subprocess.run([binary(args.java_home, "javac"), "--release", "8", "-encoding", "UTF-8", "-d", classes, root / "bridge" / f"{entry_point}.java"], check=True)
        command = [binary(args.java_home, "java"), "-cp", args.d8_jar.resolve(), "com.android.tools.r8.D8", "--release", "--min-api", "21", "--output", dex]
        if args.android_jar:
            command += ["--lib", args.android_jar.resolve()]
        command += sorted(classes.rglob("*.class"))
        subprocess.run(command, check=True)
        data = (dex / "classes.dex").read_bytes()
    if not data.startswith(b"dex\n"):
        raise SystemExit("D8 did not produce a DEX file")
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_bytes(data)
    digest = hashlib.sha256(data).hexdigest()
    args.output.with_name(args.output.name + ".sha256").write_text(digest + "  " + args.output.name + "\n", encoding="ascii")
    print(f"DEX: {args.output.name}, {len(data)} bytes\nSHA-256: {digest}")


if __name__ == "__main__":
    main()
