"""In-process HTTP tests using temporary downloads and synthetic credentials."""
import os
import tempfile
import unittest
from contextlib import ExitStack
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from app.api import app
from app.trust.security import SecretMaskingFilter


class AuthenticationTests(unittest.TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        output = stack.enter_context(tempfile.TemporaryDirectory())
        stack.enter_context(patch.dict(os.environ, APP_USERNAME="fixture", APP_PASSWORD="test:password",
                                       APP_ACCESS_TOKEN="", RATE_LIMIT_AUTH_PER_MIN="10", OUTPUT_DIR=output))
        # Give each test independent middleware rate-limit windows.
        stack.enter_context(patch.object(app, "middleware_stack", None))
        self.client = TestClient(app, base_url="https://testserver")
        self.auth = ("fixture", "test:password")
        self.download = "/api/history/demo/download/json"
        run = Path(output) / "demo"
        run.mkdir()
        (run / "results.json").write_text("{}", encoding="utf8")

    def test_browser_challenge_covers_entire_site(self):
        for path in ("/", "/index.html", "/app.js", "/styles.css", "/docs", "/redoc",
                     "/openapi.json", "/api/config", "/api/history", self.download):
            with self.subTest(path=path):
                res = self.client.get(path)
                self.assertEqual(res.status_code, 401)
                self.assertEqual(res.headers["WWW-Authenticate"], 'Basic realm="EDXSO", charset="UTF-8"')
                self.assertEqual(res.headers["X-Frame-Options"], "DENY")
                self.assertEqual(res.headers["Cache-Control"], "no-store")

    def test_invalid_and_valid_basic(self):
        for auth in (("fixture", "incorrect"), ("incorrect", "test:password")):
            self.assertEqual(self.client.get("/", auth=auth).status_code, 401)
        for header in ("Basic !!!", "Basic Zm9v", "Bearer invalid", "Basic"):
            self.assertEqual(self.client.get("/", headers={"Authorization": header}).status_code, 401)
        for path in ("/", "/app.js", "/docs", "/openapi.json", self.download):
            self.assertEqual(self.client.get(path, auth=self.auth).status_code, 200)
        res = self.client.get("/api/config", auth=self.auth)
        self.assertTrue(res.json()["basic_auth_enabled"])
        self.assertTrue(res.json()["auth_required"])
        for credential in self.auth:
            self.assertNotIn(credential, res.text)

    def test_api_token_alternative(self):
        os.environ["APP_ACCESS_TOKEN"] = "synthetic-token"
        headers = {"X-Access-Token": "synthetic-token"}
        self.assertEqual(self.client.get("/", headers=headers).status_code, 401)
        self.assertEqual(self.client.get(self.download, headers=headers).json(), {})
        self.assertEqual(self.client.get(self.download, auth=self.auth).status_code, 200)
        self.assertEqual(self.client.get(self.download + "?access_token=synthetic-token").status_code, 401)
        cfg = self.client.get("/api/config", headers=headers)
        self.assertTrue(cfg.json()["token_auth_enabled"])
        self.assertNotIn("synthetic-token", cfg.text)

    def test_token_only_and_disabled(self):
        os.environ.update(APP_USERNAME="", APP_PASSWORD="", APP_ACCESS_TOKEN="test-only")
        self.assertEqual(self.client.get("/").status_code, 200)
        self.assertFalse(self.client.get("/api/config").json()["basic_auth_enabled"])
        res = self.client.get(self.download + "?access_token=test-only")
        self.assertEqual(res.status_code, 401)
        self.assertNotIn("WWW-Authenticate", res.headers)
        self.assertEqual(self.client.get(self.download, headers={"X-Access-Token": "test-only"}).status_code, 200)
        os.environ["APP_ACCESS_TOKEN"] = ""
        self.assertFalse(self.client.get("/api/config").json()["auth_required"])
        self.assertEqual(self.client.get(self.download).status_code, 200)

    def test_reject_incomplete_configuration_at_startup(self):
        for key in ("APP_USERNAME", "APP_PASSWORD"):
            with patch.dict(os.environ, {key: "", "APP_ACCESS_TOKEN": "alternative"}):
                with self.assertRaisesRegex(RuntimeError, "configured together"):
                    with TestClient(app):
                        pass

    @patch("app.trust.security.time")
    def test_auth_limit_covers_site_and_api(self, clock):
        clock.monotonic.return_value = 100
        os.environ["RATE_LIMIT_AUTH_PER_MIN"] = "2"
        for _ in range(4):
            self.assertEqual(self.client.get("/", auth=self.auth).status_code, 200)
        self.assertEqual(self.client.get("/", auth=("bad", "wrong")).status_code, 401)
        self.assertEqual(self.client.get("/api/config").status_code, 401)
        res = self.client.get("/docs")
        self.assertEqual(res.status_code, 429)
        self.assertGreater(int(res.headers["Retry-After"]), 0)
        clock.monotonic.return_value = 161
        self.assertEqual(self.client.get("/", auth=self.auth).status_code, 200)

    def test_cross_origin_writes(self):
        # An invalid body must reach validation only on trusted requests.
        path = "/api/verify"
        for headers in ({"Origin": "https://testserver.other"}, {"Origin": "null"},
                        {"Origin": "http://testserver"}, {"Origin": "https://testserver:444"},
                        {"Referer": "https://other.example/"}, {"Sec-Fetch-Site": "cross-site"}):
            self.assertEqual(self.client.post(path, auth=self.auth, headers=headers).status_code, 403)
        for headers in ({}, {"Origin": "https://testserver"}, {"Referer": "https://testserver/page"}):
            self.assertEqual(self.client.post(path, auth=self.auth, headers=headers).status_code, 422)
        os.environ["APP_ACCESS_TOKEN"] = "synthetic-token"
        res = self.client.delete("/api/privacy/person", headers={
            "X-Access-Token": "synthetic-token", "Origin": "https://other.example"})
        self.assertEqual(res.status_code, 403)

    def test_mask_authentication_headers(self):
        masked = SecretMaskingFilter.mask("Authorization: Basic Zm9vOmJhcg== X-Access-Token: test-only")
        self.assertNotIn("Zm9vOmJhcg==", masked)
        self.assertNotIn("test-only", masked)
