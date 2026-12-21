"""Offline VSIX builder using only the Python standard library.

Run from any directory: python tools/package.py [--output path.vsix]
The ZIP/VSIX structure follows the public VS Code extension manifest format.
No marketplace publishing or installation is performed.
"""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import xml.etree.ElementTree as ET
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo


def build(root: Path, destination: Path) -> Path:
    manifest = json.loads((root / "package.json").read_text(encoding="utf-8-sig"))
    assert (root / manifest["main"]).is_file(), "Missing extension entry point"
    server = root / "assets" / "scrcpy-server-v5.1.jar"
    if hashlib.sha256(server.read_bytes()).hexdigest() != "7adb82c9634e015df3b34d7eef44a2a0fde4cd2a5d302a886e438e47f15c1739":
        raise ValueError("Invalid scrcpy-server-v5.1.jar")
    if not (server.parent / "scrcpy-LICENSE.txt").is_file():
        raise ValueError("Missing scrcpy license")
    for kind in ("ethernet", "locale", "text"):
        helper = root / "assets" / f"{kind}-helper.dex"
        digest = (helper.parent / (helper.name + ".sha256")).read_text(encoding="ascii").split()[0]
        if hashlib.sha256(helper.read_bytes()).hexdigest() != digest:
            raise ValueError(f"{kind} helper checksum does not match; rebuild it with tools/build_{kind}.py")
    ns = "http://schemas.microsoft.com/developer/vsx-schema/2011"
    ET.register_namespace("", ns)
    element = lambda tag: f"{{{ns}}}{tag}"
    package = ET.Element(element("PackageManifest"), {"Version": "2.0.0"})
    metadata = ET.SubElement(package, element("Metadata"))
    ET.SubElement(metadata, element("Identity"), {"Language": "en-US", "Id": manifest["name"], "Version": manifest["version"], "Publisher": manifest["publisher"]})
    for key, value in [("DisplayName", manifest["displayName"]), ("Description", manifest["description"]), ("Tags", ",".join(manifest.get("keywords", []))), ("Categories", ",".join(manifest.get("categories", []))), ("GalleryFlags", "")]:
        ET.SubElement(metadata, element(key)).text = value
    properties = ET.SubElement(metadata, element("Properties"))
    for key, value in {
        "Microsoft.VisualStudio.Code.Engine": manifest["engines"]["vscode"],
        "Microsoft.VisualStudio.Code.ExtensionKind": ",".join(manifest.get("extensionKind", [])),
        "Microsoft.VisualStudio.Code.ExtensionDependencies": "",
        "Microsoft.VisualStudio.Code.ExtensionPack": "",
        "Microsoft.VisualStudio.Code.LocalizedLanguages": "",
        "Microsoft.VisualStudio.Code.ExecutesCode": "true",
        "Microsoft.VisualStudio.Services.GitHubFlavoredMarkdown": "true",
        "Microsoft.VisualStudio.Services.Content.Pricing": "Free",
    }.items():
        ET.SubElement(properties, element("Property"), {"Id": key, "Value": value})
    installation = ET.SubElement(package, element("Installation"))
    ET.SubElement(installation, element("InstallationTarget"), {"Id": "Microsoft.VisualStudio.Code"})
    ET.SubElement(package, element("Dependencies"))
    assets = ET.SubElement(package, element("Assets"))
    for kind, file in [("Microsoft.VisualStudio.Code.Manifest", "package.json"), ("Microsoft.VisualStudio.Services.Content.Details", "README.md"), ("Microsoft.VisualStudio.Services.Content.License", "LICENSE"), ("Microsoft.VisualStudio.Services.Content.Changelog", "CHANGELOG.md")]:
        if (root / file).is_file():
            ET.SubElement(assets, element("Asset"), {"Type": kind, "Path": "extension/" + file, "Addressable": "true"})
    ET.indent(package)
    vsix_xml = ET.tostring(package, encoding="utf-8", xml_declaration=True)

    content_ns = "http://schemas.openxmlformats.org/package/2006/content-types"
    content = ET.Element("Types", {"xmlns": content_ns})
    for extension, mime in {"css": "text/css", "json": "application/json", "js": "application/javascript", "md": "text/markdown", "svg": "image/svg+xml", "txt": "text/plain", "ps1": "text/plain", "dex": "application/octet-stream", "jar": "application/java-archive", "sha256": "text/plain", "vsixmanifest": "text/xml"}.items():
        ET.SubElement(content, "Default", {"Extension": extension, "ContentType": mime})
    content_xml = ET.tostring(content, encoding="utf-8", xml_declaration=True)
    files = [p for p in root.rglob("*") if p.is_file() and p.relative_to(root).parts[0] in {"src", "assets", "schemas", "companion", "docs"}]
    files += [root / name for name in ["package.json", "README.md", "CHANGELOG.md", "LICENSE", "VALIDATION_RU.md"] if (root / name).is_file()]
    destination.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(destination, "w", compression=ZIP_DEFLATED) as archive:
        for name, data in [("extension.vsixmanifest", vsix_xml), ("[Content_Types].xml", content_xml)] + [("extension/" + p.relative_to(root).as_posix(), p.read_bytes()) for p in sorted(files)]:
            info = ZipInfo(name, date_time=(2026, 12, 16, 0, 0, 0))
            info.compress_type = ZIP_DEFLATED
            info.external_attr = 0o100644 << 16
            archive.writestr(info, data)
    with ZipFile(destination) as archive:
        assert archive.testzip() is None
        assert json.loads(archive.read("extension/package.json"))["version"] == manifest["version"]
    return destination


if __name__ == "__main__":
    root = Path(__file__).resolve().parent.parent
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    metadata = json.loads((root / "package.json").read_text(encoding="utf-8-sig"))
    output = args.output or root.parent / f"adb-device-studio-{metadata['version']}.vsix"
    result = build(root, output.resolve())
    print(f"VSIX: {result}\nSize: {result.stat().st_size} bytes")
