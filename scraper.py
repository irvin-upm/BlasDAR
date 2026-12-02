from bs4 import BeautifulSoup
from urllib.parse import urlparse, urlencode
from datetime import datetime
from models import TZ
from models import BASE_URL, normalize_date, classify, event_phase, safe_activity_url, is_assign_url, parse_submission_status

MAX_STATUS_PAGES = 60

CALENDAR_URL = BASE_URL + '/calendar/view.php?view=upcoming'
SELECTOR = '[data-type="event"][data-event-id]'


def text_of(element):
    return element.get_text(' ', strip=True) if element else None


def parse_calendar_html(html):
    soup = BeautifulSoup(html, 'html.parser')
    result = []
    seen = set()
    for card in soup.select(SELECTOR):
        event_id = card.get('data-event-id')
        if event_id in seen:
            continue
        seen.add(event_id)
        title = card.get('data-event-title') or text_of(card.select_one('.eventname, .card-title, h3, h4')) or 'Untitled event'
        course = card.select_one('a[href*="/course/view.php"]')
        activity = card.select_one('a[href*="/mod/"]')
        url = safe_activity_url(activity.get('href')) if activity else None
        event_type = card.get('data-event-eventtype')
        component = card.get('data-event-component')
        time_tag = card.select_one('time[datetime]')
        event_date = normalize_date(card.get('data-event-timestart')) or normalize_date(time_tag.get('datetime') if time_tag else None)
        phase = event_phase(title, event_type)
        result.append({
            'id': str(event_id), 'title': title,
            'course_id': card.get('data-course-id'), 'course': text_of(course),
            'assessment_type': classify(title, component, url), 'event_type': event_type,
            'phase': phase, 'event_date': event_date,
            'due_date': event_date if phase == 'deadline' else None,
            'component': component, 'activity_url': url,
            'date_source': 'calendar timestamp' if event_date else None,
            'description': text_of(card.select_one('.description-content')),
            'raw_text': text_of(card), 'source': 'PutraBLAST browser'
        })
    return result


def apply_event_details(events, details):
    """Only match exact IDs already visible in the student's calendar."""
    by_id = {str(d.get('id')): d for d in details if isinstance(d, dict)}
    for event in events:
        d = by_id.get(event['id'])
        if not d:
            continue
        stamp = d.get('timestart')
        if not stamp or str(stamp) == '0':
            continue
        value = normalize_date(stamp)
        if not value:
            continue
        event['event_date'] = value
        event['due_date'] = value if event['phase'] == 'deadline' else None
        event['date_source'] = 'Moodle event details'
    return events


def monthly_dates(html):
    """Use the calendar's explicit day cell, never a guessed time."""
    soup = BeautifulSoup(html, 'html.parser')
    result = {}
    conflicts = set()
    for cell in soup.select('td[data-day-timestamp]'):
        value = normalize_date(cell.get('data-day-timestamp'))
        if not value:
            continue
        for link in cell.select('a[data-action="view-event"][data-event-id]'):
            eid = link.get('data-event-id')
            day = value[:10]
            if eid in result and result[eid] != day:
                conflicts.add(eid)
            result[eid] = day
    return {k:v for k,v in result.items() if k not in conflicts}


def apply_monthly_dates(events, dates):
    for e in events:
        if not e.get('event_date') and e['id'] in dates:
            e['event_date'] = dates[e['id']]
            e['due_date'] = dates[e['id']] if e['phase'] == 'deadline' else None
            e['date_source'] = 'Moodle monthly calendar (date only)'
    return events


# Moodle uses this read-only browser-side repository to open event details.
# No session tokens are extracted or sent to StudySync.
EVENT_DETAILS_JS = """ids => new Promise(resolve => {
    let done = false;
    const finish = value => { if (!done) { done = true; clearTimeout(timer); resolve(value); } };
    const timer = setTimeout(() => finish([]), 18000);
    if (typeof window.require !== 'function') return finish([]);
    try {
        window.require(['core/ajax'], ajax => {
            try {
                const calls = ajax.call(ids.map(id => ({methodname:'core_calendar_get_calendar_event_by_id', args:{eventid:Number(id)}})));
                Promise.all(calls.map(call => Promise.resolve(call).then(r => {
                    const e = r && r.event;
                    return e ? {id:e.id, timestart:e.timestart} : null;
                }, () => null))).then(rows => finish(rows.filter(Boolean)), () => finish([]));
            } catch (_) { finish([]); }
        }, () => finish([]));
    } catch (_) { finish([]); }
})"""


