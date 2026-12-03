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

function setup({ userinfo, existing = [] }) {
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
      assert.ok(new URLSearchParams(query).get('privateExtendedProperty') === 'studysync=1');
      return json(200, { items: [...calendar.values()] });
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
  return { elements, calendar, calls, store, window, revoked: () => revoked };
}

async function settle() { for (let i = 0; i < 20; i++) await tick(); }

(async () => {
  const future = new Date(Date.now() + 3 * 86400e3).toISOString();
  const later = new Date(Date.now() + 5 * 86400e3).toISOString();
  const past = new Date(Date.now() - 86400e3).toISOString();
  const events = [
    { title: 'Lab 2 is due', course: 'ABC1101 SAMPLE', activity_url: PB + '11', due_date: future, submission_status: 'not_submitted' },
    { title: 'Lab 2 opens', course: 'ABC1101 SAMPLE', activity_url: PB + '11', due_date: null, submission_status: 'not_submitted' },
    { title: 'Essay is due', course: 'DEF2202', activity_url: PB + '22', due_date: later, submission_status: 'submitted' },
    { title: 'Old work', course: 'DEF2202', activity_url: PB + '33', due_date: past, submission_status: 'not_submitted' },
    { title: 'Quiz 1', course: 'DEF2202', activity_url: 'https://putrablastdk.upm.edu.my/mod/quiz/view.php?id=44', due_date: future },
    { title: 'Date only', course: 'DEF2202', activity_url: PB + '55', due_date: '2099-01-01', submission_status: 'not_submitted' },
  ];

  // 1. A UPM student account: only the unsubmitted, upcoming, timed assignment is added, with 24h and 1h reminders.
  const essay = { id: 'old-essay', summary: 'Essay', start: { dateTime: later }, extendedProperties: { private: { studysync: '1', studysyncKey: 'assign-22' } } };
  const t = setup({ userinfo: { email: 'student@student.upm.edu.my', email_verified: true, hd: 'student.upm.edu.my' }, existing: [essay] });
  await settle();
  t.window.StudySyncGoogle.setEvents(events);
  t.elements['gcal-connect'].click();
  await settle();
  const added = [...t.calendar.values()];
  assert.strictEqual(added.length, 1, 'only one event should remain: ' + JSON.stringify(added.map(e => e.summary)));
  const ev = added[0];
  assert.strictEqual(ev.summary, 'ABC1101 · Lab 2 is due');
  assert.strictEqual(new Date(ev.start.dateTime).getTime(), new Date(future).getTime());
  assert.deepStrictEqual(ev.reminders, { useDefault: false, overrides: [{ method: 'popup', minutes: 1440 }, { method: 'popup', minutes: 60 }] });
  assert.strictEqual(ev.extendedProperties.private.studysyncKey, 'assign-11');
  assert.ok(!t.calendar.has('old-essay'), 'submitted assignment must be removed');
  assert.match(t.elements['gcal-message'].textContent, /1 unsubmitted assignment with reminders · 1 added, 1 removed/);
  assert.ok(t.store['studysync-google-v1'].includes('student@student.upm.edu.my'));
  assert.ok(!JSON.stringify(t.store).includes('tok'), 'the access token must not be saved');

  // 2. Submitting the lab later removes it; a re-sync with no changes touches nothing.
  t.window.StudySyncGoogle.setEvents(events.map(e => e.activity_url === PB + '11' ? { ...e, submission_status: 'submitted' } : e));
  await settle();
  assert.strictEqual(t.calendar.size, 0);
  const before = t.calls.length;
  t.window.StudySyncGoogle.setEvents([]);
  await settle();
  assert.deepStrictEqual(t.calls.slice(before).map(c => c.split(' ')[0]), ['GET'], 'an empty list must not delete anything');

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
  console.log('PASS gcal');
})().catch(err => { console.error(err); process.exit(1); });
