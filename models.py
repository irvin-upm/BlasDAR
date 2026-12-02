import re
from datetime import date, datetime, timezone
from zoneinfo import ZoneInfo
from urllib.parse import urljoin, urlparse

TZ = ZoneInfo('Asia/Kuala_Lumpur')
BASE_URL = 'https://putrablastdk.upm.edu.my'


def normalize_date(value):
    """ISO date/time; unknown or unparseable values stay None, never guessed."""
    if value is None or value == '':
        return None
    try:
        if isinstance(value, (int, float)) or (isinstance(value, str) and value.isdigit()):
            return datetime.fromtimestamp(int(value), timezone.utc).astimezone(TZ).isoformat()
        if isinstance(value, str):
            if re.fullmatch(r'\d{4}-\d{2}-\d{2}', value):
                return date.fromisoformat(value).isoformat()
            value = datetime.fromisoformat(value.replace('Z', '+00:00'))
        if isinstance(value, datetime):
            return (value if value.tzinfo else value.replace(tzinfo=TZ)).astimezone(TZ).isoformat()
        if isinstance(value, date):
            return value.isoformat()
    except (ValueError, TypeError, OverflowError, OSError):
        pass
    return None


def classify(title, component='', url=''):
    text = f'{title} {component or ""} {url or ""}'.lower()
    for label, pattern in [
        ('Quiz', r'\b(quiz|kuiz)\b|mod_quiz'),
        ('Test', r'\b(test|exam|midterm|ujian|peperiksaan)\b'),
        ('Presentation', r'\b(presentation|pembentangan)\b'),
        ('Lab', r'\b(lab|practical|amali|laboratory)\b'),
        ('Project', r'\b(project|projek)\b'),
        ('Assignment', r'\b(assignment|tugasan|homework|assign|submission)\b|mod_assign')]:
        if re.search(pattern, text):
            return label
    return 'Other'


def event_phase(title, event_type=''):
    kind = (event_type or '').lower().strip()
    if kind in {'due', 'close', 'closing', 'cutoff'}:
        return 'cutoff' if kind == 'cutoff' else 'deadline'
    if kind in {'open', 'opening', 'start', 'available'}:
        return 'opening'
    if re.search(r'\b(is due|due date|deadline|closes|closing date|tarikh akhir|tutup)\b', title, re.I):
        return 'deadline'
    if re.search(r'\b(opens|opening date|available from|dibuka)\b', title, re.I):
        return 'opening'
    return 'unknown'


def safe_activity_url(value):
    if not value:
        return None
    url = urljoin(BASE_URL, value)
    p = urlparse(url)
    if p.scheme == 'https' and p.netloc == 'putrablastdk.upm.edu.my' and p.path.startswith('/mod/'):
        return url
    return None
