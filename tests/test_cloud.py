import io
import json
import time
import unittest
from unittest.mock import patch
from pathlib import Path
import cloud

ORIGIN = 'http://127.0.0.1:8765'
SAMPLE = json.loads((Path(__file__).parent.parent/'examples/sample_events.json').read_text())

class CloudTests(unittest.TestCase):
    def setUp(self):
        with cloud.LOCK: cloud.SESSIONS.clear()
        self.origins = patch('cloud.origins',return_value={ORIGIN});self.origins.start()
    def tearDown(self): self.origins.stop()
    def call(self,path,method='POST',token='',body=None,origin=ORIGIN):
        data=json.dumps(body or {}).encode() if method=='POST' else b''
        env={'REQUEST_METHOD':method,'PATH_INFO':path,'HTTP_ORIGIN':origin,'HTTP_X_STUDYSYNC':'1','HTTP_X_STUDYSYNC_VIEW':token,'CONTENT_LENGTH':str(len(data)),'wsgi.input':io.BytesIO(data)}
        status=[]
        res=b''.join(cloud.application(env,lambda s,h:status.append(s)))
        return int(status[0][:3]),json.loads(res)
    def session(self): return self.call('/api/open')[1]['view_token']
    def done(self,token):
        for _ in range(200):
            code,s=self.call('/api/state','GET',token)
            if not s['busy']:return s
            time.sleep(.01)
        self.fail('worker did not finish')
    def test_health_and_origins(self):
        self.assertEqual(self.call('/health','GET')[0],200)
        self.assertEqual(self.call('/api/open',origin='https://other.example')[0],403)
    def test_isolation_and_import(self):
        a,b=self.session(),self.session();self.assertNotEqual(a,b)
        self.assertEqual(self.call('/api/import',token=a,body={'format':'json','content':SAMPLE})[0],202)
        s=self.done(a);self.assertEqual(len(s['events']),3);self.assertFalse(s['can_sync']);self.assertTrue(s['signed_in'])
        self.assertEqual(self.call('/api/state','GET',b)[1]['events'],[])
        self.assertEqual(self.call('/api/state','GET','bad')[0],409)
        self.assertEqual(self.call('/api/disconnect',token=a)[0],200)
        self.assertEqual(self.call('/api/state','GET',a)[0],409)
        self.assertEqual(self.call('/api/state','GET',b)[0],200)
    def test_feed_and_failure_retains_data(self):
        a=self.session();url='https://putrablastdk.upm.edu.my/calendar/export_execute.php?authtoken=synthetic'
        with patch('cloud.fetch_feed',return_value=cloud.sanitize_events(SAMPLE)):
            self.assertEqual(self.call('/api/connect',token=a,body={'url':url})[0],202)
            s=self.done(a);self.assertTrue(s['auto_sync']);self.assertTrue(s['can_sync']);self.assertNotIn('url',s)
        with cloud.LOCK: cloud.SESSIONS[a]['last_attempt']=0
        with patch('cloud.fetch_feed',side_effect=ValueError('private failure')):
            self.assertEqual(self.call('/api/sync',token=a)[0],202)
            s=self.done(a);self.assertEqual(s['status'],'attention');self.assertEqual(len(s['events']),3);self.assertNotIn('private failure',s['message'])
    def test_invalid_url(self):
        a=self.session()
        for url in ('https://example.com/calendar/export_execute.php?authtoken=x','https://putrablastdk.upm.edu.my@evil.example/calendar/export_execute.php?authtoken=x','https://putrablastdk.upm.edu.my/calendar/export_execute.php'):
            self.assertEqual(self.call('/api/connect',token=a,body={'url':url})[0],400)
    def test_expired_session(self):
        a=self.session()
        with cloud.LOCK: cloud.SESSIONS[a]['expires']=0
        self.assertEqual(self.call('/api/state','GET',a)[0],409)

if __name__=='__main__': unittest.main()
