"""Single-instance, session-isolated Railway prototype. No university passwords.

A calendar subscription URL is a secret bearer credential, kept in RAM only.
This is calendar access, not UPM identity authentication.
"""
import json
import io
import zipfile
import os
import re
import secrets
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlsplit, parse_qs
from concurrent.futures import ThreadPoolExecutor
from models import normalize_date, classify, event_phase, safe_activity_url, SUBMISSION_STATUSES
from calendar_feed import validate_url, parse_ics
from timetable import parse_timetable_html
from google_config import CSP, google_config
import planner

ROOT = Path(__file__).resolve().parent / 'cloud_web'
EXTENSION = ROOT.parent / 'chrome_extension'
INTERVAL = 3600
TTL = 24 * 3600
MAX_SESSIONS = 100
MAX_BODY = 2 * 1024 * 1024
AI_PER_HOUR = 30
HTTP_TEXT = {400: 'Bad Request', 429: 'Too Many Requests', 502: 'Bad Gateway', 503: 'Service Unavailable'}
LOCK = threading.RLock()
SESSIONS = {}
POOL = ThreadPoolExecutor(max_workers=4)
SLOTS = threading.BoundedSemaphore(8)
START_LOCK = threading.Lock()
STARTED = False


def stamp():
    return datetime.now(timezone.utc).isoformat()


def feed_url(value):
    if not isinstance(value, str) or len(value) > 4096 or any(ord(c) < 33 or ord(c) > 126 for c in value):
        raise ValueError('Invalid subscription URL')
    validate_url(value)
    p = urlsplit(value)
    if not parse_qs(p.query).get('authtoken'):
        raise ValueError('A generated calendar subscription URL is required')
    return value


def fetch_feed(url):
    import requests
    url = feed_url(url)
    deadline = time.monotonic() + 40
    with requests.get(url, stream=True, allow_redirects=False, timeout=(8, 12)) as r:
        if r.status_code != 200:
            raise ValueError('Feed unavailable')
        data = bytearray()
        for chunk in r.iter_content(16384):
            data.extend(chunk)
            if len(data) > MAX_BODY or time.monotonic() > deadline:
                raise ValueError('Calendar feed too large or slow')
    return read_ics(bytes(data))


def read_ics(data):
    if not data.lstrip().startswith(b'BEGIN:VCALENDAR'):
        raise ValueError('Not a calendar file')
    return sanitize_events(parse_ics(data))


def sanitize_events(items):
    if not isinstance(items, list) or len(items) > 1000:
        raise ValueError('Expected at most 1000 events')
    out = []
    for i, e in enumerate(items):
        if not isinstance(e, dict):
            raise ValueError('Invalid event')
        def text(k, n=300):
            v = e.get(k)
            return str(v)[:n] if isinstance(v, (str, int)) else None
        title = text('title') or 'Untitled event'
        url = safe_activity_url(text('activity_url', 2048))
        phase = text('phase')
        if phase not in ('deadline', 'opening', 'cutoff', 'unknown'):
            phase = event_phase(title, text('event_type') or '')
        due = normalize_date(text('due_date'))
        event = normalize_date(text('event_date')) or due
        typ = text('assessment_type')
        if typ == 'Other':
            typ = 'Attendance'
        if typ not in ('Assignment','Project','Lab','Presentation','Quiz','Test','Attendance'):
            typ = classify(title, url=url or '')
        out.append(dict(id=text('id') or str(i), title=title, course=text('course'), course_id=text('course_id'),
                        assessment_type=typ, phase=phase, event_date=event, due_date=due,
                        description=text('description', 2000), activity_url=url, date_source=text('date_source', 100) or 'Imported calendar record',
                        submission_status=text('submission_status') if text('submission_status') in SUBMISSION_STATUSES else None))
    return sorted(out, key=lambda e: (e['event_date'] is None, e['event_date'] or '', e['id']))


