import io
import json
import os
import tempfile
import threading
import time
import unittest
from datetime import datetime
from pathlib import Path
from http.server import ThreadingHTTPServer
from unittest.mock import patch, MagicMock
from urllib.request import urlopen, Request
from urllib.error import HTTPError

import planner
from planner import MYT, PlannerError

NOW = datetime(2026, 12, 5, 9, 0, tzinfo=MYT)
PB = 'https://putrablastdk.upm.edu.my/mod/assign/view.php?id='
EVENTS = [
    {'id': '1', 'title': 'Lab 3 is due', 'course': 'ABC1101 SAMPLE', 'assessment_type': 'Lab', 'due_date': '2026-12-06T23:59:00+08:00',
     'submission_status': 'not_submitted', 'activity_url': PB + '1', 'description': 'secret notes'},
    {'id': '2', 'title': 'Essay is due', 'course': 'DEF2202', 'assessment_type': 'Assignment', 'due_date': '2026-12-07T23:59:00+08:00',
     'submission_status': 'submitted', 'activity_url': PB + '2'},
    {'id': '3', 'title': 'Final project is due', 'course': 'DEF2202', 'assessment_type': 'Project', 'due_date': '2026-12-20T23:59:00+08:00'},
    {'id': '4', 'title': 'Attendance', 'course': 'GHI3303', 'assessment_type': 'Attendance', 'event_date': '2026-12-06T08:00:00+08:00'},
    {'id': '5', 'title': 'Quiz opens', 'course': 'GHI3303', 'assessment_type': 'Quiz', 'event_date': '2026-12-06T08:00:00+08:00', 'due_date': None},
    {'id': '6', 'title': 'Ancient work', 'course': 'GHI3303', 'assessment_type': 'Assignment', 'due_date': '2026-10-01T23:59:00+08:00',
     'submission_status': 'not_submitted'},
    {'id': '7', 'title': 'Overdue lab', 'course': 'GHI3303', 'assessment_type': 'Lab', 'due_date': '2026-12-03T23:59:00+08:00',
     'submission_status': 'not_submitted'},
]
TIMETABLE = {'entries': [
    {'code': 'ABC1101', 'kind': 'LECTURE', 'day': 1, 'start': '08:00', 'end': '09:00'},
    {'code': 'ABC1101', 'kind': 'LECTURE', 'day': 3, 'start': '08:00', 'end': '09:00'},
    {'code': 'ABC1101', 'kind': 'LECTURE', 'day': 3, 'start': '09:00', 'end': '10:00'},
    {'code': 'DEF2202', 'kind': 'LAB', 'day': 2, 'start': '14:00', 'end': '15:00'},
    {'code': 'DEF2202', 'kind': 'LAB', 'day': 2, 'start': '15:00', 'end': '16:00'},
]}
ENV = {'ILMU_API_KEY': 'test-key', 'ILMU_BASE_URL': 'https://api.ilmu.ai/anthropic/', 'ILMU_MODEL': 'ilmu-glm-5.3'}


def ok_response(text='## Do first\n1. Lab 3', stop='end_turn'):
    r = MagicMock(status_code=200)
    r.json.return_value = {'content': [{'type': 'thinking', 'thinking': 'hidden'}, {'type': 'text', 'text': text}], 'stop_reason': stop}
    return r


