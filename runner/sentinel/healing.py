"""Self-healing element lookup.

Idea: every time a locator works, we save a *fingerprint* of the element it found
(tag, type, visible text, placeholder, aria-label, id, name, classes, nearest
ancestor id) in SQL Server. When the locator later stops matching (the UI was
refactored), we score every candidate element on the page against the saved
fingerprint and, if the best match is confident enough, use it, record a healing
event and update the stored fingerprint and locator.

The scoring functions are pure Python so they can be unit-tested without a browser.
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from difflib import SequenceMatcher
from typing import Callable, Optional

from selenium.common.exceptions import NoSuchElementException, TimeoutException
from selenium.webdriver.common.by import By
from selenium.webdriver.support import expected_conditions as EC
from selenium.webdriver.support.ui import WebDriverWait

# Relative importance of each attribute when comparing two elements.
WEIGHTS = {
    "tag": 2.0,
    "type": 1.5,
    "text": 3.0,
    "placeholder": 2.0,
    "ariaLabel": 2.0,
    "id": 1.5,
    "name": 1.5,
    "classes": 1.0,
    "ancestorId": 1.5,
}
DEFAULT_THRESHOLD = 0.60

# JavaScript run in the page. Returns the fingerprint of one element, or of every
# candidate element, together with a unique CSS selector for each.
_JS_HELPERS = r"""
function cssPath(el) {
  if (el.id && document.querySelectorAll('#' + CSS.escape(el.id)).length === 1) return '#' + CSS.escape(el.id);
  if (el.name) {
    const sel = el.tagName.toLowerCase() + '[name="' + el.name + '"]';
    if (document.querySelectorAll(sel).length === 1) return sel;
  }
  const parts = [];
  let node = el;
  while (node && node.nodeType === 1 && node !== document.body) {
    if (node.id && document.querySelectorAll('#' + CSS.escape(node.id)).length === 1) {
      parts.unshift('#' + CSS.escape(node.id));
      return parts.join(' > ');
    }
    let i = 1, sib = node;
    while ((sib = sib.previousElementSibling)) if (sib.tagName === node.tagName) i++;
    parts.unshift(node.tagName.toLowerCase() + ':nth-of-type(' + i + ')');
    node = node.parentElement;
  }
  return 'body > ' + parts.join(' > ');
}
function fingerprint(el) {
  let anc = el.parentElement, ancestorId = '';
  while (anc && anc !== document.body) { if (anc.id) { ancestorId = anc.id; break; } anc = anc.parentElement; }
  return {
    tag: el.tagName.toLowerCase(),
    type: el.getAttribute('type') || '',
    text: (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 120),
    placeholder: el.getAttribute('placeholder') || '',
    ariaLabel: el.getAttribute('aria-label') || '',
    id: el.id || '',
    name: el.getAttribute('name') || '',
    classes: (el.getAttribute('class') || '').trim(),
    ancestorId: ancestorId,
    selector: cssPath(el)
  };
}
"""
JS_FINGERPRINT = _JS_HELPERS + "return fingerprint(arguments[0]);"
JS_CANDIDATES = _JS_HELPERS + r"""
const tag = arguments[0];
let els = Array.from(document.getElementsByTagName(tag));
if (els.length === 0) els = Array.from(document.querySelectorAll('input,button,a,select,textarea,[role]'));
return els.slice(0, 300).map(fingerprint);
"""


# ---------------------------------------------------------------- scoring

def tokens(value: str) -> set[str]:
    """Split ids/classes/text into lowercase words: 'loginBtn-primary' -> {login, btn, primary}."""
    value = re.sub(r"([a-z0-9])([A-Z])", r"\1 \2", value or "")
    return {t for t in re.split(r"[^a-zA-Z0-9]+", value.lower()) if t}


def text_similarity(a: str, b: str) -> float:
    a, b = (a or "").strip().lower(), (b or "").strip().lower()
    if not a and not b:
        return 1.0
    if not a or not b:
        return 0.0
    ta, tb = tokens(a), tokens(b)
    jaccard = len(ta & tb) / len(ta | tb) if ta | tb else 0.0
    return max(SequenceMatcher(None, a, b).ratio(), jaccard)


def token_similarity(a: str, b: str) -> float:
    ta, tb = tokens(a), tokens(b)
    if not ta and not tb:
        return 1.0
    if not ta or not tb:
        return 0.0
    return len(ta & tb) / len(ta | tb)


def similarity(old: dict, cand: dict) -> float:
    """Weighted similarity in [0, 1] between a stored fingerprint and a candidate.

    Only attributes the old element actually had count towards the score, so an
    element without a placeholder is not penalised for still not having one.
    """
    total = earned = 0.0
    for attr, weight in WEIGHTS.items():
        old_val = old.get(attr, "") or ""
        if attr not in ("tag", "type") and not old_val:
            continue
        new_val = cand.get(attr, "") or ""
        if attr in ("tag", "type"):
            score = 1.0 if old_val == new_val else 0.0
        elif attr in ("id", "name", "classes", "ancestorId"):
            score = token_similarity(old_val, new_val)
        else:
            score = text_similarity(old_val, new_val)
        total += weight
        earned += weight * score
    return earned / total if total else 0.0


def best_match(old: dict, candidates: list[dict]) -> tuple[Optional[dict], float]:
    best, best_score = None, 0.0
    for cand in candidates:
        s = similarity(old, cand)
        if s > best_score:
            best, best_score = cand, s
    return best, best_score


# ---------------------------------------------------------------- driver wrapper

@dataclass
class HealingEvent:
    locator_key: str
    old_locator: str
    new_locator: str
    confidence: float


class Healer:
    """Finds elements by a logical key (e.g. 'login.submit') with self-healing."""

    def __init__(self, driver, fingerprints: dict[str, dict],
                 save_fingerprint: Callable[[str, str, dict], None],
                 threshold: float = DEFAULT_THRESHOLD, primary_timeout: float = 1.0):
        self.driver = driver
        self.fingerprints = fingerprints          # key -> {"locator": str, "fingerprint": dict}
        self.save_fingerprint = save_fingerprint  # persists to SQL Server via the API
        self.threshold = threshold
        self.primary_timeout = primary_timeout
        self.events: list[HealingEvent] = []      # healing done during the current test

    def _try(self, css: str, timeout: float):
        try:
            return WebDriverWait(self.driver, timeout).until(
                EC.presence_of_element_located((By.CSS_SELECTOR, css)))
        except TimeoutException:
            return None

    def _remember(self, key: str, css: str, element) -> None:
        fp = self.driver.execute_script(JS_FINGERPRINT, element)
        fp.pop("selector", None)
        stored = self.fingerprints.get(key)
        if stored and stored["locator"] == css and stored["fingerprint"] == fp:
            return
        self.fingerprints[key] = {"locator": css, "fingerprint": fp}
        self.save_fingerprint(key, css, fp)

    def find(self, key: str, css: str, timeout: float = 5.0):
        stored = self.fingerprints.get(key)

        # 1. A locator that was healed earlier, if different from the one in the test code.
        if stored and stored["locator"] != css:
            el = self._try(stored["locator"], self.primary_timeout)
            if el is not None:
                self._remember(key, stored["locator"], el)
                return el

        # 2. The locator written in the test. Without a fingerprint we cannot heal,
        #    so give it the full timeout.
        el = self._try(css, self.primary_timeout if stored else timeout)
        if el is not None:
            self._remember(key, css, el)
            return el

        if not stored:
            raise NoSuchElementException(f"[{key}] no element for '{css}' and no fingerprint to heal from")

        # 3. Heal: score every candidate of the same tag against the fingerprint.
        old = stored["fingerprint"]
        candidates = self.driver.execute_script(JS_CANDIDATES, old.get("tag", "*"))
        match, score = best_match(old, candidates)
        if match is None or score < self.threshold:
            raise NoSuchElementException(
                f"[{key}] locator '{css}' broke and self-healing found no confident match "
                f"(best score {score:.2f} < {self.threshold:.2f})")

        new_css = match["selector"]
        el = self.driver.find_element(By.CSS_SELECTOR, new_css)
        self.events.append(HealingEvent(key, stored["locator"], new_css, round(score, 2)))
        self._remember(key, new_css, el)
        return el
