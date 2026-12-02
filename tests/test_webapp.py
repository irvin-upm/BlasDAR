import json
import tempfile
import time
import unittest
import threading
from pathlib import Path
from http.server import ThreadingHTTPServer
from urllib.request import urlopen, Request
from urllib.error import HTTPError
from webapp import SyncEngine, make_handler

class WebTests(unittest.TestCase):
    def test_sync_and_failure_retention(self):
        with tempfile.TemporaryDirectory() as d:
            path = Path(d)/'events.json'
            calls = []
            def fetch(interactive):
                calls.append(interactive)
                if len(calls)>1: raise RuntimeError('private error')
                return [{'id':'1','title':'Assignment','event_date':'2026-12-04','due_date':'2026-12-04'}]
            engine = SyncEngine(path, fetch, 0)
            self.assertTrue(engine.start(True))
            self.wait(engine)
            self.assertTrue(engine.snapshot()['auto_sync'])
            self.assertEqual(engine.snapshot()['status'],'connected')
            saved = path.read_text()
            restarted = SyncEngine(path, fetch, 0)
            self.assertFalse(restarted.snapshot()["auto_sync"])
            self.assertEqual(restarted.snapshot()["events"], [])
            engine.tick(); self.wait(engine)
            self.assertEqual(calls,[True,False])
            self.assertEqual(engine.snapshot()['status'],'attention')
            self.assertFalse(engine.snapshot()['auto_sync'])
            self.assertEqual(path.read_text(),saved)
    def wait(self, engine):
        deadline = time.monotonic()+3
        while engine.snapshot()['busy'] and time.monotonic()<deadline: time.sleep(.01)
        self.assertFalse(engine.snapshot()['busy'])
    def test_http(self):
        with tempfile.TemporaryDirectory() as d:
            engine=SyncEngine(Path(d)/'events.json',lambda _:[])
            server=ThreadingHTTPServer(('127.0.0.1',0),make_handler(engine,0))
            port=server.server_port
            server.RequestHandlerClass=make_handler(engine,port)
            thread=threading.Thread(target=server.serve_forever,daemon=True);thread.start()
            base=f'http://127.0.0.1:{port}'
            try:
                html = urlopen(base).read()
                self.assertIn(b'Academic calendar.', html)
                self.assertNotIn(b'id="schedule"', html)
                def post(path, token=None):
                    headers={'Origin':base,'X-StudySync':'1'}
                    if token: headers['X-StudySync-View']=token
                    return urlopen(Request(base+'/api/'+path,data=b'',method='POST',headers=headers))
                view=json.load(post('open'))
                token=view['view_token']
                def get_state(token):
                    return json.load(urlopen(Request(base+'/api/state',headers={'X-StudySync-View':token})))
                self.assertEqual(get_state(token)['status'],'not_connected')
                self.assertFalse(get_state(token)['signed_in'])
                with self.assertRaises(HTTPError) as ctx: urlopen(Request(base+'/api/connect',data=b'',method='POST'))
                self.assertEqual(ctx.exception.code,403)
                self.assertEqual(post('connect',token).status,202)
                self.wait(engine)
                self.assertEqual(get_state(token)['status'],'connected')
                self.assertTrue(get_state(token)['signed_in'])
                new=json.load(post('open'))
                self.assertFalse(new['signed_in'])
                self.assertEqual(new['events'],[])
                self.assertFalse(new['auto_sync'])
                with self.assertRaises(HTTPError) as ctx: get_state(token)
                self.assertEqual(ctx.exception.code,409)
            finally:
                server.shutdown();server.server_close();thread.join()

    def test_new_view_discards_stale_job(self):
        with tempfile.TemporaryDirectory() as d:
            done=threading.Event()
            engine=SyncEngine(Path(d)/'events.json',lambda _: (done.wait(2) and [{'id':'old'}]) or [])
            first=engine.open_view()
            self.assertTrue(engine.start(True))
            second=engine.open_view()
            self.assertNotEqual(first['view_token'],second['view_token'])
            done.set();self.wait(engine)
            self.assertFalse(engine.snapshot()['signed_in'])
            self.assertEqual(engine.snapshot()['events'],[])
            self.assertFalse(engine.snapshot()['auto_sync'])