class PlannerUnitTests(unittest.TestCase):
    def test_work_items_only_outstanding_work(self):
        items = planner.work_items(EVENTS, NOW)
        self.assertEqual([i['title'] for i in items], ['Overdue lab', 'Lab 3 is due', 'Final project is due'])
        self.assertEqual(items[1]['status'], 'not yet submitted')
        self.assertEqual(items[2]['status'], 'status unknown')
        self.assertEqual(items[1]['due'], 'Sun 06 Dec 2026, 11:59 PM')
        self.assertLess(items[0]['days_left'], 0)
        self.assertEqual(set(items[0]), {'ref', 'title', 'course', 'type', 'due', 'days_left', 'status'})
        self.assertEqual([i['ref'] for i in items], ['w1', 'w2', 'w3'])

    def test_class_times_merge_hours(self):
        self.assertEqual(planner.class_times(TIMETABLE),
                         ['Tue 08:00-09:00 ABC1101 lecture', 'Wed 14:00-16:00 DEF2202 lab', 'Thu 08:00-10:00 ABC1101 lecture'])
        self.assertEqual(planner.class_times(None), [])

    def test_validate_messages(self):
        good = [{'role': 'user', 'content': 'plan'}, {'role': 'assistant', 'content': 'ok'}, {'role': 'user', 'content': 'more'}]
        self.assertEqual(len(planner.validate_messages(good)), 3)
        for bad in ([], None, 'hi', [{'role': 'assistant', 'content': 'x'}], [{'role': 'user', 'content': ' '}],
                    [{'role': 'user', 'content': 'a'}, {'role': 'assistant', 'content': 'b'}],
                    [{'role': 'system', 'content': 'x'}], [{'role': 'user', 'content': 'x' * 2001}],
                    [{'role': 'user', 'content': 'x'}, {'role': 'assistant', 'content': 'y'}] * 10 + [{'role': 'user', 'content': 'z'}]):
            with self.assertRaises(PlannerError):
                planner.validate_messages(bad)

    def test_ask_sends_anthropic_style_request_without_private_data(self):
        with patch('planner.now', return_value=NOW), patch.dict(os.environ, ENV), patch('requests.post', return_value=ok_response()) as post:
            out = planner.ask([{'role': 'user', 'content': planner.FIRST_PROMPT}], EVENTS, TIMETABLE)
        self.assertEqual(out['reply'], '## Do first\n1. Lab 3')
        url, kwargs = post.call_args[0][0], post.call_args[1]
        self.assertEqual(url, 'https://api.ilmu.ai/anthropic/v1/messages')
        self.assertEqual(kwargs['headers']['x-api-key'], 'test-key')
        self.assertEqual(kwargs['headers']['anthropic-version'], '2023-06-01')
        body = kwargs['json']
        self.assertEqual(body['model'], 'ilmu-glm-5.3')
        self.assertEqual(body['messages'], [{'role': 'user', 'content': planner.FIRST_PROMPT}])
        self.assertIn('Lab 3 is due', body['system'])
        self.assertIn('Wed 14:00-16:00 DEF2202 lab', body['system'])
        for private in ('putrablastdk', 'secret notes', 'Essay is due', 'test-key'):
            self.assertNotIn(private, json.dumps(body))
        self.assertFalse(kwargs['allow_redirects'])

    def test_ask_errors(self):
        msgs = [{'role': 'user', 'content': 'plan'}]
        with patch.dict(os.environ, {'ILMU_API_KEY': ''}):
            with self.assertRaises(PlannerError) as ctx:
                planner.ask(msgs, EVENTS)
            self.assertEqual(ctx.exception.status, 503)
        for status, code in ((401, 502), (429, 429), (500, 502)):
            with patch.dict(os.environ, ENV), patch('requests.post', return_value=MagicMock(status_code=status, text='x')):
                with self.assertRaises(PlannerError) as ctx:
                    planner.ask(msgs, EVENTS)
                self.assertEqual(ctx.exception.status, code)
                self.assertNotIn('test-key', ctx.exception.message)
        import requests
        with patch.dict(os.environ, ENV), patch('requests.post', side_effect=requests.Timeout()):
            with self.assertRaises(PlannerError) as ctx:
                planner.ask(msgs, EVENTS)
            self.assertEqual(ctx.exception.status, 502)
        with patch.dict(os.environ, ENV), patch('requests.post', return_value=ok_response('long', 'max_tokens')):
            self.assertIn('cut short', planner.ask(msgs, EVENTS)['reply'])


class ScheduleTests(unittest.TestCase):
    def run_schedule(self, answer):
        with patch('planner.now', return_value=NOW), patch.dict(os.environ, ENV), patch('requests.post', return_value=ok_response(answer)) as post:
            return planner.schedule(EVENTS, TIMETABLE), post

    def test_schedule_maps_refs_to_events_and_clamps_dates(self):
        answer = '```json\n' + json.dumps([
            {'ref': 'w2', 'start': '2026-12-05', 'priority': 1, 'reason': 'Due tomorrow night'},
            {'ref': 'w3', 'start': '2027-01-30', 'priority': 2, 'reason': 'Big project'},   # after the due date
            {'ref': 'w1', 'start': '2026-11-01', 'priority': 3, 'reason': 'Overdue'},       # before today
            {'ref': 'w9', 'start': '2026-12-06', 'priority': 4},                            # unknown item
            {'ref': 'w2', 'start': '2026-12-06', 'priority': 5},                            # duplicate
        ]) + '\n```'
        out, post = self.run_schedule(answer)
        self.assertEqual(out['items'], 3)
        self.assertEqual([(s['id'], s['start'], s['priority']) for s in out['schedule']],
                         [('1', '2026-12-05', 1), ('3', '2026-12-20', 2), ('7', '2026-12-05', 3)])
        system = post.call_args[1]['json']['system']
        self.assertIn('"ref": "w1"', system)
        self.assertIn('Today is 2026-12-05', system)
        self.assertNotIn('putrablastdk', system)

    def test_schedule_unreadable_answer(self):
        with self.assertRaises(PlannerError) as ctx:
            self.run_schedule('Sure! Start the lab tomorrow.')
        self.assertEqual(ctx.exception.status, 502)

    def test_schedule_without_work_does_not_call_ai(self):
        with patch('requests.post') as post:
            self.assertEqual(planner.schedule([EVENTS[1]]), {'schedule': [], 'items': 0})
        post.assert_not_called()

    def test_chat_sees_todo_start_dates(self):
        with patch('planner.now', return_value=NOW), patch.dict(os.environ, ENV), patch('requests.post', return_value=ok_response()) as post:
            planner.ask([{'role': 'user', 'content': 'what now?'}], EVENTS, None,
                        [{'id': '1', 'start': '2026-12-05'}, {'id': '2', 'start': '2026-12-01'}, {'id': '3', 'start': 'soon'}, 'junk'])
        system = post.call_args[1]['json']['system']
        self.assertIn('Lab 3 is due: start Sat 05 Dec 2026', system)
        self.assertNotIn('Essay', system)  # submitted work is not in the list, so its date is ignored


