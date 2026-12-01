"""Exercise the shipped reader assets with a local document and a recording API bridge."""

import functools
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import os
from pathlib import Path
import threading
import unittest

from playwright.sync_api import expect, sync_playwright


ASSETS = Path(__file__).resolve().parents[1] / "app/src/main/assets/reader"
BOOK = "# 第一章\n\n近处的前文。读到这里。附近的后文。\n\n# 揭晓秘密\n\n后面的情节。"
BRIDGE = """
window.submissions = [];
window.AssistantHost = {
  info: () => JSON.stringify({configured: true, model: 'test', endpoint: 'https://reader.invalid/v1'}),
  submit: json => submissions.push(JSON.parse(json)),
  cancel: () => {},
};
"""


class AssetsHandler(SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass


class ReadingAssistantTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        server = ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(AssetsHandler, directory=ASSETS))
        cls.addClassCleanup(server.server_close)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        cls.addClassCleanup(server.shutdown)
        cls.url = f"http://127.0.0.1:{server.server_port}/index.html"
        playwright = sync_playwright().start()
        cls.addClassCleanup(playwright.stop)
        cls.browser = playwright.chromium.launch(executable_path=os.environ.get("CHROMIUM_PATH"))
        cls.addClassCleanup(cls.browser.close)

    def setUp(self):
        self.page = self.browser.new_page(viewport={"width": 360, "height": 780})
        self.addCleanup(self.page.context.close)
        self.page.add_init_script(BRIDGE)
        self.page.route("**/document/text?**", lambda route: route.fulfill(body=BOOK, content_type="text/plain;charset=utf-8"))
        self.page.route("**/backup/fingerprint?**", lambda route: route.fulfill(json={}))
        self.page.goto(self.url)
        self.open_book()

    def open_book(self, name="这本书.md"):
        self.page.evaluate("""name => reader.open({id: 'content://reader/' + name,
            title: name, format: 'markdown', fontSize: 18})""", name)
        expect(self.page.locator("#book")).to_be_visible()

    def select_passage(self, text):
        selected = self.page.evaluate("""text => {
          const node = Array.from(document.querySelectorAll('#book p')).find(p => p.textContent.includes(text)).firstChild;
          const range = document.createRange(), start = node.textContent.indexOf(text);
          range.setStart(node, start); range.setEnd(node, start + text.length);
          getSelection().removeAllRanges(); getSelection().addRange(range);
          return readerAnnotations.askAi();
        }""", text)
        self.assertTrue(selected)

    def send(self, question):
        self.page.locator("#assistant-question").fill(question)
        count = self.page.evaluate("submissions.length")
        self.page.get_by_role("button", name="发送", exact=True).click()
        self.page.wait_for_function("count => submissions.length > count", arg=count)
        return self.page.evaluate("submissions.at(-1)")

    def answer(self, request, text):
        self.page.evaluate("event => readerAssistant.receive(event)", {
            "requestId": request["requestId"], "state": "complete", "text": text})

    def history(self):
        self.page.evaluate("reader.openTools()")
        self.page.get_by_role("button", name="本书会话", exact=True).click()

    def test_history_survives_reload_and_retries_once(self):
        self.select_passage("读到这里")
        first = self.send("解释公式")
        self.answer(first, "半径为 $r$。")
        second = self.send("继续")
        self.assertEqual([msg["content"] for msg in second["history"]], ["解释公式", "半径为 $r$。"])
        self.page.get_by_role("button", name="停止", exact=True).click()
        self.answer(second, "过期结果")
        retried = self.send("继续")
        self.answer(retried, "重试成功")
        self.page.reload()
        self.open_book()
        self.history()
        self.page.get_by_role("button", name="解释公式", exact=False).click()
        expect(self.page.locator(".assistant-messages .katex")).to_have_count(1)
        expect(self.page.locator(".assistant-user")).to_have_count(2)
        expect(self.page.locator(".assistant-messages")).to_contain_text("重试成功")
        expect(self.page.locator(".assistant-messages")).not_to_contain_text("过期结果")
        self.assertEqual(self.page.evaluate("submissions.length"), 0)
        self.open_book("另一本书.md")
        self.history()
        expect(self.page.get_by_text("本书还没有会话。")).to_be_visible()

    def test_preview_scopes_defaults_and_history(self):
        self.select_passage("读到这里")
        self.page.get_by_text("本次发送内容", exact=True).click()
        self.page.get_by_text("预览书籍资料和对话", exact=True).click()
        preview = self.page.locator(".assistant-context-preview pre")
        first = self.send("第一问")
        self.assertIn(first["sourceText"], preview.text_content())
        for expected in ["这本书.md", "揭晓秘密", "当前位置", "近处的前文", "附近的后文", "读到这里"]:
            self.assertIn(expected, first["sourceText"])
        self.answer(first, "旧回答可能包含书名")
        for name in ["书名", "目录", "当前位置", "选文"]:
            self.page.get_by_role("checkbox", name=name, exact=True).uncheck()
        self.page.get_by_label("前文字数").fill("3")
        self.page.get_by_label("后文字数").fill("0")
        self.page.locator("[data-defaults]").click()
        second = self.send("第二问")
        self.assertEqual(second["history"], [])
        self.assertEqual(second["sourceText"], "选文前文\n前文。")
        self.answer(second, "明白")
        self.page.evaluate("readerAssistant.close()")
        self.select_passage("读到这里")
        third = self.send("新会话")
        self.assertEqual(third["sourceText"], second["sourceText"])
        self.assertEqual(third["history"], [])

    def test_spoiler_boundary_on_new_and_resumed_sessions(self):
        self.page.locator("#next").click()
        self.select_passage("后面的情节")
        self.answer(self.send("后面呢"), "未来的回答")
        self.page.evaluate("readerAssistant.close()")
        self.page.locator("#previous").click()
        self.select_passage("读到这里")
        self.page.get_by_text("本次发送内容", exact=True).click()
        self.page.locator("[data-spoilers]").check()
        early = self.send("现在呢")
        self.assertTrue(early["spoilerSafe"])
        self.assertIn("第一章", early["sourceText"])
        self.assertNotIn("揭晓秘密", early["sourceText"])
        self.assertNotIn("附近的后文", early["sourceText"])
        self.answer(early, "此处")
        self.page.evaluate("readerAssistant.close()")
        self.history()
        self.page.get_by_role("button", name="后面呢", exact=False).click()
        expect(self.page.locator(".assistant-messages")).to_contain_text("未来的回答")
        resumed = self.send("只说目前进度")
        self.assertTrue(resumed["spoilerSafe"])
        self.assertEqual(resumed["history"], [])
        for future in ["未来的回答", "揭晓秘密", "后面的情节"]:
            self.assertNotIn(future, resumed["sourceText"])

    def test_limit_history_without_truncating_the_local_chat(self):
        self.select_passage("读到这里")
        for i in range(5):
            self.answer(self.send(str(i)), f"answer-{i}")
        sixth = self.send("5")
        self.assertEqual([msg["content"] for msg in sixth["history"][::2]], ["1", "2", "3", "4"])
        self.answer(sixth, "长" * 16000)
        seventh = self.send("6")
        self.assertEqual(seventh["history"], [])
        self.answer(seventh, "收到")
        expect(self.page.locator(".assistant-assistant")).to_have_count(7)
        self.page.get_by_text("本次发送内容", exact=True).click()
        self.page.get_by_role("checkbox", name="近期对话").uncheck()
        self.assertEqual(self.send("单独提问")["history"], [])

    def test_html_headings_in_one_section(self):
        html = "<h1>开头</h1><p>读到这里。</p><h2>最后的秘密</h2><p>未来的情节。</p>"
        self.page.route("**/document/text?**", lambda route: route.fulfill(body=html, content_type="text/html;charset=utf-8"))
        self.page.evaluate("""reader.open({id:'content://reader/doc.html', title:'同页章节',
            format:'html', fontSize:18})""")
        self.select_passage("读到这里")
        self.page.get_by_text("本次发送内容", exact=True).click()
        self.page.locator("[data-spoilers]").check()
        payload = self.send("发生了什么")
        self.assertIn("开头", payload["sourceText"])
        self.assertNotIn("最后的秘密", payload["sourceText"])
        self.assertNotIn("未来的情节", payload["sourceText"])

    def test_book_preference_follows_a_late_fingerprint(self):
        self.select_passage("读到这里")
        self.page.get_by_text("本次发送内容", exact=True).click()
        self.page.locator("[data-spoilers]").check()
        self.page.evaluate("""() => readerAssistant.identityReady({
            id: 'sha256:' + 'a'.repeat(64), sha256: 'a'.repeat(64), legacyIds: [readingLocation().id]})""")
        self.open_book("移动后的文件.md")
        self.select_passage("读到这里")
        self.page.evaluate("""() => readerAssistant.identityReady({
            id: 'sha256:' + 'a'.repeat(64), sha256: 'a'.repeat(64), legacyIds: [readingLocation().id]})""")
        payload = self.send("读到这里为止")
        self.assertTrue(payload["spoilerSafe"])
        self.assertNotIn("揭晓秘密", payload["sourceText"])


if __name__ == "__main__":
    unittest.main()
