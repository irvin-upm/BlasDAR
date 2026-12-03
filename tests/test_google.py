import io
import json
import os
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch
from http.server import ThreadingHTTPServer
from urllib.request import urlopen

from google_config import google_config, CSP

CLIENT = '123-abc.apps.googleusercontent.com'


class ConfigTests(unittest.TestCase):
    def test_config(self):
        with patch.dict(os.environ, {'GOOGLE_CLIENT_ID': CLIENT}, clear=False):
            os.environ.pop('GOOGLE_ALLOWED_DOMAINS', None)
            self.assertEqual(google_config(), {'client_id': CLIENT, 'domains': ['upm.edu.my']})
        with patch.dict(os.environ, {'GOOGLE_CLIENT_ID': 'javascript:alert(1)', 'GOOGLE_ALLOWED_DOMAINS': 'student.upm.edu.my, bad domain'}):
            self.assertEqual(google_config(), {'client_id': None, 'domains': ['student.upm.edu.my']})

    def test_csp_allows_only_google_sign_in_and_api(self):
        self.assertIn("script-src 'self' https://accounts.google.com/gsi/client;", CSP)
        self.assertIn('connect-src', CSP)
        self.assertIn("frame-ancestors 'none'", CSP)
        self.assertNotIn('unsafe', CSP)


class ServerTests(unittest.TestCase):
    def test_cloud_serves_config_and_script(self):
        import cloud
        def get(path):
            out = {}
            body = b''.join(cloud.application({'REQUEST_METHOD': 'GET', 'PATH_INFO': path, 'wsgi.input': io.BytesIO()},
                                              lambda s, h: out.update(status=s, headers=dict(h))))
            return out, body
        with patch.dict(os.environ, {'GOOGLE_CLIENT_ID': CLIENT}):
            res, body = get('/api/google')
        self.assertTrue(res['status'].startswith('200'))
        self.assertEqual(json.loads(body)['client_id'], CLIENT)
        res, body = get('/gcal.js')
        self.assertIn(b'StudySyncGoogle', body)
        self.assertEqual(res['headers']['Content-Security-Policy'], CSP)

    def test_local_serves_config_and_script(self):
        from webapp import SyncEngine, make_handler
        with tempfile.TemporaryDirectory() as d:
            engine = SyncEngine(Path(d) / 'events.json', lambda _: [])
            server = ThreadingHTTPServer(('127.0.0.1', 0), make_handler(engine, 0))
            port = server.server_port
            server.RequestHandlerClass = make_handler(engine, port)
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                with patch.dict(os.environ, {'GOOGLE_CLIENT_ID': CLIENT}):
                    self.assertEqual(json.load(urlopen(f'http://127.0.0.1:{port}/api/google'))['client_id'], CLIENT)
                res = urlopen(f'http://127.0.0.1:{port}/gcal.js')
                self.assertIn(b'StudySyncGoogle', res.read())
                self.assertEqual(res.headers['Content-Security-Policy'], CSP)
            finally:
                server.shutdown()
                server.server_close()
                thread.join()

    def test_pages_load_gcal_before_app(self):
        root = Path(__file__).parent.parent
        for page in ('web/index.html', 'cloud_web/index.html'):
            html = (root / page).read_text(encoding='utf-8')
            self.assertLess(html.index('src="/gcal.js"'), html.index('src="/app.js"'))
            for el in ('gcal-card', 'gcal-message', 'gcal-connect', 'gcal-sync', 'gcal-disconnect'):
                self.assertIn(f'id="{el}"', html)
        self.assertEqual((root / 'web/gcal.js').read_bytes(), (root / 'cloud_web/gcal.js').read_bytes())


if __name__ == '__main__':
    unittest.main()
