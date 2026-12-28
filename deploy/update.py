import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time
from urllib.request import Request, urlopen

RELEASES = "https://api.github.com/repos/MRDonnii/kerfbound/releases?per_page=30"
DOWNLOADS = "https://github.com/MRDonnii/kerfbound/releases/download/"
ASSETS = ("kerfbound-armv7-linux-musl", "kerfbound-armv7-linux")
SERVICE = "kerfbound.service"
RESULT = "update-result.json"
HEALTH_SECONDS = 30
FINAL = 2


def fetch(url, limit, timeout=15, secure=True):
    request = Request(url, headers={"User-Agent": "Kerfbound-Updater"})
    with urlopen(request, timeout=timeout) as response:
        if secure and not response.url.startswith("https://"):
            raise RuntimeError("HTTPS required")
        data = response.read(limit + 1)
    if len(data) > limit:
        raise RuntimeError("Response too large")
    return data


def version(text):
    m = re.fullmatch(r"([0-9]+)\.([0-9]+)\.([0-9]+)(?:-(alpha|beta)\.([0-9]+))?", text)
    if not m:
        raise RuntimeError("Unsupported release version")
    major, minor, patch = int(m.group(1)), int(m.group(2)), int(m.group(3))
    if m.group(4) is None:
        return (major, minor, patch, FINAL, 0)
    return (major, minor, patch, 0 if m.group(4) == "alpha" else 1, int(m.group(5)))


def latest(current):
    """Den nyeste udgivelse efter den installerede, eller None.

    Er den installerede en forhåndsudgave, følges forhåndsudgivelser også.
    """
    installed = version(current)
    best = None
    for release in json.loads(fetch(RELEASES, 4_000_000)):
        tag = release.get("tag_name", "")
        try:
            candidate = version(tag.removeprefix("v"))
        except RuntimeError:
            continue
        early = release.get("prerelease") or candidate[3] != FINAL
        if release.get("draft") or (early and installed[3] == FINAL):
            continue
        if candidate > installed and (best is None or candidate > best[0]):
            best = (candidate, tag, release)
    if best is None:
        return None
    _, tag, release = best
    assets = {asset["name"]: asset for asset in release["assets"]}
    name = next((name for name in ASSETS if name in assets), None)
    if name is None:
        raise RuntimeError("Release asset missing")
    url = f"{DOWNLOADS}{tag}/{name}"
    digest = assets[name].get("digest") or ""
    if assets[name]["browser_download_url"] != url or not re.fullmatch(r"sha256:[a-f0-9]{64}", digest):
        raise RuntimeError("Release asset or digest missing")
    return {
        "tag": tag,
        "url": url,
        "sha256": digest.removeprefix("sha256:"),
        "notes": (release.get("body") or "")[:4000],
    }


def report(data, status, tag, message):
    """Gemmer udfaldet, så serveren kan vise det bagefter."""
    target = data / RESULT
    temporary = data / (RESULT + ".tmp")
    temporary.write_text(json.dumps({
        "status": status,
        "version": tag,
        "message": message,
        "time": int(time.time()),
    }))
    temporary.replace(target)


def download(release, binary):
    payload = fetch(release["url"], 32_000_000, 120)
    if (hashlib.sha256(payload).hexdigest() != release["sha256"]
            or payload[:6] != b"\x7fELF\x01\x01" or payload[18:20] != b"\x28\x00"):
        raise RuntimeError("Invalid ARM release binary")
    new = binary.with_name(binary.name + ".update")
    with new.open("wb") as stream:
        stream.write(payload)
        stream.flush()
        os.fsync(stream.fileno())
    new.chmod(0o755)
    return new


def restart():
    subprocess.run(["systemctl", "--user", "restart", SERVICE], check=True, timeout=60)


def wait_for(wanted, health):
    deadline = time.monotonic() + HEALTH_SECONDS
    while time.monotonic() < deadline:
        try:
            if json.loads(fetch(health, 4096, 2, secure=False))["version"] == wanted:
                return
        except (OSError, ValueError, KeyError):
            pass
        time.sleep(.5)
    raise RuntimeError("New version failed health check")


def install(current, binary, data, health):
    tag = None
    try:
        release = latest(current)
        if release is None:
            return
        tag = release["tag"]
        new = download(release, binary)
        backup = binary.with_name(binary.name + ".previous")
        shutil.copy2(binary, backup)
        new.replace(binary)
    except Exception:
        report(data, "failed", tag,
               "Opdateringen kunne ikke hentes og kontrolleres. Den gamle version kører videre.")
        raise
    try:
        restart()
        wait_for(tag.removeprefix("v"), health)
    except Exception:
        backup.replace(binary)
        report(data, "rolled_back", tag,
               f"Version {tag} startede ikke rigtigt, så den tidligere version er sat tilbage.")
        restart()
        raise
    report(data, "ok", tag, f"Kerfbound er opdateret til {tag}.")


if __name__ == "__main__":
    if sys.argv[1] == "check":
        found = latest(sys.argv[2])
        print(json.dumps({
            "available": found is not None,
            "latest": found["tag"] if found else None,
            "notes": found["notes"] if found else "",
        }))
    else:
        install(sys.argv[2], Path(sys.argv[3]), Path(sys.argv[4]), sys.argv[5])
