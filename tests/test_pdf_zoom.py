"""Exercise PDF pinch, native scrolling, selection and search against the shipped reader."""

from pdf_harness import PdfReaderTest
from playwright.sync_api import expect


class PdfZoomTest(PdfReaderTest):
    def touch(self, kind, *points):
        self.cdp.send("Input.dispatchTouchEvent", {
            "type": kind,
            "touchPoints": [{"id": i + 1, "x": x, "y": y} for i, (x, y) in enumerate(points)],
        })
        self.page.evaluate("() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")

    def ready(self):
        self.cdp = self.page.context.new_cdp_session(self.page)
        expect(self.page.locator(".pdf-text-layer span").first).to_be_attached()
        self.page.evaluate("""() => {
          window.originalBitmap = document.querySelector('.pdf-bitmap');
          window.originalSpan = document.querySelector('.pdf-text-layer span');
        }""")

    def bounds(self):
        return self.page.locator(".pdf-page").bounding_box()

    def test_pinch_tracks_midpoint_and_sharpens_once(self):
        self.ready()
        before = self.bounds()
        original_src = self.page.locator(".pdf-bitmap").get_attribute("src")
        count = len(self.bitmap_requests)
        self.touch("touchStart", (100, 330), (200, 330))
        for distance in [120, 147, 179]:
            self.touch("touchMove", (162 - distance / 2, 340), (162 + distance / 2, 340))
            visual = self.bounds()
            self.assertAlmostEqual(visual["width"] / before["width"], distance / 100, delta=.025)
            self.assertAlmostEqual((150 - before["x"]) / before["width"],
                                   (162 - visual["x"]) / visual["width"], delta=.005)
            self.assertAlmostEqual((330 - before["y"]) / before["height"],
                                   (340 - visual["y"]) / visual["height"], delta=.005)
            self.assertTrue(self.page.evaluate("originalBitmap === document.querySelector('.pdf-bitmap')"))
            self.assertTrue(self.page.evaluate("originalSpan === document.querySelector('.pdf-text-layer span')"))
        self.assertEqual(len(self.bitmap_requests), count)
        self.touch("touchEnd")
        expect(self.page.locator(".pdf-bitmap")).not_to_have_attribute("src", original_src)
        self.assertEqual(len(self.bitmap_requests), count + 1)
        committed = self.bounds()
        self.assertAlmostEqual(committed["x"], visual["x"], delta=1.5)
        self.assertAlmostEqual(committed["y"], visual["y"], delta=1.5)
        self.assertAlmostEqual(self.page.evaluate("reader.diagnostics().zoom"), 1.79, delta=.025)
        self.assertTrue(self.page.evaluate("originalSpan === document.querySelector('.pdf-text-layer span')"))
        # The next button round-trip snaps to the next preset, without losing the text nodes.
        toolbar = self.page.locator(".pdf-toolbar")
        toolbar.get_by_role("button", name="放大", exact=True).click()
        self.assertAlmostEqual(self.page.evaluate("reader.diagnostics().zoom"), 2)
        toolbar.get_by_role("button", name="缩小", exact=True).click()
        self.assertAlmostEqual(self.page.evaluate("reader.diagnostics().zoom"), 1.6)
        toolbar.get_by_role("button", name="适合页面宽度").click()
        self.assertAlmostEqual(self.bounds()["width"], before["width"], delta=1)
        self.assertEqual(self.page.locator(".pdf-stage").evaluate("el=>el.scrollLeft"), 0)

    def test_search_geometry_panning_and_page_change_during_pinch(self):
        self.ready()
        self.page.evaluate("pdfSession.zoomBy(1)")
        found = self.page.evaluate("""async () => {
          const span = Array.from(document.querySelectorAll('.pdf-text-layer span')).find(s => s.textContent.trim().length > 2);
          const hit = (await pdfSession.search(span.textContent.trim())).results[0];
          return pdfSession.goToMatch(hit);
        }""")
        self.assertTrue(found)
        error = self.page.evaluate("""() => {
          const mark = document.querySelector('.pdf-search-hit').getBoundingClientRect();
          const node = Array.from(document.querySelectorAll('.pdf-text-layer span')).find(s => s.textContent.trim().length > 2);
          const range = document.createRange(); range.selectNodeContents(node);
          getSelection().removeAllRanges(); getSelection().addRange(range);
          const selected = getSelection().toString();
          const rect = range.getBoundingClientRect();
          getSelection().removeAllRanges();
          return [Math.abs(mark.left - rect.left), Math.abs(mark.top - rect.top), selected];
        }""")
        self.assertLess(error[0], 2)
        self.assertLess(error[1], 2)
        self.assertTrue(error[2].strip())
        self.page.evaluate("pdfSession.goTo(0, 24, 40)")
        self.assertAlmostEqual(self.page.locator(".pdf-stage").evaluate("el=>el.scrollLeft"), 50, delta=1)
        self.assertAlmostEqual(self.page.evaluate("reader.diagnostics().offset"), 24, delta=1)
        self.touch("touchStart", (100, 320), (200, 320))
        self.touch("touchMove", (80, 320), (220, 320))
        self.page.evaluate("pdfSession.goTo(1, 0, 0)")
        self.touch("touchEnd")
        expect(self.page.locator(".pdf-bitmap")).to_have_attribute("alt", "第 2 页")
        self.assertAlmostEqual(self.page.evaluate("reader.diagnostics().zoom"), 1.25)
        self.assertEqual(self.page.locator(".pdf-stage").evaluate("el=>el.scrollLeft"), 0)
        self.assertFalse(self.page.locator(".pdf-stage").evaluate("el=>el.classList.contains('is-pinching')"))

    def test_cancel_commits_visible_scale_on_scanned_page(self):
        self.open_pdf("scan")
        expect(self.page.locator(".pdf-bitmap")).to_be_visible()
        self.cdp = self.page.context.new_cdp_session(self.page)
        self.touch("touchStart", (100, 320), (200, 320))
        self.touch("touchMove", (82, 320), (218, 320))
        self.touch("touchCancel")
        self.assertAlmostEqual(self.page.evaluate("reader.diagnostics().zoom"), 1.36, delta=.025)
        self.assertFalse(self.page.locator(".pdf-stage").evaluate("el=>el.classList.contains('is-pinching')"))
        before = self.page.locator(".pdf-stage").evaluate("el=>el.scrollLeft")
        self.touch("touchStart", (220, 320))
        self.touch("touchMove", (175, 320))
        self.touch("touchMove", (140, 320))
        self.touch("touchEnd")
        self.assertGreater(self.page.locator(".pdf-stage").evaluate("el=>el.scrollLeft"), before + 8)
        self.assertEqual(self.page.evaluate("reader.diagnostics().page"), 0)
