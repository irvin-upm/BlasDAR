import io
import json
import unittest
from pathlib import Path

import cloud

DEMO = Path(__file__).parent.parent / 'cloud_web' / 'demo-events.json'


class DemoDatasetTests(unittest.TestCase):
    def test_dataset_imports_cleanly(self):
        data = json.loads(DEMO.read_text(encoding='utf-8'))
        events = cloud.sanitize_events(data['events'])
        self.assertEqual(len(events), 30)
        work = [e for e in events if e['assessment_type'] != 'Attendance']
        self.assertEqual(len(work), 9)
        self.assertEqual(sum(e['submission_status'] == 'not_submitted' for e in work), 6)
        self.assertEqual(sum(e['submission_status'] == 'submitted' for e in work), 3)
        self.assertTrue(all(e['due_date'] for e in work))
        self.assertTrue(all(e['event_date'].startswith('2026-12-') for e in events))
        # No real accounts or links in the judges' data.
        self.assertNotIn('upm.edu.my', DEMO.read_text(encoding='utf-8'))
        self.assertEqual([g['source'] for g in data['google_events']], ['google'])

    def test_served_as_json(self):
        out = {}
        body = b''.join(cloud.application({'REQUEST_METHOD': 'GET', 'PATH_INFO': '/demo-events.json', 'wsgi.input': io.BytesIO()},
                                          lambda s, h: out.update(status=s, headers=dict(h))))
        self.assertTrue(out['status'].startswith('200'))
        self.assertTrue(out['headers']['Content-Type'].startswith('application/json'))
        self.assertEqual(len(json.loads(body)['events']), 30)


if __name__ == '__main__':
    unittest.main()