class PutraBlastScraper:
    def __init__(self, page):
        self.page = page

    def scrape_calendar(self):
        print('[SCRAPER] Opening upcoming calendar...')
        self.page.goto(CALENDAR_URL, wait_until='domcontentloaded', timeout=60000)
        parsed = urlparse(self.page.url)
        if parsed.scheme != 'https' or parsed.hostname != 'putrablastdk.upm.edu.my' or not parsed.path.startswith('/calendar/'):
            raise RuntimeError('Calendar unavailable or session expired. Reconnect interactively.')
        self.page.locator('.calendarwrapper').first.wait_for(state='attached', timeout=20000)
        # This is a standard Moodle candidate selector, not verified on UPM.
        events = parse_calendar_html(self.page.content())
        if not events:
            raise RuntimeError('No matching event cards found. Calendar may be empty or customized. Existing output was not overwritten. Try the calendar feed or inspect the actual calendar markup locally.')
        missing = [e['id'] for e in events if not e.get('event_date') and e['id'].isdigit()]
        print(f'[SCRAPER] {len(events)} events, {len(missing)} require date lookup.', flush=True)
        # Only the IDs obtained from the authorized calendar; small bounded batches.
        for start in range(0, min(len(missing), 60), 15):
            try:
                details = self.page.evaluate(EVENT_DETAILS_JS, missing[start:start+15])
                apply_event_details(events, details)
            except Exception:
                print('[SCRAPER] Calendar detail lookup unavailable.', flush=True)
                break
        if any(not e.get('event_date') for e in events):
            # Read the current and next two calendar months if necessary.
            now = datetime.now(TZ)
            for offset in range(3):
                y, m0 = divmod(now.year*12 + now.month-1+offset, 12)
                ts = int(datetime(y, m0+1, 1, 12, tzinfo=TZ).timestamp())
                try:
                    self.page.goto(BASE_URL + '/calendar/view.php?' + urlencode({'view':'month','time':ts}), wait_until='domcontentloaded', timeout=30000)
                    parsed = urlparse(self.page.url)
                    if parsed.scheme != 'https' or parsed.netloc != 'putrablastdk.upm.edu.my' or not parsed.path.startswith('/calendar/'):
                        break
                    self.page.locator('.calendarwrapper').first.wait_for(state='attached', timeout=10000)
                    apply_monthly_dates(events, monthly_dates(self.page.content()))
                except Exception:
                    print('[SCRAPER] Monthly date lookup unavailable.', flush=True)
                    break
                if all(e.get('event_date') for e in events):
                    break
        self.apply_submission_statuses(events)
        dated = sum(bool(e.get('event_date')) for e in events)
        print(f'[SCRAPER] Dated events: {dated}/{len(events)}.', flush=True)
        return events

    def apply_submission_statuses(self, events):
        """Open each assignment page once (same signed-in browser) and read its submission status."""
        urls = []
        for e in events:
            url = e.get('activity_url')
            if is_assign_url(url) and url not in urls:
                urls.append(url)
        statuses = {}
        request = self.page.context.request
        for url in urls[:MAX_STATUS_PAGES]:
            try:
                response = request.get(url, timeout=15000, max_redirects=0)
                if response.ok:
                    statuses[url] = parse_submission_status(response.text())
            except Exception:
                print('[SCRAPER] Submission status lookup unavailable.', flush=True)
                break
        for e in events:
            e['submission_status'] = statuses.get(e.get('activity_url'))
        known = sum(1 for v in statuses.values() if v)
        print(f'[SCRAPER] Submission status found for {known}/{len(urls)} assignments.', flush=True)
        return events
