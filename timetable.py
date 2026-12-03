"""Parse the e-SMP "MySchedule" class timetable.

The timetable is a grid: time slots as column headers ("8.00 - 9.00"),
days as row headers ("MONDAY"), and class cells such as
"SSW3302 (GROUP 1) A2-07 (LECTURE)". Only the timetable is kept; the rest
of the e-SMP page (student details, menus) is discarded.
"""
import re

DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
DAY_NAMES = {
    'monday': 0, 'mon': 0, 'isnin': 0,
    'tuesday': 1, 'tue': 1, 'tues': 1, 'selasa': 1,
    'wednesday': 2, 'wed': 2, 'rabu': 2,
    'thursday': 3, 'thu': 3, 'thur': 3, 'thurs': 3, 'khamis': 3,
    'friday': 4, 'fri': 4, 'jumaat': 4,
    'saturday': 5, 'sat': 5, 'sabtu': 5,
    'sunday': 6, 'sun': 6, 'ahad': 6,
}
TIME_RANGE = re.compile(r'(\d{1,2})\s*[.:]\s*(\d{2})\s*(?:-|–|—|to|hingga)\s*(\d{1,2})\s*[.:]\s*(\d{2})', re.I)
COURSE_CODE = re.compile(r'\b[A-Z]{3}\s?\d{4}[A-Z]?\b')
GROUP = re.compile(r'\(\s*(?:GROUP|GRP|KUMPULAN)\s*([^)]*?)\s*\)', re.I)
KIND = re.compile(r'\(\s*(LECTURE|LAB|LABORATORY|TUTORIAL|KULIAH|AMALI|PRACTICAL|SEMINAR|STUDIO|FIELD\s*WORK|AMALI/LAB)\s*\)', re.I)
MAX_HTML = 3 * 1024 * 1024
MAX_ENTRIES = 400


def _clean(text, limit=120):
    return re.sub(r'\s+', ' ', text or '').strip()[:limit]


def _time(h, m):
    h, m = int(h), int(m)
    if not (0 <= h <= 24 and 0 <= m < 60):
        return None
    return f'{h:02d}:{m:02d}'


def parse_slot(text):
    """'8.00 - 9.00' -> ('08:00', '09:00'); anything else -> None."""
    match = TIME_RANGE.search(text or '')
    if not match:
        return None
    start, end = _time(*match.group(1, 2)), _time(*match.group(3, 4))
    return (start, end) if start and end and start < end else None


def parse_day(text):
    word = re.sub(r'[^a-z]', '', (text or '').split('(')[0].lower())
    return DAY_NAMES.get(word)


def parse_class(text):
    """One class block -> {'code','group','venue','kind','text'}."""
    text = _clean(text, 300)
    code = COURSE_CODE.search(text)
    group = GROUP.search(text)
    kind = KIND.search(text)
    venue = text
    for match in (code, group, kind):
        if match:
            venue = venue.replace(match.group(0), ' ')
    venue = re.sub(r'\(\s*\)', ' ', venue)
    venue = _clean(re.sub(r'\s+\)', ')', re.sub(r'\(\s+', '(', venue)))
    return {
        'code': code.group(0).replace(' ', '') if code else None,
        'group': _clean(group.group(1), 20) if group else None,
        'venue': venue or None,
        'kind': kind.group(1).upper() if kind else None,
        'text': _clean(text),
    }


def split_classes(text):
    """A cell can hold more than one class (a clash); split at each course code."""
    text = _clean(text, 600)
    if not text:
        return []
    starts = [m.start() for m in COURSE_CODE.finditer(text)]
    if len(starts) <= 1:
        return [text]
    starts[0] = 0
    return [text[a:b] for a, b in zip(starts, starts[1:] + [len(text)])]


def _rows(table, with_own=False):
    """Expand colspan/rowspan into a grid. with_own also returns, per row, the cells that row itself contains."""
    rows = table.select(':scope > tr, :scope > thead > tr, :scope > tbody > tr, :scope > tfoot > tr')
    grid, owns, pending = [], [], {}
    for tr in rows:
        out, col = [], 0
        cells = tr.find_all(['td', 'th'], recursive=False)
        queue = list(cells)
        while queue or col in pending:
            if col in pending:
                cell, left = pending[col]
                out.append(cell)
                if left > 1:
                    pending[col] = (cell, left - 1)
                else:
                    del pending[col]
                col += 1
                continue
            cell = queue.pop(0)
            try:
                span = max(1, min(int(cell.get('colspan', 1)), 48))
                down = max(1, min(int(cell.get('rowspan', 1)), 14))
            except (TypeError, ValueError):
                span, down = 1, 1
            for _ in range(span):
                out.append(cell)
                if down > 1:
                    pending[col] = (cell, down - 1)
                col += 1
        grid.append(out)
        owns.append(cells)
    return (grid, owns) if with_own else grid


