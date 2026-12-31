#!/usr/bin/env python3
"""Build the jinsb source folder (`public/`) from source.json and tweaks/."""

from __future__ import annotations

import hashlib
import json
import re
import shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "public"
INDEX_FIELDS = (
    "id",
    "name",
    "version",
    "author",
    "description",
    "section",
    "only",
    "app",
)
SETTING_KINDS = {"switch", "slider", "text", "choice", "note"}


def fail(message: str) -> None:
    raise SystemExit(f"build_source: {message}")


def load_json(path: Path) -> dict:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as error:
        fail(f"{path}: {error}")
    return {}


def main() -> None:
    source = load_json(ROOT / "source.json")
    if not isinstance(source.get("name"), str) or not source["name"]:
        fail('source.json needs a non-empty "name"')

    tweaks_dir = ROOT / "tweaks"
    if not tweaks_dir.is_dir():
        fail("no tweaks/ folder")

    packages = []
    for tweak_dir in sorted(tweaks_dir.iterdir()):
        package_path = tweak_dir / "package.json"
        if not tweak_dir.is_dir() or not package_path.is_file():
            continue

        package = load_json(package_path)
        for key in ("id", "name", "version"):
            if not isinstance(package.get(key), str) or not package[key]:
                fail(f'{tweak_dir.name}/package.json needs "{key}"')
        if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,99}", package["id"]):
            fail(f'{tweak_dir.name}: invalid "id"')
        if package.get("only") not in (None, "duo", "bar"):
            fail(f'{tweak_dir.name}: "only" must be "duo" or "bar"')
        if "app" in package and not re.fullmatch(r"[A-Za-z0-9.-]+", package["app"]):
            fail(f'{tweak_dir.name}: invalid "app" bundle identifier')
        if any(item[0]["id"] == package["id"] for item in packages):
            fail(f'{tweak_dir.name}: duplicate id {package["id"]}')

        for setting in package.get("prefs", []):
            if setting.get("kind") not in SETTING_KINDS:
                fail(f'{tweak_dir.name}: unsupported setting kind {setting.get("kind")}')
            if setting["kind"] != "note" and not setting.get("key"):
                fail(f'{tweak_dir.name}: a setting needs "key"')

        script_path = tweak_dir / "tweak.js"
        if not script_path.is_file():
            fail(f"{tweak_dir.name}: missing tweak.js")
        icon_path = tweak_dir / "icon.png"
        packages.append((package, script_path.read_text(encoding="utf-8"), icon_path if icon_path.is_file() else None))

    if not packages:
        fail("no tweak found in tweaks/")

    shutil.rmtree(OUT, ignore_errors=True)
    (OUT / "packages").mkdir(parents=True)
    (OUT / "icons").mkdir(parents=True)

    repository = {
        "name": source["name"],
        "description": source.get("description", ""),
        "packages": [],
    }
    source_icon = ROOT / source.get("icon", "icon.png")
    if source_icon.is_file():
        shutil.copyfile(source_icon, OUT / "icon.png")
        repository["icon"] = "icon.png"

    for package, script, icon_path in packages:
        body = {key: package[key] for key in INDEX_FIELDS if key in package}
        body["prefs"] = package.get("prefs", [])
        body["script"] = script
        data = json.dumps(body, ensure_ascii=False, indent=1).encode("utf-8")

        relative = f'packages/{package["id"]}-{package["version"]}.json'
        (OUT / relative).write_bytes(data)

        entry = {key: package[key] for key in INDEX_FIELDS if key in package}
        entry["file"] = relative
        entry["sha256"] = hashlib.sha256(data).hexdigest()
        if icon_path:
            icon_name = f'icons/{package["id"]}.png'
            shutil.copyfile(icon_path, OUT / icon_name)
            entry["icon"] = icon_name
        repository["packages"].append(entry)

    (OUT / "repo.json").write_text(
        json.dumps(repository, ensure_ascii=False, indent=1),
        encoding="utf-8",
    )
    (OUT / ".nojekyll").write_text("", encoding="utf-8")
    print(f'{OUT / "repo.json"}: {len(packages)} tweak(s)')


if __name__ == "__main__":
    main()