def snapshot(s):
    return {k:s[k] for k in ('status','message','events','last_sync','next_sync','auto_sync','busy','signed_in','can_sync','timetable','timetable_message') } | {'interval_minutes':60, 'timetable_busy':False}


def new_session():
    return dict(status='not_connected', message='Connect through the BlasDAR Chrome extension.', events=[],
                last_sync=None, next_sync=None, auto_sync=False, busy=False, signed_in=False, can_sync=False,
                url=None, expires=time.time()+TTL, last_attempt=0, created=time.time(),
                timetable=None, timetable_message='Connect e-SMP to load your class timetable.', timetable_attempt=0)


def cleanup():
    for key in list(SESSIONS):
        if SESSIONS[key]['expires'] <= time.time() or (not SESSIONS[key]['signed_in'] and not SESSIONS[key]['busy'] and time.time()-SESSIONS[key]['created']>600):
            del SESSIONS[key]


def start(s, mode, value=None):
    if s['busy'] or time.time()-s['last_attempt'] < 15 or not SLOTS.acquire(False):
        return False
    s.update(busy=True, status='syncing', message='Assembly line is processing your calendar.', last_attempt=time.time(), next_sync=None)
    def work():
        try:
            if mode == 'feed':
                events = fetch_feed(value)
            elif mode == 'ics':
                events = read_ics(value.encode('utf-8'))
            else:
                events = sanitize_events(value)
            with LOCK:
                live = mode == 'feed'
                s.update(events=events, status='connected', message=f'Imported {len(events)} calendar events.', last_sync=stamp(),
                         signed_in=True, can_sync=live, url=value if live else None, auto_sync=live,
                         next_sync=time.time()+INTERVAL if live else None)
        except Exception:
            with LOCK:
                s.update(status='attention', message='Calendar could not be imported or refreshed. Existing data retained. Check the export link or file.', auto_sync=False, next_sync=None)
        finally:
            with LOCK:
                s['busy']=False
            SLOTS.release()
    POOL.submit(work)
    return True


def scheduler():
    while True:
        time.sleep(5)
        with LOCK:
            cleanup()
            for s in SESSIONS.values():
                if s['auto_sync'] and not s['busy'] and s['next_sync'] and s['next_sync'] <= time.time():
                    start(s, 'feed', s['url'])


def ensure_scheduler():
    global STARTED
    with START_LOCK:
        if not STARTED:
            STARTED=True
            threading.Thread(target=scheduler, daemon=True).start()


def origins():
    value=os.environ.get('PUBLIC_ORIGIN')
    if value:
        return {value.rstrip('/')}
    domain=os.environ.get('RAILWAY_PUBLIC_DOMAIN')
    if domain:
        return {'https://'+domain}
    port=os.environ.get('PORT','8765')
    return {f'http://127.0.0.1:{port}', f'http://localhost:{port}'}



def connector_zip():
    """Build a downloadable extension restricted to the configured BlasDAR origins."""
    allowed=[]
    patterns=set()
    for origin in sorted(origins()):
        try:
            p=urlsplit(origin)
            if p.username or p.password or p.path or p.query or p.fragment or not p.hostname:
                continue
            if p.scheme != 'https' and not (p.scheme=='http' and p.hostname in ('localhost','127.0.0.1')):
                continue
            if not re.fullmatch(r'[a-zA-Z0-9.-]+',p.hostname) or not p.netloc.isascii() or (p.scheme=='https' and p.port not in (None,443)):
                continue
            allowed.append(origin)
            patterns.add(f'{p.scheme}://{p.hostname}/*')
        except ValueError:
            continue
    if not allowed:
        raise ValueError('Configure PUBLIC_ORIGIN to your deployed HTTPS URL.')
    manifest=json.loads((EXTENSION/'manifest.json').read_text())
    manifest['content_scripts'][0]['matches']=sorted(patterns)
    buffer=io.BytesIO()
    with zipfile.ZipFile(buffer,'w',zipfile.ZIP_DEFLATED) as z:
        z.writestr('chrome_extension/manifest.json',json.dumps(manifest,indent=2))
        z.writestr('chrome_extension/config.js','const STUDYSYNC_ORIGINS = '+json.dumps(allowed)+';\n')
        for file in ('background.js','bridge.js','scraper.js'):
            z.write(EXTENSION/file,'chrome_extension/'+file)
        z.writestr('INSTALL.txt','Extract this ZIP. Open chrome://extensions, enable Developer mode, click Load unpacked and select chrome_extension. Refresh BlasDAR. Only enter your credentials on the official UPM website.')
    return buffer.getvalue()