def _parse_table(table):
    grid = _rows(table)
    header_at = slots = None
    for i, row in enumerate(grid):
        found = {c: parse_slot(cell.get_text(' ', strip=True)) for c, cell in enumerate(row)}
        found = {c: s for c, s in found.items() if s}
        if len(found) >= 2:
            header_at, slots = i, found
            break
    if header_at is None:
        return None
    entries, days_seen = [], set()
    for row in grid[header_at + 1:]:
        if not row:
            continue
        day = parse_day(row[0].get_text(' ', strip=True))
        if day is None:
            continue
        days_seen.add(day)
        columns = sorted(c for c in slots if c < len(row))
        i = 0
        while i < len(columns):
            c = columns[i]
            cell = row[c]
            j = i
            # A merged cell (colspan) covers several hours: keep it as one class.
            while j + 1 < len(columns) and row[columns[j + 1]] is cell:
                j += 1
            text = cell.get_text(' ', strip=True)
            if text and cell is not row[0]:
                for chunk in split_classes(text):
                    item = parse_class(chunk)
                    if item['text']:
                        entries.append(dict(item, day=day, start=slots[c][0], end=slots[columns[j]][1]))
            i = j + 1
    if not days_seen:
        return None
    hours = sorted(set(slots.values()))
    return {'slots': [{'start': s, 'end': e} for s, e in hours], 'entries': entries[:MAX_ENTRIES],
            'days': len(days_seen)}


# e-SMP "My Timetable" list: one row per course, times as Malay day letter + hours,
# e.g. S08 (Selasa 8-9), K08-10 (Khamis 8-10), I14-16 (Isnin 14-16), R09, J10-12.
DAY_LETTERS = {'I': 0, 'S': 1, 'R': 2, 'K': 3, 'J': 4, 'SB': 5, 'SA': 5, 'A': 6, 'AH': 6}
TIME_CODE = re.compile(r'\b(SB|SA|AH|[ISRKJA])\s?(\d{1,2})(?:\s*-\s*(\d{1,2}))?\b')
LIST_COLUMNS = {
    'course': re.compile(r'code|course', re.I),
    'lecture_group': re.compile(r'lecture\s*group|kumpulan\s*kuliah', re.I),
    'lecture_time': re.compile(r'lecture\s*time|masa\s*kuliah', re.I),
    'venue': re.compile(r'^\s*(venue|tempat|lokasi)\s*$', re.I),
    'lab_group': re.compile(r'lab\s*group|kumpulan\s*amali', re.I),
    'lab_time': re.compile(r'lab\s*time|masa\s*amali', re.I),
    'lab_location': re.compile(r'lab\s*location|lokasi\s*amali|tempat\s*amali', re.I),
}


def parse_time_codes(text):
    """'K08-10' -> [(3, 8, 10)]; a single hour 'S08' lasts one hour."""
    out = []
    for letters, start, end in TIME_CODE.findall((text or '').upper()):
        start = int(start)
        end = int(end) if end else start + 1
        if letters in DAY_LETTERS and 0 <= start < end <= 24:
            out.append((DAY_LETTERS[letters], start, end))
    return out


def _short_venue(text):
    """'A1-04 - BILIK KULIAH AKADEMIK PUSAT (A1-04)' -> 'A1-04'."""
    return _clean(re.split(r'\s+-\s+', _clean(text, 300), maxsplit=1)[0], 60) or None


