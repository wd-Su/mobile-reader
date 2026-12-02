from playwright.sync_api import expect

from pdf_harness import PdfReaderTest


class PdfToolbarTest(PdfReaderTest):
    def test_navigation_and_zoom_controls_stay_on_one_line(self):
        toolbar = self.page.locator(".pdf-toolbar")
        page_button = toolbar.get_by_role("button", name="跳转到页码")
        for width in (320, 360, 412):
            with self.subTest(width=width):
                self.page.set_viewport_size({"width": width, "height": 720})
                page_button.evaluate("b => b.textContent = '1234 / 5678'")
                layout = toolbar.evaluate("""bar => {
                    const boxes = [...bar.querySelectorAll('button')].map(b => b.getBoundingClientRect());
                    return {tops: boxes.map(b => b.top), heights: boxes.map(b => b.height),
                        width: bar.clientWidth, scroll: bar.scrollWidth,
                        documentWidth: document.documentElement.scrollWidth};
                }""")
                self.assertLess(max(layout["tops"]) - min(layout["tops"]), 1)
                self.assertGreaterEqual(min(layout["heights"]), 44)
                self.assertLessEqual(layout["scroll"], layout["width"] + 1)
                self.assertLessEqual(layout["documentWidth"], width + 1)
        self.page.set_viewport_size({"width": 240, "height": 620})
        toolbar.get_by_role("button", name="适合页面宽度").scroll_into_view_if_needed()
        self.assertLessEqual(self.page.evaluate("document.documentElement.scrollWidth"), 241)
        self.assertGreater(toolbar.evaluate("bar => bar.scrollWidth - bar.clientWidth"), 0)
        page_button.click()
        expect(self.page.get_by_role("dialog", name="跳转到页码")).to_be_visible()
