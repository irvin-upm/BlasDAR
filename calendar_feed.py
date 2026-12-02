import os
from urllib.parse import urlparse
from models import normalize_date, classify, event_phase, safe_activity_url


def validate_url(url):
    p = urlparse(url)
    if p.scheme != 'https' or p.netloc != 'putrablastdk.upm.edu.my' or p.path != '/calendar/export_execute.php' or p.fragment:
        raise ValueError('Expected the official PutraBLAST HTTPS calendar export URL.')
    return url


def parse_ics(content):
    from icalendar import Calendar
    calendar = Calendar.from_ical(content)
    events = []
    for item in calendar.walk('VEVENT'):
        if not item.get('DTSTART') or not item.get('UID'):
            continue
        title = str(item.get('SUMMARY', 'Untitled event'))
        categories = []
        for key, value in item.property_items():
            if key == 'CATEGORIES':
                categories.extend(str(v) for v in getattr(value, 'cats', []))
        date = normalize_date(item.decoded('DTSTART'))
        url = safe_activity_url(str(item.get('URL', '')))
        phase = event_phase(title)
        events.append({
            'id': str(item['UID']), 'title': title, 'course_id': None,
            'course': ', '.join(categories) or None,
            'assessment_type': classify(title, url=url), 'event_type': None,
            'phase': phase, 'event_date': date,
            'due_date': date if phase == 'deadline' else None,
            'description': str(item.get('DESCRIPTION', '')) or None,
            'activity_url': url, 'last_modified': normalize_date(item.decoded('LAST-MODIFIED')) if item.get('LAST-MODIFIED') else None,
            'source': 'PutraBLAST calendar feed'
        })
    return events


def fetch_feed():
    import requests
    from dotenv import load_dotenv
    load_dotenv()
    url = os.getenv('PUTRABLAST_CALENDAR_URL')
    if not url:
        raise ValueError('Set PUTRABLAST_CALENDAR_URL in your private .env file.')
    validate_url(url)
    try:
        with requests.get(url, timeout=(10, 30), allow_redirects=False, stream=True) as response:
            if response.status_code != 200:
                raise RuntimeError(f'Calendar feed returned HTTP {response.status_code}.')
            data = bytearray()
            for chunk in response.iter_content(65536):
                data.extend(chunk)
                if len(data) > 10 * 1024 * 1024:
                    raise RuntimeError('Calendar feed exceeds the 10 MB limit.')
    except requests.RequestException:
        raise RuntimeError('Could not retrieve the calendar feed. Check your connection and private URL.') from None
    if not data.lstrip().startswith(b'BEGIN:VCALENDAR'):
        raise RuntimeError('Response is not an iCalendar file.')
    return parse_ics(bytes(data))