def _parse_list_table(table):
    grid, owns = _rows(table, with_own=True)
    header_at = columns = None
    for i, row in enumerate(grid):
        names = [_clean(c.get_text(' ', strip=True), 60) for c in row]
        found = {}
        for key, pattern in LIST_COLUMNS.items():
            for c, name in enumerate(names):
                if pattern.search(name) and c not in found.values():
                    # 'course' must not grab the 'lecture group' column and similar.
                    if key == 'course' and re.search(r'group|time|venue|lab', name, re.I):
                        continue
                    found[key] = c
                    break
        if 'lecture_time' in found and 'course' in found:
            header_at, columns = i, found
            break
    if header_at is None:
        return None
    entries, seen = [], set()

    def cell(row, key):
        c = columns.get(key)
        return row[c].get_text(' ', strip=True) if c is not None and c < len(row) else ''

    for row, own in zip(grid[header_at + 1:], owns[header_at + 1:]):
        course = _clean(cell(row, 'course'), 200)
        code = COURSE_CODE.search(course)
        if not code:
            continue
        code = code.group(0).replace(' ', '')
        # 'ABC1101 - (COURSE NAME) 3(3+0)' -> 'COURSE NAME'
        name = re.sub(r'^\W*' + code + r'[\s-]*', '', course)
        name = re.sub(r'\s*\d+\s*\(\s*\d+\s*\+\s*\d+\s*\)\s*$', '', name).strip(' -')
        if name.startswith('(') and name.endswith(')'):
            name = name[1:-1]
        name = _clean(name, 120) or None
        lab_group = _clean(cell(row, 'lab_group'), 20)
        lab_place = _clean(cell(row, 'lab_location'), 200)
        # Credits '3(2+1)': the '+1' is the lab part. '3(3+0)' means the course has no lab,
        # so a time that lands in the Lab Time column (a split second lecture row) is a lecture.
        credit = re.search(r'\(\s*\d+\s*\+\s*(\d+)\s*\)', course)
        has_lab = int(credit.group(1)) > 0 if credit else bool(lab_group or lab_place)
        # Venue-like text in this row's own cells ('A3-10 - BILIK KULIAH ...'), for split rows.
        own_places = [t for t in (_clean(c.get_text(' ', strip=True), 200) for c in own)
                      if ' - ' in t and not COURSE_CODE.match(t) and not TIME_CODE.fullmatch(t.upper())]
        for column, time_key in (('LECTURE', 'lecture_time'), ('LAB', 'lab_time')):
            kind = 'LAB' if column == 'LAB' and has_lab else 'LECTURE'
            if kind == 'LAB':
                group, place = lab_group or None, lab_place
            else:
                group = _clean(cell(row, 'lecture_group'), 20) or None
                place = _clean(cell(row, 'venue'), 200)
                if column == 'LAB' or (columns.get('venue') is not None and columns['venue'] < len(row)
                                       and not any(row[columns['venue']] is c for c in own) and own_places):
                    place = next((t for t in own_places if t != lab_place), place)
            for day, start, end in parse_time_codes(cell(row, time_key)):
                # One entry per hour, like the e-SMP printed timetable.
                for hour in range(start, end):
                    key = (code, kind, day, hour)
                    if key in seen:
                        continue
                    seen.add(key)
                    venue = _short_venue(place)
                    text = ' '.join(filter(None, [code, f'(GROUP {group})' if group else None, venue, f'({kind})']))
                    entries.append({'code': code, 'group': group, 'venue': venue, 'kind': kind, 'text': text,
                                    'name': name, 'venue_full': place or None,
                                    'day': day, 'start': f'{hour:02d}:00', 'end': f'{hour + 1:02d}:00'})
    if not entries:
        return None
    first = min([8] + [int(e['start'][:2]) for e in entries])
    last = max([23] + [int(e['end'][:2]) for e in entries])
    slots = [{'start': f'{h:02d}:00', 'end': f'{h + 1:02d}:00'} for h in range(first, last)]
    return {'slots': slots, 'entries': entries[:MAX_ENTRIES], 'days': len({e['day'] for e in entries})}


def parse_timetable_html(html):
    """Find the class timetable in an e-SMP page. Returns None if there is none.

    Reads either the "My Timetable" course list or the printed day/time grid."""
    if not isinstance(html, str) or not html.strip() or len(html) > MAX_HTML:
        return None
    from bs4 import BeautifulSoup
    soup = BeautifulSoup(html, 'html.parser')
    best = None
    for table in soup.find_all('table'):
        listed = _parse_list_table(table)
        if listed and (best is None or len(listed['entries']) > len(best['entries'])):
            best = listed
    for table in [] if best else soup.find_all('table'):
        parsed = _parse_table(table)
        if parsed and (best is None or (parsed['days'], len(parsed['entries'])) > (best['days'], len(best['entries']))):
            best = parsed
    if not best:
        return None
    best.pop('days')
    best['entries'].sort(key=lambda e: (e['day'], e['start'], e['code'] or ''))
    return best
