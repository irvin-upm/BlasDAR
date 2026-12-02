"""One dedicated thread owns Playwright for the local dashboard lifetime.
No password capture or exported session secrets; university expiry is respected.
"""
from concurrent.futures import Future
from queue import Queue
from threading import Thread, Lock


class SessionWorker:
    def __init__(self, auth_factory=None, scraper_factory=None):
        self.auth_factory = auth_factory
        self.scraper_factory = scraper_factory
        self.jobs = Queue()
        self.guard = Lock()
        self.closed = False
        self.auth = None
        self.thread = Thread(target=self._serve, name='putrablast-session', daemon=True)
        self.thread.start()

    def _dispose(self):
        auth, self.auth = self.auth, None
        if auth is not None:
            try:
                auth.__exit__(None, None, None)
            except Exception:
                pass

    def _retrieve(self, interactive):
        if self.auth_factory is None:
            from auth import PutraBlastAuth
            self.auth_factory = PutraBlastAuth
        if self.scraper_factory is None:
            from scraper import PutraBlastScraper
            self.scraper_factory = PutraBlastScraper
        if self.auth is not None:
            try:
                stale = self.auth.page.is_closed()
            except Exception:
                stale = True
            if stale or interactive:
                self._dispose()
        if self.auth is None:
            if not interactive:
                from auth import ConnectionRequired
                raise ConnectionRequired("Open StudySync and sign in first.")
            auth = self.auth_factory(headless=False, fresh_profile=True)
            self.auth = auth.__enter__()
            print('[SESSION] Opened fresh official sign-in window.', flush=True)
        else:
            print('[SESSION] Reusing live browser context.', flush=True)
        try:
            page = self.auth.login(interactive=interactive)
            minimized = self.auth.minimize()
            if minimized:
                print('[WINDOW] Connector minimized; live session retained.', flush=True)
            result = self.scraper_factory(page).scrape_calendar()
            print('[SESSION] Calendar retrieved; browser retained for next sync.', flush=True)
            return result
        finally:
            if self.auth is not None:
                self.auth.minimize()

    def _serve(self):
        try:
            while True:
                job = self.jobs.get()
                if job is None:
                    return
                interactive, result = job
                try:
                    result.set_result(self._retrieve(interactive))
                except Exception as exc:
                    result.set_exception(exc)
        finally:
            self._dispose()

    def fetch(self, interactive):
        result = Future()
        with self.guard:
            if self.closed:
                raise RuntimeError('Session worker has stopped.')
            self.jobs.put((interactive, result))
        return result.result()

    def close(self):
        with self.guard:
            if not self.closed:
                self.closed = True
                self.jobs.put(None)
        self.thread.join(timeout=5)
