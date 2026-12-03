import json
import tempfile
import threading
import time
import unittest
from pathlib import Path
from http.server import ThreadingHTTPServer
from urllib.request import urlopen, Request
from urllib.error import HTTPError

from timetable import parse_timetable_html, parse_class, parse_slot

FIXTURE = (Path(__file__).parent.parent / 'examples' / 'esmp_myschedule_fixture.html').read_text(encoding='utf-8')


class ParserTests(unittest.TestCase):
    def test_fixture_layout(self):
        t = parse_timetable_html(FIXTURE)
        self.assertEqual(len(t['slots']), 15)
        self.assertEqual(t['slots'][0], {'start': '08:00', 'end': '09:00'})
        self.assertEqual(t['slots'][-1], {'start': '22:00', 'end': '23:00'})
        monday = [e for e in t['entries'] if e['day'] == 0]
        self.assertEqual([(e['code'], e['start']) for e in monday],
                         [('ABC1101', '09:00'), ('ABC1101', '10:00'), ('XYZ2202', '14:00')])
        self.assertEqual(monday[2]['venue'], 'BK1(FAKE)')
        self.assertEqual(monday[2]['kind'], 'TUTORIAL')
        self.assertEqual(monday[0]['group'], '3')
        self.assertFalse([e for e in t['entries'] if e['day'] >= 5])

    def test_my_timetable_list(self):
        html = (Path(__file__).parent.parent / 'examples' / 'esmp_mytimetable_fixture.html').read_text(encoding='utf-8')
        t = parse_timetable_html(html)
        self.assertEqual(t['slots'][0], {'start': '08:00', 'end': '09:00'})
        self.assertEqual(t['slots'][-1], {'start': '22:00', 'end': '23:00'})
        got = {(e['code'], e['kind'], e['day'], e['start']) for e in t['entries']}
        # S08 = Tuesday 8-9; K08-10 = Thursday 8-10 (second row of a merged course row).
        self.assertIn(('ABC1101', 'LECTURE', 1, '08:00'), got)
        self.assertIn(('ABC1101', 'LECTURE', 3, '08:00'), got)
        self.assertIn(('ABC1101', 'LECTURE', 3, '09:00'), got)
        self.assertNotIn(('ABC1101', 'LECTURE', 3, '10:00'), got)
        # Lab R14-17 = Wednesday 14, 15, 16, with the lab group and short lab location.
        lab = [e for e in t['entries'] if e['code'] == 'DEF2202' and e['kind'] == 'LAB']
        self.assertEqual([e['start'] for e in lab], ['14:00', '15:00', '16:00'])
        self.assertEqual((lab[0]['day'], lab[0]['group'], lab[0]['venue']), (2, '10', 'LAB1 FAKE'))
        tue = next(e for e in t['entries'] if e['code'] == 'ABC1101' and e['day'] == 1)
        self.assertEqual((tue['group'], tue['venue'], tue['name']), ('3', 'A1-10', 'INTRODUCTION TO SAMPLE DATA'))
        self.assertEqual(len(t['entries']), 18)

    def test_split_row_time_in_lab_column_is_a_lecture(self):
        # On the real page the second lecture row of a split course can shift, so its time
        # lands under LAB TIME. A course with no lab hours (3+0) must still get a lecture.
        head = ('<table><tr><th>NO.</th><th>CODE AND COURSE NAME</th><th>LECTURE GROUP</th><th>LECTURE TIME</th>'
                '<th>NOTES FOR STUDENT</th><th>VENUE</th><th>LAB GROUP</th><th>LAB TIME</th><th>LAB LOCATION</th></tr>')
        rows = ('<tr><td rowspan="2">1</td><td rowspan="2">ABC1101 - (SAMPLE) 3(3+0)</td><td rowspan="2">8</td>'
                '<td>S08</td><td></td><td>A1-04 - BILIK KULIAH (A1-04)</td><td></td><td></td><td></td></tr>'
                '<tr><td></td><td></td><td></td><td></td><td>K08-10</td><td></td><td>A3-10 - BILIK KULIAH (A3-10)</td></tr>'
                '<tr><td>2</td><td>DEF2202 - (SAMPLE LAB COURSE) 3(2+1)</td><td>9</td><td>I14-16</td><td></td>'
                '<td>BK2(FAKE) - BILIK 2</td><td>10</td><td>R14-17</td><td>LAB1 FAKE - SAMPLE LAB</td></tr></table>')
        t = parse_timetable_html(head + rows)
        abc = [(e['kind'], e['day'], e['start'], e['group'], e['venue']) for e in t['entries'] if e['code'] == 'ABC1101']
        self.assertEqual(sorted(abc), [('LECTURE', 1, '08:00', '8', 'A1-04'),
                                       ('LECTURE', 3, '08:00', '8', 'A3-10'), ('LECTURE', 3, '09:00', '8', 'A3-10')])
        labs = [(e['day'], e['start'], e['group'], e['venue']) for e in t['entries'] if e['kind'] == 'LAB']
        self.assertEqual(labs, [(2, '14:00', '10', 'LAB1 FAKE'), (2, '15:00', '10', 'LAB1 FAKE'), (2, '16:00', '10', 'LAB1 FAKE')])

    def test_time_codes(self):
        from timetable import parse_time_codes
        self.assertEqual(parse_time_codes('S08'), [(1, 8, 9)])
        self.assertEqual(parse_time_codes('K08-10'), [(3, 8, 10)])
        self.assertEqual(parse_time_codes('I14-16, R09'), [(0, 14, 16), (2, 9, 10)])
        self.assertEqual(parse_time_codes('J10-12'), [(4, 10, 12)])
        self.assertEqual(parse_time_codes('K10-08'), [])

    def test_merged_cells_and_clashes(self):
        html = ('<table><tr><th>TIME / DAY</th><th>8.00 - 9.00</th><th>9.00 - 10.00</th><th>10.00 - 11.00</th></tr>'
                '<tr><td>ISNIN</td><td colspan="2">ABC1101 (GROUP 1) A1 (LECTURE)</td>'
                '<td>DEF2202 (GROUP 2) B2 (LAB) GHI3303 (GROUP 3) C3 (TUTORIAL)</td></tr></table>')
        t = parse_timetable_html(html)
        self.assertEqual([(e['code'], e['start'], e['end']) for e in t['entries']],
                         [('ABC1101', '08:00', '10:00'), ('DEF2202', '10:00', '11:00'), ('GHI3303', '10:00', '11:00')])

    def test_rejects_pages_without_timetable(self):
        for html in ('', '<p>Please relogin</p>', '<table><tr><td>MONDAY</td><td>x</td></tr></table>', None):
            self.assertIsNone(parse_timetable_html(html))

    def test_helpers(self):
        self.assertEqual(parse_slot('13.00 - 14.00'), ('13:00', '14:00'))
        self.assertIsNone(parse_slot('14.00 - 13.00'))
        self.assertEqual(parse_class('no code here')['code'], None)


