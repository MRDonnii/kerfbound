"""Prøver opdateringen mod en falsk GitHub på 127.0.0.1: python3 deploy/test_update.py"""

import hashlib
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import sys
import tempfile
import threading
import unittest
from unittest import mock
from urllib.request import urlopen

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
import update  # noqa: E402


def arm_binary(tag):
    return b"\x7fELF\x01\x01" + bytes(12) + b"\x28\x00" + tag.encode()


class FakeGitHub(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        world = self.server.world
        if self.path.startswith("/repos/"):
            body = json.dumps(world.releases).encode()
        elif self.path == "/api/version":
            body = json.dumps({"version": world.running}).encode()
        else:
            body = world.files[self.path]
        self.send_response(200)
        self.end_headers()
        self.wfile.write(body)


class Answer:
    def __init__(self, url, body):
        self.url, self.body = url, body

    def read(self, limit):
        return self.body[:limit]

    def __enter__(self):
        return self

    def __exit__(self, *args):
        pass


class UpdateTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        self.data = Path(self.folder.name)
        self.binary = self.data / "megacut"
        self.binary.write_bytes(b"gammel")
        self.releases, self.files = [], {}
        self.running = "2.0.0-beta.28"
        self.healthy = True
        self.restarts = 0
        server = ThreadingHTTPServer(("127.0.0.1", 0), FakeGitHub)
        server.world = self
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        self.local = f"http://127.0.0.1:{server.server_port}"

        def redirect(request, timeout):
            url = request.full_url
            local = url.replace("https://api.github.com", self.local).replace("https://github.com", self.local)
            with urlopen(local, timeout=timeout) as response:
                return Answer(url, response.read())

        def systemctl(command, **_):
            self.restarts += 1
            content = self.binary.read_bytes()
            if self.healthy and content.startswith(b"\x7fELF"):
                self.running = content[20:].decode().removeprefix("v")

        for patch in (mock.patch.object(update, "urlopen", redirect),
                      mock.patch.object(update.subprocess, "run", systemctl),
                      mock.patch.object(update, "HEALTH_SECONDS", 1)):
            patch.start()
            self.addCleanup(patch.stop)

    def publish(self, tag, prerelease=True, digest=None, draft=False):
        payload = arm_binary(tag)
        path = f"/MRDonnii/kerfbound/releases/download/{tag}/{update.ASSETS[0]}"
        self.files[path] = payload
        self.releases.append({
            "tag_name": tag, "prerelease": prerelease, "draft": draft, "body": f"Nyt i {tag}",
            "assets": [{
                "name": update.ASSETS[0],
                "browser_download_url": "https://github.com" + path,
                "digest": "sha256:" + (digest or hashlib.sha256(payload).hexdigest()),
            }],
        })

    def install(self):
        update.install("2.0.0-beta.28", self.binary, self.data, self.local + "/api/version")

    def result(self):
        return json.loads((self.data / update.RESULT).read_text())

    def test_beta_follows_the_highest_prerelease(self):
        for tag in ("v2.0.0-beta.29", "v2.0.0-beta.31", "v2.0.0-beta.30", "nightly"):
            self.publish(tag)
        self.publish("v2.0.0-beta.99", draft=True)
        found = update.latest("2.0.0-beta.28")
        self.assertEqual(found["tag"], "v2.0.0-beta.31")
        self.assertEqual(found["notes"], "Nyt i v2.0.0-beta.31")
        self.assertIsNone(update.latest("2.0.0-beta.31"))

    def test_final_release_ignores_prereleases(self):
        self.publish("v2.1.0-beta.1")
        self.assertIsNone(update.latest("2.0.0"))
        self.publish("v2.0.1", prerelease=False)
        self.assertEqual(update.latest("2.0.0")["tag"], "v2.0.1")

    def test_successful_update_keeps_the_previous_binary(self):
        self.publish("v2.0.0-beta.29")
        self.install()
        self.assertEqual(self.binary.read_bytes(), arm_binary("v2.0.0-beta.29"))
        self.assertEqual(self.binary.with_name("megacut.previous").read_bytes(), b"gammel")
        self.assertEqual(self.result()["status"], "ok")

    def test_wrong_digest_changes_nothing(self):
        self.publish("v2.0.0-beta.29", digest="0" * 64)
        with self.assertRaises(RuntimeError):
            self.install()
        self.assertEqual(self.binary.read_bytes(), b"gammel")
        self.assertEqual(self.restarts, 0)
        self.assertEqual(self.result()["status"], "failed")

    def test_unhealthy_version_is_rolled_back_and_reported(self):
        self.publish("v2.0.0-beta.29")
        self.healthy = False
        with self.assertRaises(RuntimeError):
            self.install()
        self.assertEqual(self.binary.read_bytes(), b"gammel")
        self.assertEqual(self.restarts, 2)
        self.assertEqual(self.result()["status"], "rolled_back")


if __name__ == "__main__":
    unittest.main()
