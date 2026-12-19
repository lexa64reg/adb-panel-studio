"""Exercise the Java bridge against JVM fixtures without an Android device."""
import argparse
import base64
import ipaddress
import json
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--java-home", type=Path)
    parser.add_argument("--scratch-dir", type=Path)
    args = parser.parse_args()
    fixtures = Path(__file__).resolve().parent
    bridge = fixtures.parents[1] / "bridge"
    if args.scratch_dir:
        args.scratch_dir.mkdir(exist_ok=True, parents=True)

    def jdk(name):
        executable = name + (".exe" if os.name == "nt" else "")
        return str(args.java_home / "bin" / executable) if args.java_home else executable

    with TemporaryDirectory(prefix="adb-panel-bridge-", dir=args.scratch_dir) as classes:
        subprocess.run([jdk("javac"), "-d", classes, *map(str, sorted(bridge.glob("*.java"))),
                        *map(str, sorted(fixtures.rglob("*.java")))], check=True)

        def execute(*command, code=0):
            output = subprocess.run([jdk("java"), "-cp", classes, *command], capture_output=True, text=True)
            assert output.returncode == code, output
            if output.stdout.startswith("ADB_PANEL_LOCALE "):
                return [line.removeprefix("ADB_PANEL_LOCALE ") for line in output.stdout.splitlines()]
            return [json.loads(line.removeprefix("ADB_PANEL_LAN ")) for line in output.stdout.splitlines()]

        state = execute("BridgeExercise")
        assert state[0]["interfaces"] == ["eth0", "eth1"] and state[0]["setterPresent"]
        assert state[1]["mode"] == "DHCP" and state[2]["submitted"]
        saved = state[3]
        assert saved["mode"] == "STATIC" and saved["ip"] == "192.168.10.50" and saved["prefix"] == 24
        assert saved["gateway"] == "192.168.10.1" and saved["domains"] == "panel.test"
        assert list(map(ipaddress.ip_address, saved["dns"])) == list(map(ipaddress.ip_address, ["1.1.1.1", "2001:4860:4860::8888"]))
        assert state[4]["mode"] == "DHCP"
        assert state[5]["submitted"] and state[6]["ip"] == "192.168.10.51"
        assert state[6]["gateway"] is None and state[6]["dns"] == [] and state[6]["domains"] == "panel.test"
        assert state[7]["submitted"] and state[8]["mode"] == "DHCP" and state[8]["ip"] is None

        denied = execute("-Dfixture.denyWrites=true", "adbpanel.EthernetCtl", "dhcp", "eth0", code=2)[0]
        assert denied["error"] == "ACCESS" and not denied["ok"]
        missing = execute("-Dfixture.noEthernet=true", "adbpanel.EthernetCtl", "list", code=2)[0]
        assert missing["error"] == "UNAVAILABLE" and not missing["ok"]
        invalid = execute("adbpanel.EthernetCtl", "static", "eth0", "192.168.22.300", "24", "", "", code=2)[0]
        assert invalid["error"] == "INPUT" and not invalid["ok"]
        foreign = execute("adbpanel.EthernetCtl", "dhcp", "wlan0", code=2)[0]
        assert foreign["error"] == "UNAVAILABLE" and not foreign["ok"]
        assert execute("LocaleExercise") == ["OK en-US", "SUBMITTED", "OK ru-RU,en-GB", "SUBMITTED", "OK en-US"]
        locale = "adbpanel.LocaleCtl"
        assert execute("-Dfixture.denyWrites=true", locale, "set", "en-US", "ru-RU", code=2) == ["ACCESS"]
        assert execute("-Dfixture.user=10", locale, "set", "en-US", "ru-RU", code=2) == ["USER"]
        assert execute(locale, "set", "fr-FR", "ru-RU", code=2) == ["STALE"]
        for tags in ("", "ru-RU,ru-RU", "ru-RU,,en-US", "und", "bad!"):
            assert execute(locale, "set", "en-US", tags, code=2) == ["INPUT"]
        encoded = base64.b64encode("Привет!\n一👋".encode("utf-8")) + b"\n"
        for denied in (False, True):
            output = subprocess.run([jdk("java"), "-cp", classes, "-Dfixture.user=10",
                                     f"-Dfixture.denyWrites={str(denied).lower()}", "adbpanel.TextCtl"],
                                    input=encoded, capture_output=True)
            assert output.returncode == (2 if denied else 0), output
            assert (b"ADB_DEVICE_CLIP_WRITTEN" in output.stdout) != denied
            assert encoded.strip() not in output.stdout + output.stderr
    print("Unicode input: UTF-8, multi-user targeting and clipboard denial passed.")
    print("Locale bridge: change, restore, user, stale input and permission checks passed.")
    print("Ethernet bridge: static and DHCP, readback, interface isolation, permission and input errors passed.")


if __name__ == "__main__":
    main()
