import unittest

from playwright.sync_api import expect

from pdf_harness import PdfReaderTest


class PdfPointNotesTest(PdfReaderTest):
    def setUp(self):
        super().setUp()
        self.touch = self.page.context.new_cdp_session(self.page)
        self.addCleanup(self.touch.detach)
        self.pin = self.page.locator(".reader-pdf-note-pin")
        self.editor = self.page.get_by_role("dialog", name="编辑批注")

    def create_note(self):
        page_rect = self.page.locator(".pdf-page").bounding_box()
        self.page.evaluate("readerAnnotations.addPointNote()")
        self.page.touchscreen.tap(page_rect["x"] + .4 * page_rect["width"], page_rect["y"] + 140)
        self.editor.get_by_label("笔记内容").fill("这一处")
        self.editor.get_by_role("button", name="保存").click()
        expect(self.pin).to_be_visible()
        return self.note()

    def note(self):
        return self.page.evaluate("readerAnnotations.records().find(r => r.kind === 'point')")

    def send_touch(self, kind, *points):
        self.touch.send("Input.dispatchTouchEvent", {"type": kind, "touchPoints": [
            {"id": i + 1, "x": p[0], "y": p[1]} for i, p in enumerate(points)]})

    def press(self, hold=True):
        self.page.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")
        box = self.pin.bounding_box()
        x, y = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
        self.send_touch("touchStart", (x, y))
        if hold:
            expect(self.page.locator(".reader-pdf-note-pin.is-moving")).to_be_visible()
        return x, y

    def test_move_at_zoom_preserves_record_backup_and_reopen(self):
        original = self.create_note()
        self.pin.tap()
        expect(self.editor.get_by_label("笔记内容")).to_have_value("这一处")
        self.editor.get_by_role("button", name="取消").click()
        self.page.evaluate("pdfSession.zoomBy(1)")
        self.page.evaluate("id => readerAnnotations.jumpTo(id)", original["id"])
        scroll = self.page.locator(".pdf-stage").evaluate("s => (s.scrollTop = 50, s.scrollTop)")
        self.assertGreater(scroll, 0)
        expect(self.pin).to_be_visible()
        rect = self.page.locator(".pdf-page").bounding_box()
        x, y = self.press()
        self.send_touch("touchMove", (x + 34, y + 42))
        self.send_touch("touchEnd")
        expect(self.page.locator(".reader-annotation-toast")).to_have_text("笔记位置已保存")
        moved = self.note()
        for field in ["id", "createdAt", "kind", "note", "color", "style"]:
            self.assertEqual(original[field], moved[field])
        self.assertGreater(moved["updatedAt"], original["updatedAt"])
        self.assertAlmostEqual(moved["anchor"]["x"], original["anchor"]["x"] + 34 / rect["width"], delta=.006)
        self.assertAlmostEqual(moved["anchor"]["y"], original["anchor"]["y"] + 42 / rect["height"], delta=.006)
        backup = self.page.evaluate("readerAnnotationBackup.exportData()")
        matches = [r for book in backup["books"] for r in book["records"] if r["id"] == moved["id"]]
        self.assertEqual([r["anchor"] for r in matches], [moved["anchor"]])
        self.page.reload()
        self.open_pdf()
        self.assertEqual(self.note()["anchor"], moved["anchor"])
        self.assertTrue(self.page.evaluate("id => readerAnnotations.jumpTo(id)", moved["id"]))
        expect(self.pin).to_be_visible()

    def test_cancel_multitouch_and_swipe_before_hold_leave_note_in_place(self):
        original = self.create_note()
        x, y = self.press()
        self.send_touch("touchMove", (x + 16, y + 25))
        self.send_touch("touchCancel")
        expect(self.page.locator(".reader-pdf-note-pin.is-moving")).to_have_count(0)
        x, y = self.press()
        self.send_touch("touchStart", (x, y), (x + 40, y + 60))
        self.send_touch("touchEnd")
        expect(self.page.locator(".reader-pdf-note-pin.is-moving")).to_have_count(0)
        x, y = self.press(hold=False)
        self.send_touch("touchMove", (x + 55, y + 20))
        self.send_touch("touchEnd")
        expect(self.editor).not_to_be_visible()
        self.assertEqual(original, self.note())

    def test_scan_note_remains_reachable_at_edges(self):
        self.open_pdf("scan")
        self.create_note()
        self.page.locator(".pdf-stage").evaluate("s => s.scrollTo(0, 0)")
        self.press()
        stage = self.page.locator(".pdf-stage").bounding_box()
        self.send_touch("touchMove", (stage["x"] + 1, stage["y"] + 1))
        self.send_touch("touchEnd")
        expect(self.page.locator(".reader-annotation-toast")).to_have_text("笔记位置已保存")
        anchor = self.note()["anchor"]
        self.assertAlmostEqual(anchor["x"], 0, delta=.01)
        self.assertAlmostEqual(anchor["y"], 0, delta=.01)
        box = self.pin.bounding_box()
        self.assertGreaterEqual(box["x"], stage["x"])
        self.assertGreaterEqual(box["y"], stage["y"])
        self.pin.tap()
        expect(self.editor.get_by_label("笔记内容")).to_have_value("这一处")

    def test_holding_at_bottom_edge_scrolls_the_zoomed_page(self):
        original = self.create_note()
        self.page.evaluate("pdfSession.zoomBy(1); pdfSession.zoomBy(1)")
        self.page.evaluate("id => readerAnnotations.jumpTo(id)", original["id"])
        x, _ = self.press()
        stage = self.page.locator(".pdf-stage")
        box = stage.bounding_box()
        before = stage.evaluate("s => s.scrollTop")
        self.send_touch("touchMove", (x, box["y"] + box["height"] - 2))
        moved = stage.evaluate("""async (s, before) => {
          for (let i = 0; i < 30 && s.scrollTop < before + 20; i++) {
            await new Promise(requestAnimationFrame);
          }
          return s.scrollTop - before;
        }""", before)
        self.assertGreaterEqual(moved, 20)
        self.send_touch("touchEnd")
        expect(self.page.locator(".reader-annotation-toast")).to_have_text("笔记位置已保存")
        self.assertGreater(self.note()["anchor"]["y"], original["anchor"]["y"])


if __name__ == "__main__":
    unittest.main()
