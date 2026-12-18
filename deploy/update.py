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

API = "https://api.github.com/repos/MRDonnii/kerfbound/releases/latest"
ASSETS = ("kerfbound-armv7-linux-musl", "kerfbound-armv7-linux")
SERVICE = "kerfbound.service"
HEALTH = "http://127.0.0.1:8080/api/version"

def fetch(url, limit, timeout=15):
    request = Request(url, headers={"User-Agent": "Kerfbound-Updater"})
    with urlopen(request, timeout=timeout) as response:
        if not response.url.startswith("https://") and url != HEALTH:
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
    pre_label, pre_num = m.group(4), m.group(5)
    if pre_label is None:
        return (major, minor, patch, 2, 0)
    pre_rank = 0 if pre_label == "alpha" else 1
    return (major, minor, patch, pre_rank, int(pre_num))

def latest(current):
    data = json.loads(fetch(API, 1_000_000))
    tag = data["tag_name"]
    if version(tag.removeprefix("v")) <= version(current):
        return None
    asset = next((a for a in data["assets"] if a["name"] in ASSETS), None)
    if asset is None:
        raise RuntimeError("Release asset missing")
    name = asset["name"]
    url = f"https://github.com/MRDonnii/kerfbound/releases/download/{tag}/{name}"
    digest = asset.get("digest") or ""
    if asset["browser_download_url"] != url or not re.fullmatch(r"sha256:[a-f0-9]{64}", digest):
        raise RuntimeError("Release asset or digest missing")
    return tag, url, digest.removeprefix("sha256:")

def install(current, binary):
    release = latest(current)
    if release is None:
        return
    tag, url, digest = release
    payload = fetch(url, 32_000_000, 30)
    if hashlib.sha256(payload).hexdigest() != digest or payload[:6] != b"\x7fELF\x01\x01" or payload[18:20] != b"\x28\x00":
        raise RuntimeError("Invalid ARM release binary")
    new = binary.with_name(binary.name + ".update")
    backup = binary.with_name(binary.name + ".previous")
    with new.open("wb") as stream:
        stream.write(payload)
        stream.flush()
        os.fsync(stream.fileno())
    new.chmod(0o755)
    shutil.copy2(binary, backup)
    new.replace(binary)
    try:
        subprocess.run(["systemctl", "--user", "restart", SERVICE], check=True, timeout=20)
        deadline = time.monotonic() + 15
        while time.monotonic() < deadline:
            try:
                if json.loads(fetch(HEALTH, 4096, 2))["version"] == tag.removeprefix("v"):
                    return
            except (OSError, ValueError, KeyError):
                pass
            time.sleep(.5)
        raise RuntimeError("New version failed health check")
    except Exception:
        backup.replace(binary)
        subprocess.run(["systemctl", "--user", "restart", SERVICE], check=True, timeout=20)
        raise

if __name__ == "__main__":
    if sys.argv[1] == "check":
        result = latest(sys.argv[2])
        print(json.dumps({"available": result[0] if result else None}))
    else:
        install(sys.argv[2], Path(sys.argv[3]))
