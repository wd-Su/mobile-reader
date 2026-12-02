"""Exercise the embedded PDF outline, page fallback, and asynchronous destination resolution."""

import pymupdf
from playwright.sync_api import expect
from pdf_harness import PdfReaderTest


class PdfOutlineTest(PdfReaderTest):
    def open_outline(self):
        self.assertTrue(self.page.evaluate("reader.toggleContents()"))
        dialog = self.page.get_by_role("dialog", name="PDF 目录")
        expect(dialog).to_be_visible()
        return dialog

    def test_real_outline_jumps_to_scan_and_named_destination(self):
        zoom = self.page.locator(".pdf-toolbar").get_by_role("button", name="放大")
        for _ in range(3):
            zoom.click()
        before = self.page.evaluate("reader.diagnostics().zoom")
        outline = self.open_outline()
        outline.get_by_role("button", name="展开 Opening").click()
        outline.get_by_role("button", name="Scanned diagram", exact=True).click()
        expect(self.page.locator(".pdf-page")).to_have_attribute("data-pdf-page", "1")
        expect(self.page.locator(".pdf-bitmap")).to_be_visible()
        self.assertEqual(self.page.evaluate("reader.diagnostics().zoom"), before)
        # The destination is 400 PDF points below the top of a 440-point-wide page.
        width = self.page.locator(".pdf-page").evaluate("page => page.clientWidth")
        self.assertAlmostEqual(self.page.evaluate("reader.diagnostics().offset"), 400 * width / 440, delta=4)
        self.open_outline().get_by_role("button", name="Appendix", exact=True).click()
        expect(self.page.locator(".pdf-page")).to_have_attribute("data-pdf-page", "2")
        expect(self.page.locator(".pdf-bitmap")).to_be_visible()

    def test_page_input_and_back_on_document_without_outline(self):
        self.open_outline()
        self.open_pdf("scan")
        outline = self.open_outline()
        expect(outline).to_contain_text("没有内嵌目录")
        outline.get_by_role("button", name="按页码跳转").click()
        jump = self.page.get_by_role("dialog", name="跳转到页码")
        expect(jump.get_by_role("spinbutton")).to_be_focused()
        jump.get_by_role("spinbutton").fill("1")
        jump.get_by_role("button", name="跳转", exact=True).click()
        expect(jump).not_to_be_visible()
        self.page.get_by_role("button", name="跳转到页码").click()
        jump.get_by_role("button", name="查看目录").click()
        expect(outline).to_contain_text("没有内嵌目录")
        self.assertTrue(self.page.evaluate("reader.handleBack()"))
        expect(outline).not_to_be_visible()

    def test_printed_internal_link_shares_page_with_selection_and_notes(self):
        control = self.page.get_by_role("link", name="Reading sample for the PDF regression tests.")
        expect(control).to_be_visible()
        text = self.page.locator(".pdf-text-layer").get_by_text("Reading sample for the PDF regression tests.")
        expect(text).to_be_visible()
        area = text.bounding_box()
        x, y = area["x"] + 5, area["y"] + area["height"] / 2
        # Dragging the text under the link must leave the selection available.
        self.page.mouse.move(x, y)
        self.page.mouse.down()
        self.page.mouse.move(x + 54, y, steps=6)
        self.page.mouse.up()
        self.assertTrue(self.page.evaluate("getSelection().toString().trim()"))
        self.assertEqual(self.page.evaluate("reader.diagnostics().page"), 0)
        self.page.evaluate("readerAnnotations.addPointNote()")
        self.page.touchscreen.tap(x, y)
        editor = self.page.get_by_role("dialog", name="编辑批注")
        expect(editor).to_be_visible()
        editor.get_by_role("button", name="取消").click()
        # With the text layer off the very same hotspot works over the raster.
        self.page.get_by_role("button", name="选择 PDF 文字").click()
        self.page.touchscreen.tap(x, y)
        expect(self.page.locator(".pdf-page")).to_have_attribute("data-pdf-page", "1")
        expect(self.page.locator(".pdf-bitmap")).to_be_visible()
        expect(control).to_have_count(0)

    def test_rotated_crop_bad_entries_and_cancelled_lookup(self):
        with pymupdf.open() as fixture:
            page = fixture.new_page(width=250, height=340)
            fixture.xref_set_key(page.xref, "MediaBox", "[-30 0 220 340]")
            fixture.xref_set_key(page.xref, "CropBox", "[-10 20 190 320]")
            page.set_rotation(90)
            rotated = list(fixture.tobytes())
        self.page.evaluate("""async data => {
          const lib = await import('./vendor/pdfjs/pdf.min.mjs');
          lib.GlobalWorkerOptions.workerSrc = new URL('./vendor/pdfjs/pdf.worker.min.mjs', location.href).href;
          const doc = await lib.getDocument({data: Uint8Array.from(data)}).promise;
          const pdfPage = await doc.getPage(1);
          window.outlineCalls = {loads: 0, targets: [], anchors: 0};
          const pdf = {
            getOutline: async () => { outlineCalls.loads++; return [
              {title: 'Invalid page', dest: [19, {name:'Fit'}]},
              {title: 'Rotated point', dest: [1, {name:'XYZ'}, 20, 260, null]},
              {title: 'Rotated rectangle', dest: [0, {name:'FitR'}, 5, 40, 50, 90]},
              {title: 'Slow lookup', dest: 'slow'}]; },
            getDestination: () => new Promise(resolve => { window.finishLookup = resolve; }),
            getPage: async () => {outlineCalls.anchors++; return pdfPage;},
          };
          window.outlineProbe = pdfOutline.create({loadDocument: async () => pdf, pageCount: 2,
            navigate: target => outlineCalls.targets.push(target), openPageJump: () => {}});
          document.body.append(outlineProbe.element); outlineProbe.open();
        }""", rotated)
        dialog = self.page.get_by_role("dialog", name="PDF 目录")
        dialog.get_by_role("button", name="Invalid page").click()
        expect(dialog).to_contain_text("此目录项无法定位")
        dialog.get_by_role("button", name="Rotated point").click()
        expect(dialog).not_to_be_visible()
        point = self.page.evaluate("outlineCalls.targets[0]")
        self.assertEqual(point["index"], 1)
        self.assertAlmostEqual(point["x"], .8)
        self.assertAlmostEqual(point["y"], .1)
        self.page.evaluate("outlineProbe.open()")
        dialog.get_by_role("button", name="Rotated point").click()
        expect(dialog).not_to_be_visible()
        self.assertEqual(self.page.evaluate("[outlineCalls.loads, outlineCalls.anchors]"), [1, 1])
        self.page.evaluate("outlineProbe.open()")
        dialog.get_by_role("button", name="Rotated rectangle").click()
        expect(dialog).not_to_be_visible()
        rect = self.page.evaluate("outlineCalls.targets[2]")
        self.assertAlmostEqual(rect["x"], 20 / 300)
        self.assertAlmostEqual(rect["y"], 15 / 300)
        self.page.evaluate("outlineProbe.open()")
        dialog.get_by_role("button", name="Slow lookup").click()
        self.page.evaluate("""async () => {
          outlineProbe.close(); outlineProbe.element.remove();
          finishLookup([1,{name:'Fit'}]); await new Promise(resolve => setTimeout(resolve, 0));
        }""")
        self.assertEqual(self.page.evaluate("outlineCalls.targets.length"), 3)
