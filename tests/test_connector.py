import unittest
from pathlib import Path
from importlib.util import find_spec
from models import normalize_date, event_phase, safe_activity_url
from scraper import parse_calendar_html, apply_event_details, monthly_dates, apply_monthly_dates
from calendar_feed import validate_url, parse_ics

ROOT = Path(__file__).resolve().parents[1]

class ConnectorTests(unittest.TestCase):
    def test_html(self):
        events = parse_calendar_html((ROOT / 'examples/calendar_fixture.html').read_text())
        self.assertEqual(len(events), 3)
        self.assertEqual(events[0]['course'], 'Database Systems')
        self.assertEqual(events[0]['due_date'], '2026-12-04T23:59:00+08:00')
        self.assertEqual(events[1]['phase'], 'opening')
        self.assertIsNone(events[1]['due_date'])
        self.assertIsNone(events[2]['due_date'])

    def test_details_and_monthly_fallback(self):
        records = parse_calendar_html('<div data-type="event" data-event-id="123" data-event-title="Assignment is due"></div><div data-type="event" data-event-id="124" data-event-title="Quiz opens"></div><div data-type="event" data-event-id="125" data-event-title="Test is due"></div>')
        apply_event_details(records, [{'id':123,'timestart':1796399940},{'id':999,'timestart':1796399940}])
        self.assertEqual(records[0]['due_date'], normalize_date(1796399940))
        self.assertEqual(records[0]['date_source'], 'Moodle event details')
        dates = monthly_dates('<table><tr><td data-day-timestamp="1796399940"><a data-action="view-event" data-event-id="124">Quiz</a></td></tr></table>')
        apply_monthly_dates(records, dates)
        self.assertEqual(records[1]['event_date'], normalize_date(1796399940)[:10])
        self.assertIsNone(records[1]['due_date'])
        self.assertIsNone(records[2]['event_date'])

    def test_date(self):
        self.assertEqual(normalize_date('2026-12-04'), '2026-12-04')
        self.assertIsNone(normalize_date('Friday evening'))
        self.assertEqual(event_phase('Meeting'), 'unknown')
        self.assertEqual(event_phase('Assignment', 'cutoff'), 'cutoff')

    def test_urls(self):
        self.assertIsNone(safe_activity_url('https://example.com/mod/assign/'))
        with self.assertRaises(ValueError):
            validate_url('https://example.com/calendar/export_execute.php')
        self.assertEqual(validate_url('https://putrablastdk.upm.edu.my/calendar/export_execute.php'), 'https://putrablastdk.upm.edu.my/calendar/export_execute.php')

    @unittest.skipUnless(find_spec('icalendar'), 'icalendar not installed')
    def test_ics(self):
        events = parse_ics((ROOT / 'examples/sample.ics').read_bytes())
        self.assertEqual(events[0]['due_date'], '2026-12-04T23:59:00+08:00')
        self.assertEqual(events[0]['course'], 'Database Systems')

if __name__ == '__main__':
    unittest.main()
