"""Selenium tests for the ShopLite demo app.

Locators are written for UI v1. When the app runs as v2 (refactored markup),
the Healer finds the moved elements again instead of failing.
"""
from selenium.webdriver.common.by import By
from selenium.webdriver.support import expected_conditions as EC
from selenium.webdriver.support.ui import WebDriverWait

from .runner import Context, test

# Page object: logical key -> CSS locator (as originally written for v1).
L = {
    "login.email": "#email",
    "login.password": "#password",
    "login.submit": "#login-btn",
    "login.error": "#login-error",
    "shop.welcome": "#welcome",
    "shop.search": "#search-box",
    "shop.products": "#product-list",
    "shop.recs_button": "#load-recs",
    "shop.recs_list": "#recs-list",
    "shop.coupon_input": "#coupon-input",
    "shop.coupon_apply": "#apply-coupon",
    "shop.coupon_status": "#coupon-status",
    "shop.cart_count": "#cart-count",
    "shop.cart_total": "#cart-total",
    "shop.checkout": "#checkout-btn",
    "shop.confirmation": "#order-confirmation",
}


def el(ctx: Context, key: str, timeout: float = 5.0):
    return ctx.find(key, L[key], timeout)


def login(ctx: Context, email="demo@shoplite.test", password="demo123"):
    ctx.open_app()
    el(ctx, "login.email").send_keys(email)
    el(ctx, "login.password").send_keys(password)
    el(ctx, "login.submit").click()


def wait(ctx: Context, seconds: float):
    return WebDriverWait(ctx.driver, seconds)


def add_to_cart(ctx: Context, sku: str):
    products = el(ctx, "shop.products")
    products.find_element(By.CSS_SELECTOR, f'button[data-sku="{sku}"]').click()


@test
def test_login_valid_user(ctx: Context):
    login(ctx)
    welcome = el(ctx, "shop.welcome")
    wait(ctx, 3).until(lambda d: welcome.is_displayed())
    assert "Welcome back" in welcome.text, f"Expected a welcome message, got '{welcome.text}'"


@test
def test_login_rejects_bad_password(ctx: Context):
    login(ctx, password="wrong-password")
    error = el(ctx, "login.error")
    wait(ctx, 3).until(lambda d: error.is_displayed())
    assert error.text == "Invalid email or password", f"Unexpected error text '{error.text}'"


@test
def test_search_filters_products(ctx: Context):
    login(ctx)
    el(ctx, "shop.search").send_keys("mouse")
    items = el(ctx, "shop.products").find_elements(By.CSS_SELECTOR, "li.product")
    names = [i.find_element(By.CSS_SELECTOR, ".product-name").text for i in items]
    assert names == ["Wireless Mouse"], f"Search for 'mouse' returned {names}"


@test
def test_add_items_updates_cart(ctx: Context):
    login(ctx)
    add_to_cart(ctx, "KB-01")
    add_to_cart(ctx, "MS-02")
    assert el(ctx, "shop.cart_count").text == "2"
    assert el(ctx, "shop.cart_total").text == "$83.50", el(ctx, "shop.cart_total").text


@test
def test_recommendations_load(ctx: Context):
    # Deliberately waits only 1.5 s while the app takes 0.2-2.6 s: a classic flaky test.
    login(ctx)
    el(ctx, "shop.recs_button").click()
    recs = el(ctx, "shop.recs_list")
    wait(ctx, 1.5).until(lambda d: len(recs.find_elements(By.CSS_SELECTOR, ".rec-item")) == 3)


@test
def test_coupon_applies_discount(ctx: Context):
    login(ctx)
    add_to_cart(ctx, "MN-04")
    el(ctx, "shop.coupon_input").send_keys("SAVE10")
    el(ctx, "shop.coupon_apply").click()
    status = el(ctx, "shop.coupon_status")
    wait(ctx, 3).until(lambda d: status.text and status.text != "Checking...")
    assert "applied" in status.text, f"Coupon not applied: '{status.text}'"
    assert el(ctx, "shop.cart_total").text == "$170.99"


@test
def test_checkout_confirms_order(ctx: Context):
    login(ctx)
    add_to_cart(ctx, "HD-03")
    el(ctx, "shop.checkout").click()
    confirmation = el(ctx, "shop.confirmation")
    wait(ctx, 3).until(EC.visibility_of(confirmation))
    assert confirmation.text.startswith("Order SL-"), f"Unexpected confirmation '{confirmation.text}'"
    assert el(ctx, "shop.cart_count").text == "0"
