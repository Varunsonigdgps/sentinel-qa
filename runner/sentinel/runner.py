"""Test runner: executes registered Selenium tests with retries, self-healing,
screenshots, console capture and root-cause hints, and reports to the API."""
from __future__ import annotations

import time
import traceback
from dataclasses import dataclass, field
from typing import Callable

from .api_client import ApiClient
from .diagnostics import classify_failure
from .healing import Healer

from selenium.webdriver.support.ui import WebDriverWait

TESTS: list[Callable[["Context"], None]] = []


def test(fn: Callable[["Context"], None]):
    """Decorator that registers a test function."""
    TESTS.append(fn)
    return fn


class LiveView:
    """Streams highlighted screenshots to the dashboard while tests run (best effort, throttled)."""

    HIGHLIGHT = ("arguments[0].dataset.sqOutline = arguments[0].style.outline;"
                 "arguments[0].style.outline = '3px solid ' + arguments[1];"
                 "arguments[0].style.outlineOffset = '2px';")
    UNHIGHLIGHT = ("arguments[0].style.outline = arguments[0].dataset.sqOutline || '';"
                   "arguments[0].style.outlineOffset = '';")

    def __init__(self, driver, api: ApiClient, min_interval: float = 0.35):
        self.driver, self.api, self.min_interval = driver, api, min_interval
        self.test_name = ""
        self._last = 0.0

    def _capture(self) -> str:
        try:  # JPEG through the Chrome DevTools Protocol is ~5x smaller than PNG
            return self.driver.execute_cdp_cmd("Page.captureScreenshot", {"format": "jpeg", "quality": 60})["data"]
        except Exception:
            return self.driver.get_screenshot_as_base64()

    def frame(self, element=None, note: str = "", color: str = "#2e9d5b", force: bool = False) -> None:
        now = time.monotonic()
        if not force and now - self._last < self.min_interval:
            return
        self._last = now
        try:
            if element is not None:
                self.driver.execute_script(self.HIGHLIGHT, element, color)
            image = self._capture()
            if element is not None:
                self.driver.execute_script(self.UNHIGHLIGHT, element)
            self.api.post_frame({"testName": self.test_name, "note": note, "imageBase64": image})
        except Exception:
            pass  # the live view must never break a test


@dataclass
class Context:
    driver: object
    healer: Healer
    base_url: str
    variant: str
    live: LiveView | None = None
    notes: list[str] = field(default_factory=list)

    def open_app(self) -> None:
        self.driver.get(f"{self.base_url}/demo/?variant={self.variant}")
        WebDriverWait(self.driver, 10).until(
            lambda d: d.execute_script("return document.body.dataset.ready") == "true")
        if self.live:
            self.live.frame(note="Opened the app", force=True)

    def find(self, key: str, css: str, timeout: float = 5.0):
        healed_before = len(self.healer.events)
        element = self.healer.find(key, css, timeout)
        if self.live:
            healed = len(self.healer.events) > healed_before
            note = (f"Self-healed {key}: {css} -> {self.healer.events[-1].new_locator}" if healed
                    else f"Found {key}")
            self.live.frame(element, note, color="#3b82c4" if healed else "#2e9d5b", force=healed)
        return element


def browser_errors(driver) -> list[str]:
    """Return SEVERE console messages since the last call (reading the log clears it)."""
    try:
        entries = driver.get_log("browser")
    except Exception:
        return []
    return [e["message"] for e in entries
            if e.get("level") == "SEVERE" and "favicon.ico" not in e.get("message", "")]


def run_suite(driver, api: ApiClient, base_url: str, variant: str, triggered_by: str,
              max_attempts: int = 2, threshold: float = 0.6, live: bool = False,
              log: Callable[[str], None] = print) -> dict:
    run_id = api.start_run(variant, triggered_by, "chrome")
    log(f"Run #{run_id} started (UI {variant}, {len(TESTS)} tests)")

    healer = Healer(driver, api.get_fingerprints(), api.save_fingerprint, threshold=threshold)
    live_view = LiveView(driver, api) if live else None
    ctx = Context(driver, healer, base_url, variant, live_view)

    for fn in TESTS:
        name = fn.__name__
        log(f"RUNNING {name}")
        if live_view:
            live_view.test_name = name
        healer.events = []
        attempts, error, console, screenshot = 0, None, [], None
        started = time.perf_counter()

        while attempts < max_attempts:
            attempts += 1
            browser_errors(driver)  # clear the log left over from the previous test
            try:
                fn(ctx)
                error = None
                if live_view:
                    live_view.frame(note="Passed", force=True)
                break
            except Exception as exc:  # noqa: BLE001 - every failure must be reported
                error = exc
                console = browser_errors(driver)
                if live_view:
                    live_view.frame(note=f"Failed: {type(exc).__name__}", force=True)
                try:
                    screenshot = driver.get_screenshot_as_base64()
                except Exception:
                    screenshot = None

        duration_ms = int((time.perf_counter() - started) * 1000)
        if error is None:
            status = "healed" if healer.events else "passed"
            result = {"testName": name, "status": status, "durationMs": duration_ms, "attempts": attempts}
        else:
            status = "failed"
            result = {
                "testName": name, "status": status, "durationMs": duration_ms, "attempts": attempts,
                "errorType": type(error).__name__,
                "errorMessage": "".join(traceback.format_exception_only(type(error), error)).strip()[:4000],
                "rootCause": classify_failure(error, console, attempts),
                "consoleErrors": "\n".join(console) or None,
                "screenshotBase64": screenshot,
            }
        api.add_result(run_id, result)
        for ev in healer.events:
            api.add_healing(run_id, {"testName": name, "locatorKey": ev.locator_key,
                                     "oldLocator": ev.old_locator, "newLocator": ev.new_locator,
                                     "confidence": ev.confidence})

        flag = f" after {attempts} attempts" if attempts > 1 else ""
        healed = f", healed {len(healer.events)} locator(s)" if healer.events else ""
        log(f"  {status.upper():7} {name} ({duration_ms} ms{flag}{healed})")

    summary = api.finish_run(run_id)
    log(f"Run #{run_id} finished: {summary['passed']} passed, {summary['healed']} healed, "
        f"{summary['failed']} failed")
    return summary
