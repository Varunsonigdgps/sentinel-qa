"""Turns a raw test failure into a short, human-readable probable root cause."""
from __future__ import annotations


def classify_failure(error: BaseException, console_errors: list[str], attempts: int) -> str:
    name = type(error).__name__
    message = str(error)

    if console_errors:
        first = console_errors[0]
        return f"Application error in the browser console: {first[:160]}"
    if name == "NoSuchElementException" and "self-healing" in message:
        return ("Locator broken by a UI change and no confident replacement was found; "
                "update the page object or lower the healing threshold")
    if name == "NoSuchElementException":
        return "Element not found: wrong locator or the page did not reach the expected state"
    if name == "TimeoutException":
        hint = " (passed on retry before: timing-dependent, likely flaky)" if attempts > 1 else ""
        return f"Timed out waiting for the page: slow or asynchronous loading{hint}"
    if name == "ElementClickInterceptedException":
        return "Another element covered the target when clicking (overlay, animation or layout shift)"
    if name == "StaleElementReferenceException":
        return "Page re-rendered between finding and using the element; re-locate it before acting"
    if name == "AssertionError":
        return f"Application behaviour differs from expectation: {message[:160]}"
    if name in ("WebDriverException", "SessionNotCreatedException"):
        return "Browser or driver problem, not an application bug"
    return f"Unexpected {name}: {message[:160]}"
