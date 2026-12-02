"""Unit tests for the self-healing scorer and the failure classifier (no browser needed).
Run from the runner folder:  py -m unittest discover -s tests -v
"""
import unittest

from selenium.common.exceptions import NoSuchElementException, TimeoutException

from sentinel.diagnostics import classify_failure
from sentinel.healing import best_match, similarity, text_similarity, tokens

LOGIN_BTN_V1 = {"tag": "button", "type": "button", "text": "Log in", "placeholder": "", "ariaLabel": "",
                "id": "login-btn", "name": "", "classes": "btn btn-primary", "ancestorId": "login-section"}
LOGIN_BTN_V2 = {**LOGIN_BTN_V1, "id": "signin-submit", "text": "Sign in",
                "classes": "btn btn-primary btn-signin", "selector": "#signin-submit"}
CHECKOUT_V2 = {"tag": "button", "type": "button", "text": "Place your order", "placeholder": "",
               "ariaLabel": "", "id": "place-order", "name": "", "classes": "btn btn-primary btn-checkout",
               "ancestorId": "shop-section", "selector": "#place-order"}
EMAIL_V1 = {"tag": "input", "type": "email", "text": "", "placeholder": "you@example.com", "ariaLabel": "",
            "id": "email", "name": "email", "classes": "", "ancestorId": "login-section"}
EMAIL_V2 = {**EMAIL_V1, "id": "user-email", "name": "userEmail", "selector": "#user-email"}
PASSWORD_V2 = {"tag": "input", "type": "password", "text": "", "placeholder": "Password", "ariaLabel": "",
               "id": "user-pass", "name": "userPassword", "classes": "", "ancestorId": "login-section",
               "selector": "#user-pass"}


class TokenTests(unittest.TestCase):
    def test_splits_camel_case_and_separators(self):
        self.assertEqual(tokens("userEmail-field_2"), {"user", "email", "field", "2"})

    def test_text_similarity_bounds(self):
        self.assertEqual(text_similarity("", ""), 1.0)
        self.assertEqual(text_similarity("Log in", ""), 0.0)
        self.assertGreater(text_similarity("Log in", "Sign in"), 0.6)


class SimilarityTests(unittest.TestCase):
    def test_identical_element_scores_one(self):
        self.assertAlmostEqual(similarity(EMAIL_V1, EMAIL_V1), 1.0)

    def test_renamed_button_beats_other_buttons(self):
        match, score = best_match(LOGIN_BTN_V1, [CHECKOUT_V2, LOGIN_BTN_V2])
        self.assertIs(match, LOGIN_BTN_V2)
        self.assertGreaterEqual(score, 0.6)

    def test_email_not_confused_with_password(self):
        match, _ = best_match(EMAIL_V1, [PASSWORD_V2, EMAIL_V2])
        self.assertIs(match, EMAIL_V2)

    def test_unrelated_element_scores_low(self):
        self.assertLess(similarity(EMAIL_V1, CHECKOUT_V2), 0.3)

    def test_empty_candidate_list(self):
        self.assertEqual(best_match(EMAIL_V1, []), (None, 0.0))


class ClassifierTests(unittest.TestCase):
    def test_console_error_wins(self):
        cause = classify_failure(AssertionError("x"), ["CouponService: 503"], 1)
        self.assertIn("console", cause)

    def test_timeout_after_retry_is_flagged_flaky(self):
        self.assertIn("flaky", classify_failure(TimeoutException(), [], 2))

    def test_healing_failure(self):
        err = NoSuchElementException("locator broke and self-healing found no confident match")
        self.assertIn("UI change", classify_failure(err, [], 1))


if __name__ == "__main__":
    unittest.main()
