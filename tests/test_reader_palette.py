"""Check the WebView palette controls and the colors passed to the Android bridge."""

import os
from pathlib import Path
import unittest
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


ASSETS = Path(__file__).resolve().parents[1] / "app/src/main/assets/reader"
URL = "https://reader.test/index.html"


def contrast(first, second):
    def luminance(color):
        values = [int(color[i:i + 2], 16) / 255 for i in (1, 3, 5)]
        r, g, b = [v / 12.92 if v <= .04045 else ((v + .055) / 1.055) ** 2.4 for v in values]
        return .2126 * r + .7152 * g + .0722 * b
    lo, hi = sorted((luminance(first), luminance(second)))
    return (hi + .05) / (lo + .05)


class ReaderPaletteTest(unittest.TestCase):
    def setUp(self):
        pw = sync_playwright().start()
        self.addCleanup(pw.stop)
        browser = pw.chromium.launch(executable_path=os.environ.get("CHROMIUM_PATH"))
        self.addCleanup(browser.close)
        self.page = browser.new_page(viewport={"width": 360, "height": 720})
        self.page.add_init_script("window.ReaderHost={setReaderPalette:json=>window.palette=JSON.parse(json)}")

        def resource(route):
            path = urlsplit(route.request.url).path
            if path == "/document/text":
                route.fulfill(body="[文中链接](https://example.org)\n\n原文", content_type="text/plain;charset=utf-8")
            elif path == "/backup/fingerprint":
                route.fulfill(json={})
            else:
                route.fulfill(path=ASSETS / path.lstrip("/"))
        self.page.route("https://reader.test/**", resource)
        self.open()

    def open(self):
        self.page.goto(URL)
        self.page.evaluate("reader.open({id:'fixture',title:'测试',format:'markdown'})")
        self.page.evaluate("reader.openTools()")
        self.page.locator("#reader-palette summary").click()

    def test_surface_colors_and_restore(self):
        self.page.get_by_role("radio", name="玫红").check()
        colors = self.page.evaluate("palette")
        self.assertNotEqual(colors["light"]["accent"], "#236858")
        self.assertNotEqual(colors["dark"]["text"], "#E3E5DC")
        for mode in ["light", "dark"]:
            self.page.evaluate("dark=>reader.setDark(dark)", mode == "dark")
            actual = self.page.evaluate("""() => {
                const read = (s, key, pseudo) => getComputedStyle(document.querySelector(s),pseudo)[key];
                const rail = document.querySelector('#fast-scroll');
                rail.className = 'is-scrolling';
                const quiet = read('#fast-scroll-thumb','backgroundColor','::before');
                rail.classList.add('is-fast');
                return {text:read('#book','color'), link:read('#book a','color'),
                    button:read('#next','color'), border:read('#next','borderTopColor'), quiet,
                    fast:read('#fast-scroll-thumb','backgroundColor','::before')};
            }""")
            for key, role in {"text":"text", "link":"accent", "button":"accent", "border":"line",
                              "quiet":"accent", "fast":"accent"}.items():
                color = colors[mode][role]
                rgb = tuple(int(color[i:i + 2], 16) for i in (1, 3, 5))
                self.assertEqual(actual[key], f"rgb{rgb}")
        self.open()
        expect(self.page.get_by_role("radio", name="玫红")).to_be_checked()
        self.assertEqual(self.page.evaluate("palette"), colors)
        self.page.get_by_role("radio", name="松绿").check()
        self.assertEqual(self.page.evaluate("palette.light.accent"), "#236858")

    def test_custom_validation_and_contrast(self):
        self.page.get_by_role("radio", name="自定义").check()
        field = self.page.get_by_role("textbox", name="色值")
        field.fill("#XX")
        field.press("Enter")
        expect(field).to_have_attribute("aria-invalid", "true")
        for color in ["ffffff", "#000000", "#FFFF00", "#111133"]:
            field.fill(color)
            self.page.get_by_role("button", name="应用").click()
            for mode in self.page.evaluate("[palette.light, palette.dark]"):
                for surface in ["paper", "shade"]:
                    for role in ["text", "muted", "accent"]:
                        self.assertGreaterEqual(contrast(mode[surface], mode[role]), 4.5)
        self.open()
        expect(self.page.get_by_role("radio", name="自定义")).to_be_checked()
        expect(field).to_have_value("#111133")
        self.assertTrue(self.page.evaluate("document.querySelector('#reading-tools').scrollWidth <= innerWidth"))

    def test_cold_start_prefers_the_last_native_choice(self):
        self.page.get_by_role("radio", name="藤紫").check()
        # WebView storage can lag behind native settings when Android stops the process.
        self.page.add_init_script("""localStorage.setItem('reader.palette.v1', '{"id":"green"}');
            Object.defineProperty(window, 'ReaderHost', {configurable:true, get: () => ({
                getReaderPaletteChoice: () => '{"id":"purple","customColor":"#123456"}',
                setReaderPalette: json => window.palette = JSON.parse(json)
            })});""")
        self.open()
        expect(self.page.get_by_role("radio", name="藤紫")).to_be_checked()
        self.assertEqual(self.page.evaluate("palette.choice"), {"id":"purple", "customColor":"#123456"})
