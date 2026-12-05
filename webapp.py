"""Local single-user web dashboard. No passwords, cookies or session tokens in API."""
import json
import secrets
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit
from session_worker import SessionWorker
from timetable import parse_timetable_html, MAX_HTML
from google_config import CSP, google_config
import planner

ROOT = Path(__file__).resolve().parent
DATA = ROOT / 'data' / 'events.json'
TIMETABLE = ROOT / 'data' / 'timetable.json'
HOST, PORT = '127.0.0.1', 8765
INTERVAL = 3600


def now():
    return datetime.now(timezone.utc).isoformat()


def retrieve(interactive):
    from auth import PutraBlastAuth
    from scraper import PutraBlastScraper
    with PutraBlastAuth(headless=not interactive) as auth:
        return PutraBlastScraper(auth.login()).scrape_calendar()


class SyncEngine:
    def __init__(self, path=DATA, fetch=retrieve, interval=INTERVAL, fetch_timetable=None):
        self.path, self.fetch, self.interval = path, fetch, interval
        self.fetch_timetable = fetch_timetable
        self.timetable_path = path.with_name('timetable.json')
        self.timetable = None
        self.timetable_busy = False
        self.timetable_message = 'Connect e-SMP to load your class timetable.'
        self.preference = path.with_name(path.stem + "_settings.json")
        self.lock = threading.RLock()
        self.ai_busy = False
        self.events = []
        self.status = 'not_connected'
        self.message = 'Connect to PutraBLAST to import your academic calendar.'
        self.last_sync = None
        self.next_sync = None
        self.auto = False
        self.busy = False
        # Every page opening starts a new local sign-in. Do not expose an old account's cache.
        self.view_token = None
        self.generation = 0
        self.signed_in = False

    def open_view(self):
        with self.lock:
            self.generation += 1
            self.view_token = secrets.token_urlsafe(32)
            self.signed_in = False
            self.events = []
            self.last_sync = self.next_sync = None
            self.auto = False
            self.timetable = None
            self.timetable_message = 'Connect e-SMP to load your class timetable.'
            self.status = 'not_connected'
            self.message = ('Previous request is finishing; then sign in again.' if self.busy else
                            'Sign in through the official UPM window to open your calendar.')
            return dict(view_token=self.view_token, **self.snapshot())

    def valid_view(self, token):
        return bool(token and token.isascii() and self.view_token and secrets.compare_digest(token, self.view_token))

    def save_preference(self):
        try:
            self.preference.parent.mkdir(parents=True, exist_ok=True)
            tmp = self.preference.with_suffix('.tmp')
            tmp.write_text(json.dumps({'auto_sync': self.auto}), encoding='utf-8')
            tmp.replace(self.preference)
        except OSError:
            print('[SYNC] Could not save auto-sync preference.', flush=True)

    def snapshot(self):
        with self.lock:
            return dict(status=self.status, message=self.message, events=self.events,
                        last_sync=self.last_sync, next_sync=self.next_sync,
                        auto_sync=self.auto, busy=self.busy, signed_in=self.signed_in, interval_minutes=self.interval // 60,
                        timetable=self.timetable, timetable_busy=self.timetable_busy, timetable_message=self.timetable_message)

    def _store_timetable(self, timetable):
        self.timetable = dict(timetable, fetched_at=now())
        self.timetable_message = f'Timetable loaded: {len(timetable["entries"])} class slots.'
        try:
            self.timetable_path.parent.mkdir(parents=True, exist_ok=True)
            tmp = self.timetable_path.with_suffix('.tmp')
            tmp.write_text(json.dumps(self.timetable, ensure_ascii=False, indent=2), encoding='utf-8')
            tmp.replace(self.timetable_path)
        except OSError:
            print('[E-SMP] Could not save timetable file.', flush=True)

    def start_timetable(self):
        with self.lock:
            if self.timetable_busy or self.busy or not self.signed_in or self.fetch_timetable is None:
                return False
            self.timetable_busy = True
            self.timetable_message = 'Sign in on the official e-SMP window. My Timetable will open automatically; open it yourself if it does not.'
            generation = self.generation
        threading.Thread(target=self._run_timetable, args=(generation,), daemon=True).start()
        return True

    def _run_timetable(self, generation):
        try:
            timetable = self.fetch_timetable()
            with self.lock:
                if generation == self.generation:
                    self._store_timetable(timetable)
        except Exception as exc:
            with self.lock:
                if generation == self.generation:
                    self.timetable_message = ('Timetable not loaded. Sign in on e-SMP and open My Timetable within 5 minutes, '
                                              'or save the My Timetable page and import it.')
            print('[E-SMP] Failed:', type(exc).__name__, flush=True)
        finally:
            with self.lock:
                self.timetable_busy = False

    def import_timetable(self, html):
        timetable = parse_timetable_html(html)
        with self.lock:
            if timetable is None:
                self.timetable_message = 'No class timetable found in that file. Save the My Timetable page itself (Ctrl+S) and try again.'
                return False
            self._store_timetable(timetable)
            return True

    def start(self, interactive=False):
        with self.lock:
            if self.busy or (not interactive and not self.signed_in):
                return False
            if interactive:
                self.signed_in = False
                self.events = []
                self.last_sync = None
                self.auto = False
            generation = self.generation
            self.busy = True
            self.next_sync = None
            self.status = 'connecting' if interactive else 'syncing'
            self.message = ('Complete sign-in in the official UPM browser window, if prompted.'
                            if interactive else 'Retrieving calendar using your existing local browser session…')
        threading.Thread(target=self._run, args=(interactive, generation), daemon=True).start()
        return True

    def _run(self, interactive, generation):
        try:
            events = self.fetch(interactive)
            stamp = now()
            events.sort(key=lambda e: (not e.get('event_date'), e.get('event_date') or '', str(e.get('id'))))
            for e in events:
                e['last_synced_at'] = stamp
            with self.lock:
                if generation != self.generation:
                    return
                self.path.parent.mkdir(parents=True, exist_ok=True)
                tmp = self.path.with_suffix('.tmp')
                tmp.write_text(json.dumps(events, ensure_ascii=False, indent=2), encoding='utf-8')
                tmp.replace(self.path)
                self.signed_in = True
                self.events, self.last_sync = events, stamp
                self.status = 'connected'
                self.message = f'Imported {len(events)} calendar events; {sum(bool(e.get("event_date")) for e in events)} have verified dates.'
                if interactive:
                    self.auto = True
                self.next_sync = time.time() + self.interval if self.auto else None
                self.save_preference()
        except Exception as exc:
            # Do not expose exception text, cookies, or URLs in HTTP/logs.
            with self.lock:
                if generation != self.generation:
                    return
                self.auto = False
                self.next_sync = None
                self.status = 'attention'
                self.save_preference()
                if getattr(exc, 'reconnect_required', False):
                    self.message = 'UPM sign-in required. Your calendar is unchanged. Click Reconnect to sign in again. The connector will minimize automatically.'
                else:
                    self.message = ('Could not complete synchronization. Saved events are unchanged. '
                                    'Reconnect if your UPM session expired, or check your connection and calendar layout.')
            reason = 'UPM sign-in required' if getattr(exc, 'reconnect_required', False) else type(exc).__name__
            print('[SYNC] Failed:', reason, '— existing calendar retained.', flush=True)
        finally:
            with self.lock:
                self.busy = False

    def pause(self):
        with self.lock:
            if self.busy:
                return False
            self.auto = False
            self.next_sync = None
            self.save_preference()
            return True

    def tick(self):
        with self.lock:
            due = self.auto and not self.busy and self.next_sync is not None and time.time() >= self.next_sync
        if due:
            self.start(False)

    def scheduler(self):
        while True:
            time.sleep(2)
            self.tick()


