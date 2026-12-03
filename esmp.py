"""Local e-SMP connector: read the student's My Timetable class timetable.

The student signs in on the official e-SMP page in the connector browser.
StudySync never reads, stores or sends the e-SMP password; it only reads the
timetable table once My Timetable is open.
"""
import re
import time
from urllib.parse import urlparse
from timetable import parse_timetable_html

ESMP_URL = 'https://esmp.upm.edu.my/smp/'
ESMP_HOST = 'esmp.upm.edu.my'
SCHEDULE_LINK = re.compile(r"^\s*(my\s*timetable|student'?s\s*class\s*timetable|my\s*schedule|jadual\s*(waktu\s*)?saya)\s*$", re.I)
# Finds the My Timetable link even inside a collapsed menu; returns its same-site address.
HIDDEN_LINK_JS = r"""pattern => {
  const target = new RegExp(pattern, 'i');
  for (const a of document.querySelectorAll('a[href]')) {
    if (!target.test(a.textContent.replace(/\s+/g, ' ').trim())) continue;
    try { const u = new URL(a.href); if (u.origin === location.origin && /^https?:$/.test(u.protocol)) return u.href; } catch (e) {}
  }
  return null;
}"""
LOGIN_WAIT = 300


class TimetableUnavailable(RuntimeError):
    reconnect_required = True


def _esmp_frames(context):
    for page in list(context.pages):
        if page.is_closed():
            continue
        for frame in list(page.frames):
            if urlparse(frame.url).hostname == ESMP_HOST:
                yield page, frame


def find_timetable(context):
    for _, frame in _esmp_frames(context):
        try:
            found = parse_timetable_html(frame.content())
        except Exception:
            continue
        if found:
            return found
    return None


def open_my_schedule(context):
    """Open My Timetable from a signed-in e-SMP page: click it, or follow its address if the menu is collapsed."""
    for _, frame in _esmp_frames(context):
        try:
            if frame.locator('input[type="password"]').count():
                continue
            for link in frame.get_by_text(SCHEDULE_LINK).all():
                if link.is_visible():
                    link.click(timeout=5000)
                    return True
            href = frame.evaluate(HIDDEN_LINK_JS, SCHEDULE_LINK.pattern)
            if href and urlparse(href).hostname == ESMP_HOST:
                frame.goto(href, wait_until='domcontentloaded', timeout=30000)
                return True
        except Exception:
            continue
    return False


def fetch_timetable(context, wait=LOGIN_WAIT):
    before = set(context.pages)
    page = context.new_page()
    try:
        page.goto(ESMP_URL, wait_until='domcontentloaded', timeout=60000)
        page.bring_to_front()
        print('[E-SMP] Sign in on the official e-SMP page; StudySync will open My Timetable.', flush=True)
        deadline = time.monotonic() + wait
        clicks = 0
        while time.monotonic() < deadline:
            if page.is_closed() and not any(True for _ in _esmp_frames(context)):
                raise TimetableUnavailable('e-SMP window was closed.')
            found = find_timetable(context)
            if found:
                print(f'[E-SMP] Timetable read: {len(found["entries"])} class slots.', flush=True)
                return found
            # Clicks are capped so a student can still navigate e-SMP by hand.
            if clicks < 3 and open_my_schedule(context):
                clicks += 1
            time.sleep(1.5)
        raise TimetableUnavailable('My Timetable timetable not found in time.')
    finally:
        for extra in list(context.pages):
            if extra not in before:
                try:
                    extra.close()
                except Exception:
                    pass