@patch('planner.now', return_value=NOW)
class PlannerEndpointTests(unittest.TestCase):
    def test_cloud(self, _now):
        import cloud
        origin = 'http://127.0.0.1:8765'
        with cloud.LOCK:
            cloud.SESSIONS.clear()

        def call(path, token='', body=None):
            data = json.dumps(body or {}).encode()
            env = {'REQUEST_METHOD': 'POST', 'PATH_INFO': path, 'HTTP_ORIGIN': origin, 'HTTP_X_STUDYSYNC': '1',
                   'HTTP_X_STUDYSYNC_VIEW': token, 'CONTENT_LENGTH': str(len(data)), 'wsgi.input': io.BytesIO(data)}
            status = []
            res = b''.join(cloud.application(env, lambda s, h: status.append(s)))
            return int(status[0][:3]), json.loads(res)

        msgs = {'messages': [{'role': 'user', 'content': 'plan'}]}
        with patch('cloud.origins', return_value={origin}), patch.dict(os.environ, ENV), \
                patch('requests.post', return_value=ok_response('Plan text')) as post:
            self.assertEqual(call('/api/planner', 'nope', msgs)[0], 409)
            token = call('/api/open')[1]['view_token']
            with cloud.LOCK:
                cloud.SESSIONS[token]['events'] = cloud.sanitize_events(EVENTS)
            code, out = call('/api/planner', token, msgs)
            self.assertEqual((code, out['reply']), (200, 'Plan text'))
            self.assertIn('Lab 3 is due', post.call_args[1]['json']['system'])
            self.assertEqual(call('/api/planner', token, msgs)[0], 200)  # a follow-up right away is fine
            with cloud.LOCK:
                cloud.SESSIONS[token]['ai_busy'] = True
            self.assertEqual(call('/api/planner', token, msgs)[0], 429)  # one question at a time
            with cloud.LOCK:
                cloud.SESSIONS[token].update(ai_busy=False, ai_times=[time.time()] * cloud.AI_PER_HOUR)
            self.assertEqual(call('/api/planner', token, msgs)[1]['error'][:24], 'AI Planner limit reached')
            with cloud.LOCK:
                cloud.SESSIONS[token]['ai_times'] = []
            self.assertEqual(call('/api/planner', token, {'messages': 'x'})[0], 400)
            post.return_value = ok_response(json.dumps([{'ref': 'w1', 'start': '2026-12-05', 'priority': 1, 'reason': 'Soonest'}]))
            code, out = call('/api/planner', token, {'mode': 'schedule'})
            self.assertEqual((code, out['schedule'][0]['start']), (200, '2026-12-05'))
            self.assertFalse(cloud.SESSIONS[token]['ai_busy'])

    def test_local(self, _now):
        from webapp import SyncEngine, make_handler
        with tempfile.TemporaryDirectory() as d:
            engine = SyncEngine(Path(d) / 'events.json', lambda _: [])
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
                with engine.lock:
                    engine.events = EVENTS
                with patch.dict(os.environ, ENV), patch('requests.post', return_value=ok_response('Local plan')) as ai:
                    out = json.load(post('planner', token, {'messages': [{'role': 'user', 'content': 'plan'}]}))
                    self.assertEqual(out['reply'], 'Local plan')
                    self.assertIn('Final project is due', ai.call_args[1]['json']['system'])
                    self.assertEqual(post('planner', token, {'messages': [{'role': 'user', 'content': 'again'}]}).status, 200)
                    engine.ai_busy = True
                    with self.assertRaises(HTTPError) as ctx:
                        post('planner', token, {'messages': [{'role': 'user', 'content': 'again'}]})
                    self.assertEqual(ctx.exception.code, 429)
                    engine.ai_busy = False
                with self.assertRaises(HTTPError) as ctx:
                    post('planner', 'wrong', {'messages': [{'role': 'user', 'content': 'x'}]})
                self.assertEqual(ctx.exception.code, 409)
                self.assertIn(b'AI Planner', urlopen(base + '/planner.js').read())
            finally:
                server.shutdown()
                server.server_close()
                thread.join()


if __name__ == '__main__':
    unittest.main()