def application(env, respond):
    ensure_scheduler()
    method, path = env['REQUEST_METHOD'], env.get('PATH_INFO','/')
    def reply(code, value, mime='application/json', extra=()):
        data = json.dumps(value, ensure_ascii=False).encode() if mime=='application/json' else value
        respond(code, [('Content-Type',mime),('Content-Length',str(len(data))),('Cache-Control','no-store'),('Referrer-Policy','no-referrer'),('X-Content-Type-Options','nosniff'),('X-Frame-Options','DENY'),('Content-Security-Policy',CSP),('Permissions-Policy','camera=(), microphone=(), geolocation=()'),*extra])
        return [data]
    if method=='GET' and path=='/connector.zip':
        try:
            return reply('200 OK',connector_zip(),'application/zip', [('Content-Disposition','attachment; filename=BlasDAR_Chrome_Extension.zip')])
        except ValueError:
            return reply('503 Service Unavailable',{'error':'Set PUBLIC_ORIGIN to the Railway HTTPS domain first.'})
    if method=='GET' and path=='/health':
        return reply('200 OK', {'ok':True})
    if method=='GET' and path=='/api/google':
        return reply('200 OK', google_config())
    static={'/':('index.html','text/html; charset=utf-8'),'/style.css':('style.css','text/css; charset=utf-8'),'/app.js':('app.js','text/javascript; charset=utf-8'),'/gcal.js':('gcal.js','text/javascript; charset=utf-8'),'/planner.js':('planner.js','text/javascript; charset=utf-8'),'/todo.js':('todo.js','text/javascript; charset=utf-8'),'/demo-events.json':('demo-events.json','application/json; charset=utf-8')}
    if method=='GET' and path in static:
        name,mime=static[path]
        return reply('200 OK',(ROOT/name).read_bytes(),mime)
    if method=='POST':
        if env.get('HTTP_ORIGIN') not in origins() or env.get('HTTP_X_STUDYSYNC')!='1':
            return reply('403 Forbidden',{'error':'Invalid request origin'})
        try:
            length=int(env.get('CONTENT_LENGTH') or 0)
            if not 0<=length<=MAX_BODY: raise ValueError()
            body=json.loads(env['wsgi.input'].read(length)) if length else {}
            if not isinstance(body,dict): raise ValueError()
        except (ValueError, TypeError, UnicodeError):
            return reply('400 Bad Request',{'error':'Invalid or oversized input'})
    parsed_timetable=None
    if method=='POST' and path=='/api/timetable':
        # Parsed outside the global lock; only the timetable table is kept.
        if body.get('format')!='html' or not isinstance(body.get('content'),str):
            return reply('400 Bad Request',{'error':'Send the My Timetable page as HTML.'})
        try:
            parsed_timetable=parse_timetable_html(body['content'])
        except Exception as exc:
            print('[E-SMP] Timetable parse failed:', type(exc).__name__, flush=True)
            return reply('500 Internal Server Error',{'error':'BlasDAR could not read that timetable. Try again, or import a saved My Timetable page.'})
    if method=='POST' and path=='/api/planner':
        # The AI call can take a while, so it runs outside the global lock on a copy of the work list.
        with LOCK:
            s=SESSIONS.get(env.get('HTTP_X_STUDYSYNC_VIEW',''))
            if s is None:
                return reply('409 Conflict',{'error':'Session expired. Reload to reconnect.'})
            recent=[t for t in s.get('ai_times',[]) if time.time()-t<3600]
            if s.get('ai_busy'):
                return reply('429 Too Many Requests',{'error':'The AI Planner is still answering your last message.'})
            if len(recent)>=AI_PER_HOUR:
                return reply('429 Too Many Requests',{'error':f'AI Planner limit reached ({AI_PER_HOUR} messages an hour). Try again later.'})
            s.update(ai_times=recent+[time.time()],ai_busy=True)
            events,timetable=list(s['events']),s['timetable']
        try:
            result=planner.schedule(events,timetable) if body.get('mode')=='schedule' else planner.ask(body.get('messages'),events,timetable,body.get('schedule'))
            return reply('200 OK',result)
        except planner.PlannerError as exc:
            return reply(f'{exc.status} {HTTP_TEXT.get(exc.status,"Error")}',{'error':exc.message})
        finally:
            with LOCK:
                s['ai_busy']=False
    with LOCK:
        cleanup()
        if path=='/api/open' and method=='POST':
            if len(SESSIONS)>=MAX_SESSIONS:
                return reply('503 Service Unavailable',{'error':'Server busy. Try again later.'})
            token=secrets.token_urlsafe(32); s=new_session(); SESSIONS[token]=s
            return reply('200 OK',dict(view_token=token,**snapshot(s)))
        token=env.get('HTTP_X_STUDYSYNC_VIEW',''); s=SESSIONS.get(token)
        if s is None:
            return reply('409 Conflict',{'error':'Session expired. Reload to reconnect.'})
        if method=='GET' and path=='/api/state':
            return reply('200 OK',snapshot(s))
        if method!='POST':
            return reply('404 Not Found',{'error':'Not found'})
        if path=='/api/timetable':
            if time.time()-s['timetable_attempt']<3:
                return reply('429 Too Many Requests',{'error':'Please wait a moment and try again.'})
            s['timetable_attempt']=time.time()
            if parsed_timetable is None:
                s['timetable_message']='No class timetable found. Open My Timetable on e-SMP, or save that page (Ctrl+S) and import it.'
                return reply('422 Unprocessable Entity',snapshot(s))
            s['timetable']=dict(parsed_timetable,fetched_at=stamp())
            s['timetable_message']=f'Timetable loaded: {len(parsed_timetable["entries"])} class slots.'
            return reply('200 OK',snapshot(s))
        if path=='/api/disconnect':
            del SESSIONS[token]; return reply('200 OK',{'ok':True})
        if path=='/api/connect':
            try:
                value=feed_url(body.get('url')); mode='feed'
            except ValueError:
                return reply('400 Bad Request',{'error':'Use the official generated PutraBLAST calendar subscription URL.'})
        elif path=='/api/import':
            mode=body.get('format'); value=body.get('content')
            if mode not in ('ics','json') or (mode=='ics' and not isinstance(value,str)) or (mode=='json' and not isinstance(value,list)):
                return reply('400 Bad Request',{'error':'Choose a valid .ics or events.json file.'})
        elif path=='/api/sync' and s['can_sync']:
            mode,value='feed',s['url']
        elif path=='/api/pause':
            if s['busy']: return reply('429 Too Many Requests',{'error':'Wait until sync completes.'})
            s.update(auto_sync=False,next_sync=None); return reply('200 OK',snapshot(s))
        else:
            return reply('400 Bad Request',{'error':'Action unavailable'})
        if not start(s,mode,value):
            return reply('429 Too Many Requests',{'error':'Busy. Please wait at least 15 seconds between requests.'})
        return reply('202 Accepted',snapshot(s))


if __name__=='__main__':
    from wsgiref.simple_server import make_server
    port=int(os.environ.get('PORT','8765'))
    with make_server('127.0.0.1',port,application) as server:
        print(f'Local cloud-mode preview: http://127.0.0.1:{port}',flush=True)
        server.serve_forever()
