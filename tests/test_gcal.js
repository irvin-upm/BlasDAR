'use strict';
// Runs web/gcal.js against a fake page, a fake Google sign-in and a fake Calendar API.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const SOURCE = fs.readFileSync(path.join(__dirname, '..', 'web', 'gcal.js'), 'utf8');
assert.strictEqual(SOURCE, fs.readFileSync(path.join(__dirname, '..', 'cloud_web', 'gcal.js'), 'utf8'), 'web and cloud gcal.js differ');
const PB = 'https://putrablastdk.upm.edu.my/mod/assign/view.php?id=';
const tick = () => new Promise(r => setTimeout(r, 0));

function setup({ userinfo, existing = [], personal = [] }) {
  const elements = {}, store = {}, calls = [], calendar = new Map(existing.map(e => [e.id, e]));
  let nextId = 1, tokenCallback = null, revoked = 0;
  const element = id => elements[id] ||= { id, hidden: false, disabled: false, textContent: '', dataset: {}, listeners: {},
    addEventListener(t, f) { this.listeners[t] = f; }, click() { this.listeners.click(); } };
  const json = (status, body) => ({ ok: status < 300, status, json: async () => body });
  async function fetch(url, opts = {}) {
    const method = opts.method || 'GET';
    calls.push(method + ' ' + url.split('?')[0]);
    if (url === '/api/google') return json(200, { client_id: 'x.apps.googleusercontent.com', domains: ['upm.edu.my'] });
    assert.strictEqual(opts.headers.Authorization, 'Bearer tok');
    if (url.includes('/userinfo')) return json(200, userinfo);
    const [base, query] = url.split('?'), id = decodeURIComponent(base.split('/events/')[1] || '');
    if (method === 'GET') {
      const q = new URLSearchParams(query);
      if (q.get('privateExtendedProperty') === 'studysync=1') return json(200, { items: [...calendar.values()] });
      // Reading the student's own calendar: a time window over everything, StudySync's events included.
      assert.ok(q.get('timeMin') && q.get('timeMax') && q.get('singleEvents') === 'true');
      return json(200, { items: [...personal, ...calendar.values()] });
    }
    if (method === 'POST') { const ev = { id: 'g' + nextId++, ...JSON.parse(opts.body) }; calendar.set(ev.id, ev); return json(200, ev); }
    if (method === 'PATCH') { calendar.set(id, { ...calendar.get(id), ...JSON.parse(opts.body) }); return json(200, calendar.get(id)); }
    if (method === 'DELETE') { const had = calendar.delete(id); return { ok: had, status: had ? 204 : 410, json: async () => ({}) }; }
    throw new Error('unexpected ' + method);
  }
  const google = { accounts: { oauth2: {
    initTokenClient: cfg => { tokenCallback = cfg.callback; return { requestAccessToken: () => tokenCallback({ access_token: 'tok', expires_in: 3599 }) }; },
    hasGrantedAllScopes: () => true,
    revoke: () => { revoked++; },
  } } };
  const window = { google };
  const context = { window, google, fetch, URL, URLSearchParams, Intl, Date, Math, Number, String, Array, Map, Set, JSON, Promise, Error,
    setTimeout: (f, ms) => ms > 60000 ? 0 : setTimeout(f, 0), clearTimeout, console,
    localStorage: { getItem: k => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); }, removeItem: k => { delete store[k]; } },
    document: { getElementById: element, createElement: () => ({}), head: { append() {} } } };
  vm.createContext(context);
  vm.runInContext(SOURCE, context);
  const shown = [];
  context.window.StudySyncGoogle.onGoogleEvents(list => shown.push(list));
  return { elements, calendar, calls, store, window, revoked: () => revoked, shown: () => shown[shown.length - 1] };
}

const plain = v => JSON.parse(JSON.stringify(v));
async function settle() { for (let i = 0; i < 20; i++) await tick(); }

