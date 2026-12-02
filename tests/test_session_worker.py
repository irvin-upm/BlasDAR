import threading
import unittest
from session_worker import SessionWorker

class SessionTests(unittest.TestCase):
    def test_context_reused_on_same_thread(self):
        log = []
        class FakeAuth:
            def __init__(self, headless, fresh_profile=False):
                self.headless = headless
                self.page = self
                self.closed = False
                log.append(('new', headless, threading.get_ident()))
            def __enter__(self): return self
            def __exit__(self, *a): self.closed = True; log.append(('close', threading.get_ident()))
            def is_closed(self): return self.closed
            def minimize(self): return True
            def login(self, interactive=None):
                log.append(('login', interactive, threading.get_ident())); return self
        class FakeScraper:
            def __init__(self, page): self.page = page
            def scrape_calendar(self): return [{'id':'1'}]
        worker = SessionWorker(FakeAuth, FakeScraper)
        try:
            self.assertEqual(worker.fetch(True), [{'id':'1'}])
            self.assertEqual(worker.fetch(False), [{'id':'1'}])
            self.assertEqual(worker.fetch(False), [{'id':'1'}])
        finally: worker.close()
        self.assertEqual([x[0] for x in log], ['new','login','login','login','close'])
        self.assertEqual(len({x[-1] for x in log}), 1)
        self.assertEqual([x[1] for x in log if x[0]=='login'], [True,False,False])

    def test_fresh_interactive_profile_and_reuse(self):
        modes = []
        class FakeAuth:
            def __init__(self, headless, fresh_profile=False): self.headless=headless; self.page=self; modes.append((headless,fresh_profile))
            def __enter__(self): return self
            def __exit__(self,*a): pass
            def is_closed(self): return False
            def minimize(self): return True
            def login(self, interactive=None): return self
        class FakeScraper:
            def __init__(self,page): pass
            def scrape_calendar(self): return []
        worker=SessionWorker(FakeAuth,FakeScraper)
        try: worker.fetch(True);worker.fetch(False);worker.fetch(True);worker.fetch(False)
        finally: worker.close()
        self.assertEqual(modes,[(False,True),(False,True)])

    def test_minimize_cdp_command(self):
        from auth import PutraBlastAuth
        commands=[]
        class CDP:
            def send(self, method, params=None):
                commands.append((method,params))
                if method=='Browser.getWindowForTarget': return {'windowId':17}
            def detach(self): commands.append(('detach',None))
        class Context:
            def new_cdp_session(self,page): return CDP()
        auth=PutraBlastAuth()
        auth.context=Context()
        auth.page=object()
        self.assertTrue(auth.minimize())
        self.assertEqual(commands,[('Browser.getWindowForTarget',None),('Browser.setWindowBounds',{'windowId':17,'bounds':{'windowState':'minimized'}}),('detach',None)])
