"""Command line entry point:  py -m sentinel --variant v2 --headless"""
from __future__ import annotations

import argparse
import os
import sys

from selenium import webdriver
from selenium.webdriver.chrome.service import Service

from . import shop_suite  # noqa: F401  (registers the tests)
from .api_client import ApiClient, ApiError
from .runner import run_suite


def make_driver(headless: bool) -> webdriver.Chrome:
    options = webdriver.ChromeOptions()
    if headless:
        options.add_argument("--headless=new")
    options.add_argument("--window-size=1280,900")
    options.set_capability("goog:loggingPrefs", {"browser": "ALL"})
    # In Docker we use the distro's Chromium + chromedriver and must disable the sandbox.
    binary, driver_path = os.environ.get("SENTINEL_CHROME_BINARY"), os.environ.get("SENTINEL_CHROMEDRIVER")
    if binary:
        options.binary_location = binary
        options.add_argument("--no-sandbox")
        options.add_argument("--disable-dev-shm-usage")
    service = Service(executable_path=driver_path) if driver_path else Service()
    return webdriver.Chrome(options=options, service=service)  # else Selenium Manager finds chromedriver


def main(argv=None) -> int:
    p = argparse.ArgumentParser(description="Run the Sentinel QA Selenium suite")
    p.add_argument("--api", default="http://localhost:5080", help="Sentinel QA API base URL")
    p.add_argument("--app", default=None, help="Base URL of the app under test (default: same as --api)")
    p.add_argument("--variant", choices=["v1", "v2", "custom"], default="v1", help="v2 = refactored markup, custom = UI Lab renames")
    p.add_argument("--headless", action="store_true")
    p.add_argument("--attempts", type=int, default=2, help="max attempts per test (retries expose flakiness)")
    p.add_argument("--threshold", type=float, default=0.6, help="minimum similarity for self-healing (0-1)")
    p.add_argument("--live", action="store_true", help="stream highlighted screenshots to the dashboard")
    p.add_argument("--triggered-by", default="cli")
    args = p.parse_args(argv)

    sys.stdout.reconfigure(line_buffering=True)
    api = ApiClient(args.api)
    driver = make_driver(args.headless)
    try:
        summary = run_suite(driver, api, args.app or args.api, args.variant, args.triggered_by,
                            max_attempts=args.attempts, threshold=args.threshold, live=args.live)
    except ApiError as e:
        print(f"ERROR: {e}", file=sys.stderr)
        return 2
    finally:
        driver.quit()
    return 1 if summary["failed"] else 0


if __name__ == "__main__":
    sys.exit(main())