(async () => {
  const future = new Date(Date.now() + 3 * 86400e3).toISOString();
  const later = new Date(Date.now() + 5 * 86400e3).toISOString();
  const past = new Date(Date.now() - 86400e3).toISOString();
  const soon = new Date(Date.now() + 2 * 3600e3).toISOString();
  const personal = [
    { id: 'm1', summary: 'Group meeting', start: { dateTime: future }, end: { dateTime: later }, hangoutLink: 'https://meet.google.com/abc-defg-hij',
      htmlLink: 'https://www.google.com/calendar/event?eid=x', description: 'Agenda<br>1. <b>Plan</b> &amp; split' },
    { id: 'm2', summary: 'Holiday', start: { date: '2026-12-25' }, end: { date: '2026-12-26' }, hangoutLink: 'javascript:alert(1)' },
    { id: 'm3', summary: 'Cancelled', status: 'cancelled', start: { dateTime: future } },
  ];
  const events = [
    { title: 'Lab 2 is due', course: 'ABC1101 SAMPLE', activity_url: PB + '11', due_date: future, submission_status: 'not_submitted' },
    { title: 'Lab 2 opens', course: 'ABC1101 SAMPLE', activity_url: PB + '11', due_date: null, submission_status: 'not_submitted' },
    { title: 'Essay is due', course: 'DEF2202', activity_url: PB + '22', due_date: later, submission_status: 'submitted' },
    { title: 'Old work', course: 'DEF2202', activity_url: PB + '33', due_date: past, submission_status: 'not_submitted' },
    { title: 'Quiz 1', course: 'DEF2202', activity_url: 'https://putrablastdk.upm.edu.my/mod/quiz/view.php?id=44', due_date: future },
    { id: '9001', title: 'Attendance', course: 'GHI3303 SAMPLE', activity_url: 'https://putrablastdk.upm.edu.my/mod/attendance/view.php?id=77', event_date: soon, assessment_type: 'Attendance' },
    { id: '9002', title: 'Attendance', course: 'GHI3303 SAMPLE', activity_url: 'https://putrablastdk.upm.edu.my/mod/attendance/view.php?id=77', event_date: later, assessment_type: 'Attendance' },
    { id: '9003', title: 'Attendance', course: 'GHI3303 SAMPLE', activity_url: 'https://putrablastdk.upm.edu.my/mod/attendance/view.php?id=77', event_date: past, assessment_type: 'Attendance' },
    { id: '9004', title: 'Faculty talk', course: 'GHI3303', event_date: soon, assessment_type: 'Attendance' },
    { title: 'Date only', course: 'DEF2202', activity_url: PB + '55', due_date: '2099-01-01', submission_status: 'not_submitted' },
  ];

  // 1. A UPM student account: only the unsubmitted, upcoming, timed assignment is added, with 24h and 1h reminders.
  const essay = { id: 'old-essay', summary: 'Essay', start: { dateTime: later }, extendedProperties: { private: { studysync: '1', studysyncKey: 'assign-22' } } };
  const t = setup({ userinfo: { email: 'student@student.upm.edu.my', email_verified: true, hd: 'student.upm.edu.my' }, existing: [essay], personal });
  await settle();
  t.window.StudySyncGoogle.setEvents(events);
  t.elements['gcal-connect'].click();
  await settle();
  const added = [...t.calendar.values()];
  assert.deepStrictEqual(added.map(e => e.extendedProperties.private.studysyncKey).sort(), ['assign-11', 'attendance-9001', 'attendance-9002'],
    'only the unsubmitted assignment and upcoming attendance sessions: ' + JSON.stringify(added.map(e => e.summary)));
  const ev = added.find(e => e.extendedProperties.private.studysyncKey === 'assign-11');
  assert.strictEqual(ev.summary, 'ABC1101 · Lab 2 is due');
  assert.strictEqual(new Date(ev.start.dateTime).getTime(), new Date(future).getTime());
  assert.deepStrictEqual(ev.reminders, { useDefault: false, overrides: [{ method: 'popup', minutes: 1440 }, { method: 'popup', minutes: 60 }] });
  assert.strictEqual(ev.extendedProperties.private.studysyncKey, 'assign-11');
  assert.ok(!t.calendar.has('old-essay'), 'submitted assignment must be removed');
  const att = added.find(e => e.extendedProperties.private.studysyncKey === 'attendance-9001');
  assert.strictEqual(att.summary, 'Attendance open · GHI3303 · Attendance');
  assert.strictEqual(new Date(att.start.dateTime).getTime(), new Date(soon).getTime());
  assert.deepStrictEqual(att.reminders.overrides, [{ method: 'popup', minutes: 0 }], 'notify the moment attendance opens');
  assert.match(t.elements['gcal-message'].textContent, /1 unsubmitted assignment, 2 attendance sessions \(3 added, 1 removed \(submitted\)\)\. From Google: 2 events/);

  // Google -> StudySync: the student's own events, without StudySync's own, cancelled ones or unsafe links.
  const mine = t.shown();
  assert.deepStrictEqual(plain(mine.map(e => e.title)), ['Group meeting', 'Holiday']);
  assert.strictEqual(mine[0].source, 'google');
  assert.strictEqual(mine[0].meet_url, 'https://meet.google.com/abc-defg-hij');
  assert.strictEqual(mine[0].description, 'Agenda\n1. Plan & split');
  assert.strictEqual(mine[1].event_date, '2026-12-25');
  assert.strictEqual(mine[1].meet_url, null);
  assert.ok(t.store['studysync-google-events-v1'].includes('Group meeting'), 'Google events are kept until Disconnect');
  assert.ok(t.store['studysync-google-v1'].includes('student@student.upm.edu.my'));
  assert.ok(!JSON.stringify(t.store).includes('tok'), 'the access token must not be saved');

  // 2. Submitting the lab later removes it; a re-sync with no changes touches nothing.
  t.window.StudySyncGoogle.setEvents(events.map(e => e.activity_url === PB + '11' ? { ...e, submission_status: 'submitted' } : e));
  await settle();
  assert.ok(![...t.calendar.values()].some(e => e.extendedProperties.private.studysyncKey === 'assign-11'));
  for (const id of [...t.calendar.keys()]) t.calendar.delete(id);
  const before = t.calls.length;
  t.window.StudySyncGoogle.setEvents([]);
  await settle();
  assert.deepStrictEqual(t.calls.slice(before).map(c => c.split(' ')[0]), ['GET', 'GET'], 'an empty list must not delete anything');

  // 3. A due-date change updates the existing event instead of adding a second one.
  t.window.StudySyncGoogle.setEvents(events.slice(0, 1));
  await settle();
  t.window.StudySyncGoogle.setEvents([{ ...events[0], due_date: later }]);
  await settle();
  assert.strictEqual(t.calendar.size, 1);
  assert.strictEqual(new Date([...t.calendar.values()][0].start.dateTime).getTime(), new Date(later).getTime());

  // 4. Personal Gmail and look-alike domains are refused, the token is revoked and nothing is written.
  for (const userinfo of [{ email: 'me@gmail.com', email_verified: true },
                          { email: 'me@notupm.edu.my', email_verified: true, hd: 'notupm.edu.my' },
                          { email: 'me@upm.edu.my.evil.com', email_verified: true, hd: 'upm.edu.my.evil.com' }]) {
    const bad = setup({ userinfo });
    await settle();
    bad.window.StudySyncGoogle.setEvents(events);
    bad.elements['gcal-connect'].click();
    await settle();
    assert.strictEqual(bad.revoked(), 1);
    assert.strictEqual(bad.elements['gcal-card'].dataset.state, 'error');
    assert.ok(!bad.calls.some(c => c.includes('/calendar/')), 'no calendar call for a non-UPM account');
    assert.ok(!bad.store['studysync-google-v1']);
  }
  // 5. Disconnect forgets the Google events shown in StudySync.
  t.elements['gcal-disconnect'].click();
  assert.deepStrictEqual(plain(t.shown()), []);
  assert.ok(!t.store['studysync-google-events-v1']);
  console.log('PASS gcal');
})().catch(err => { console.error(err); process.exit(1); });
