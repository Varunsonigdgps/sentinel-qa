"""Tiny JSON client for the Sentinel QA .NET API (standard library only)."""
from __future__ import annotations

import json
import urllib.error
import urllib.parse
import urllib.request


class ApiError(RuntimeError):
    pass


class ApiClient:
    def __init__(self, base_url: str, timeout: float = 15.0):
        self.base_url = base_url.rstrip("/")
        self.timeout = timeout

    def _request(self, method: str, path: str, body=None):
        data = json.dumps(body).encode("utf-8") if body is not None else None
        req = urllib.request.Request(
            self.base_url + path, data=data, method=method,
            headers={"Content-Type": "application/json", "Accept": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                raw = resp.read()
                return json.loads(raw) if raw else None
        except urllib.error.HTTPError as e:
            raise ApiError(f"{method} {path} -> HTTP {e.code}: {e.read().decode(errors='replace')[:300]}") from e
        except urllib.error.URLError as e:
            raise ApiError(f"Cannot reach the API at {self.base_url} ({e.reason}). Is it running?") from e

    def start_run(self, variant: str, triggered_by: str, browser: str) -> int:
        return self._request("POST", "/api/runs",
                             {"appVariant": variant, "triggeredBy": triggered_by, "browser": browser})["runId"]

    def add_result(self, run_id: int, result: dict) -> None:
        self._request("POST", f"/api/runs/{run_id}/results", result)

    def add_healing(self, run_id: int, event: dict) -> None:
        self._request("POST", f"/api/runs/{run_id}/healing", event)

    def finish_run(self, run_id: int) -> dict:
        return self._request("POST", f"/api/runs/{run_id}/finish")

    def post_frame(self, frame: dict) -> None:
        self._request("POST", "/api/live/frame", frame)

    def get_fingerprints(self) -> dict[str, dict]:
        rows = self._request("GET", "/api/fingerprints") or []
        return {r["locatorKey"]: {"locator": r["locator"], "fingerprint": json.loads(r["fingerprint"])}
                for r in rows}

    def save_fingerprint(self, key: str, locator: str, fingerprint: dict) -> None:
        self._request("PUT", "/api/fingerprints/" + urllib.parse.quote(key, safe=""),
                      {"strategy": "css", "locator": locator, "fingerprint": json.dumps(fingerprint)})