def make_handler(engine, port=PORT):
    allowed_hosts = {f'127.0.0.1:{port}', f'localhost:{port}'}
    allowed_origins = {f'http://{host}' for host in allowed_hosts}
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, fmt, *args):
            pass

        def respond(self, status, data, content_type='application/json'):
            if content_type == 'application/json':
                data = json.dumps(data, ensure_ascii=False).encode('utf-8')
            self.send_response(status)
            self.send_header('Content-Type', content_type)
            self.send_header('Content-Length', str(len(data)))
            self.send_header('Cache-Control', 'no-store')
            self.send_header('X-Content-Type-Options', 'nosniff')
            self.send_header('Referrer-Policy', 'no-referrer')
            self.send_header('Content-Security-Policy', CSP)
            self.end_headers()
            self.wfile.write(data)

        def valid(self):
            if self.headers.get('Host') not in allowed_hosts:
                self.respond(403, {'error': 'Local requests only'})
                return False
            return True

        def do_GET(self):
            if not self.valid(): return
            path = urlsplit(self.path).path
            if path == '/api/state':
                with engine.lock:
                    if not engine.valid_view(self.headers.get("X-StudySync-View")):
                        return self.respond(409, {"error": "Open a fresh StudySync page to sign in."})
                    return self.respond(200, engine.snapshot())
            if path == '/api/google':
                return self.respond(200, google_config())
            files = {'/': ('index.html', 'text/html; charset=utf-8'),
                     '/style.css': ('style.css', 'text/css; charset=utf-8'),
                     '/app.js': ('app.js', 'text/javascript; charset=utf-8'),
                     '/gcal.js': ('gcal.js', 'text/javascript; charset=utf-8'),
                     '/planner.js': ('planner.js', 'text/javascript; charset=utf-8'),
                     '/todo.js': ('todo.js', 'text/javascript; charset=utf-8')}
            if path in files:
                name, mime = files[path]
                return self.respond(200, (ROOT / 'web' / name).read_bytes(), mime)
            self.respond(404, {'error': 'Not found'})

        def ask_planner(self):
            try:
                length = int(self.headers.get('Content-Length') or 0)
                if not 0 < length <= 64 * 1024:
                    raise ValueError()
                body = json.loads(self.rfile.read(length))
                if not isinstance(body, dict):
                    raise ValueError()
            except (ValueError, UnicodeError):
                return self.respond(400, {'error': 'Invalid chat message.'})
            with engine.lock:
                if not engine.valid_view(self.headers.get('X-StudySync-View')):
                    return self.respond(409, {'error': 'Open a fresh StudySync page to sign in.'})
                if engine.ai_busy:
                    return self.respond(429, {'error': 'The AI Planner is still answering your last message.'})
                engine.ai_busy = True
                events, timetable = list(engine.events), engine.timetable
            try:  # the AI call runs outside the engine lock
                status, result = 200, (planner.schedule(events, timetable) if body.get('mode') == 'schedule'
                                       else planner.ask(body.get('messages'), events, timetable, body.get('schedule')))
            except planner.PlannerError as exc:
                status, result = exc.status, {'error': exc.message}
            finally:
                with engine.lock:  # free before replying, so an immediate follow-up is accepted
                    engine.ai_busy = False
            self.respond(status, result)

        def do_POST(self):
            if not self.valid(): return
            if self.headers.get('Origin') not in allowed_origins or self.headers.get('X-StudySync') != '1':
                return self.respond(403, {'error': 'Invalid origin'})
            path = urlsplit(self.path).path
            if path == '/api/open':
                return self.respond(200, engine.open_view())
            if path == '/api/planner':
                return self.ask_planner()
            body = {}
            if path == '/api/timetable-import':
                try:
                    length = int(self.headers.get('Content-Length') or 0)
                    if not 0 < length <= MAX_HTML:
                        raise ValueError()
                    body = json.loads(self.rfile.read(length))
                    if not isinstance(body, dict) or not isinstance(body.get('content'), str):
                        raise ValueError()
                except (ValueError, UnicodeError):
                    return self.respond(400, {'error': 'Choose a saved My Timetable page under 3 MB.'})
            actions = {'/api/connect': lambda: engine.start(True),
                       '/api/sync': lambda: engine.start(False),
                       '/api/pause': engine.pause,
                       '/api/timetable': engine.start_timetable,
                       '/api/timetable-import': lambda: engine.import_timetable(body['content'])}
            if path not in actions:
                return self.respond(404, {'error': 'Not found'})
            with engine.lock:
                if not engine.valid_view(self.headers.get("X-StudySync-View")):
                    return self.respond(409, {"error": "Open a fresh StudySync page to sign in."})
                ok = actions[path]()
                self.respond(202 if ok else 409, engine.snapshot())
    return Handler


def main():
    import webbrowser
    try:
        from dotenv import load_dotenv
        load_dotenv(ROOT / '.env')  # GOOGLE_CLIENT_ID for Google Calendar sync
    except ImportError:
        pass
    worker = SessionWorker()
    engine = SyncEngine(fetch=worker.fetch, fetch_timetable=worker.fetch_timetable)
    server = ThreadingHTTPServer((HOST, PORT), make_handler(engine))
    threading.Thread(target=engine.scheduler, daemon=True).start()
    # A new page requires a fresh official sign-in before scheduling sync.
    print(f'StudySync is running at http://{HOST}:{PORT}/. Keep this terminal open. Ctrl+C to stop.', flush=True)
    webbrowser.open(f'http://{HOST}:{PORT}/')
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        worker.close()

if __name__ == '__main__':
    main()