class CloudTimetableTests(unittest.TestCase):
    def test_endpoint(self):
        import io
        from unittest.mock import patch
        import cloud
        origin = 'http://127.0.0.1:8765'
        with cloud.LOCK:
            cloud.SESSIONS.clear()

        def call(path, token='', body=None, method='POST'):
            data = json.dumps(body or {}).encode() if method == 'POST' else b''
            env = {'REQUEST_METHOD': method, 'PATH_INFO': path, 'HTTP_ORIGIN': origin, 'HTTP_X_STUDYSYNC': '1',
                   'HTTP_X_STUDYSYNC_VIEW': token, 'CONTENT_LENGTH': str(len(data)), 'wsgi.input': io.BytesIO(data)}
            status = []
            res = b''.join(cloud.application(env, lambda s, h: status.append(s)))
            return int(status[0][:3]), json.loads(res)

        with patch('cloud.origins', return_value={origin}):
            a = call('/api/open')[1]['view_token']
            b = call('/api/open')[1]['view_token']
            self.assertIsNone(call('/api/state', a, method='GET')[1]['timetable'])
            self.assertEqual(call('/api/timetable', a, {'format': 'json', 'content': 'x'})[0], 400)
            code, s = call('/api/timetable', a, {'format': 'html', 'content': FIXTURE})
            self.assertEqual(code, 200)
            self.assertEqual(len(s['timetable']['entries']), 11)
            self.assertIsNone(call('/api/state', b, method='GET')[1]['timetable'])
            self.assertEqual(call('/api/timetable', a, {'format': 'html', 'content': FIXTURE})[0], 429)
            with cloud.LOCK:
                cloud.SESSIONS[a]['timetable_attempt'] = 0
            code, s = call('/api/timetable', a, {'format': 'html', 'content': '<p>no table</p>'})
            self.assertEqual(code, 422)
            self.assertEqual(len(s['timetable']['entries']), 11)


class LocalTimetableTests(unittest.TestCase):
    def test_import_and_connect(self):
        from webapp import SyncEngine, make_handler
        with tempfile.TemporaryDirectory() as d:
            fetched = parse_timetable_html(FIXTURE)
            engine = SyncEngine(Path(d) / 'events.json', lambda _: [], fetch_timetable=lambda: fetched)
            server = ThreadingHTTPServer(('127.0.0.1', 0), make_handler(engine, 0))
            port = server.server_port
            server.RequestHandlerClass = make_handler(engine, port)
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            base = f'http://127.0.0.1:{port}'

            def post(path, token=None, body=None):
                headers = {'Origin': base, 'X-StudySync': '1', 'Content-Type': 'application/json'}
                if token:
                    headers['X-StudySync-View'] = token
                return urlopen(Request(base + '/api/' + path, data=json.dumps(body).encode() if body else b'',
                                       method='POST', headers=headers))
            try:
                token = json.load(post('open'))['view_token']
                # Not signed in to PutraBLAST yet: e-SMP connect is refused.
                with self.assertRaises(HTTPError) as ctx:
                    post('timetable', token)
                self.assertEqual(ctx.exception.code, 409)
                post('connect', token)
                deadline = time.monotonic() + 3
                while not engine.snapshot()['signed_in'] and time.monotonic() < deadline:
                    time.sleep(.01)
                self.assertEqual(post('timetable', token).status, 202)
                while engine.snapshot()['timetable_busy'] and time.monotonic() < deadline:
                    time.sleep(.01)
                self.assertEqual(len(engine.snapshot()['timetable']['entries']), 11)
                self.assertTrue((Path(d) / 'timetable.json').exists())
                self.assertEqual(post('timetable-import', token, {'content': FIXTURE}).status, 202)
                with self.assertRaises(HTTPError) as ctx:
                    post('timetable-import', token, {'content': '<p>nothing</p>'})
                self.assertEqual(ctx.exception.code, 409)
                self.assertIsNone(json.load(post('open'))['timetable'])
            finally:
                server.shutdown()
                server.server_close()
                thread.join()


if __name__ == '__main__':
    unittest.main()
