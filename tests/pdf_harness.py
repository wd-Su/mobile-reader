"""Serve the reader's PDF endpoints on localhost using small, known PDF fixtures."""

import functools
import hashlib
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import threading
import unittest
from urllib.parse import parse_qs, urlsplit

import pymupdf
from playwright.sync_api import expect, sync_playwright


FIXTURES = Path(__file__).resolve().parent / "fixtures"
ASSETS = FIXTURES.parents[1] / "app/src/main/assets/reader"
PDF_LOCK = threading.Lock()


class PdfAssets(SimpleHTTPRequestHandler):
    extensions_map = {
        **SimpleHTTPRequestHandler.extensions_map,
        ".mjs": "application/javascript",
        ".js": "application/javascript",
    }

    def log_message(self, *_):
        pass

    def do_GET(self):
        url = urlsplit(self.path)
        if not url.path.startswith(("/document/", "/backup/")):
            return super().do_GET()
        params = parse_qs(url.query)
        book = Path(params.get("id", [""])[0]).name
        if book not in {"outline.pdf", "scan.pdf"}:
            return self.send_error(404)
        path = FIXTURES / book
        if url.path == "/document/pdf-source":
            mime, data = "application/pdf", path.read_bytes()
        elif url.path == "/backup/fingerprint":
            mime = "application/json"
            data = json.dumps({"sha256": hashlib.sha256(path.read_bytes()).hexdigest()}).encode()
        elif url.path in {"/document/manifest", "/document/pdf-page"}:
            with PDF_LOCK, pymupdf.open(path) as pdf:
                if url.path.endswith("manifest"):
                    mime = "application/json"
                    data = json.dumps({"title": book, "pageCount": len(pdf)}).encode()
                else:
                    page = pdf[int(params["page"][0])]
                    scale = int(params["width"][0]) / page.rect.width
                    mime, data = "image/jpeg", page.get_pixmap(matrix=pymupdf.Matrix(scale, scale)).tobytes("jpeg")
        else:
            return self.send_error(404)
        self.send_response(200)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        try:
            self.wfile.write(data)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass  # The reader can cancel an obsolete page raster.


class PdfServer(ThreadingHTTPServer):
    # Chromium fetches the reader's styles and scripts concurrently. Windows refuses
    # surplus connections when the five slots in Python's default listen queue fill.
    request_queue_size = 128


class PdfReaderTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        server = PdfServer(("127.0.0.1", 0), functools.partial(PdfAssets, directory=ASSETS))
        cls.addClassCleanup(server.server_close)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        cls.addClassCleanup(server.shutdown)
        cls.base_url = f"http://127.0.0.1:{server.server_port}/index.html"
        pw = sync_playwright().start()
        cls.addClassCleanup(pw.stop)
        cls.browser = pw.chromium.launch(executable_path=os.environ.get("CHROMIUM_PATH"))
        cls.addClassCleanup(cls.browser.close)

    def setUp(self):
        context = self.browser.new_context(viewport={"width": 360, "height": 720}, has_touch=True, is_mobile=True)
        self.addCleanup(context.close)
        self.page = context.new_page()
        self.bitmap_requests = []
        self.page.on("request", lambda request: self.bitmap_requests.append(request.url)
                     if "/document/pdf-page?" in request.url else None)
        self.page.goto(self.base_url)
        self.open_pdf("outline")

    def open_pdf(self, name="outline"):
        self.page.evaluate("""name => reader.open({id:'content://qa/' + name + '.pdf',
            title:name + '.pdf', format:'pdf', fontSize:18})""", name)
        expect(self.page.locator(".pdf-page .pdf-bitmap")).to_be_visible()
