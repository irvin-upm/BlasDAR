'use strict';
// Two-way Google Calendar link (UPM Google accounts only):
//  * BlasDAR -> Google: not-yet-submitted assignments (reminders 24 h and 1 h before
//    the due time) and upcoming attendance sessions (reminder when attendance opens).
//  * Google -> BlasDAR: the student's own Google Calendar events (Meet calls and so on),
//    shown in purple on the BlasDAR calendar.
// Google gives this page a short-lived Google gives this page a short-lived
// access token, kept in memory only and never sent to the BlasDAR server.
(() => {
  const CAL_SCOPE = 'https://www.googleapis.com/auth/calendar.events';
  const SCOPE = 'openid email ' + CAL_SCOPE;
  const CAL = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';
  const USERINFO = 'https://www.googleapis.com/oauth2/v3/userinfo';
  const PUTRABLAST = 'https://putrablastdk.upm.edu.my';
  const PREF = 'studysync-google-v1';
  const GOOGLE_CACHE = 'studysync-google-events-v1';
  const DUE_REMINDERS = [1440, 60]; // minutes before the due time: 24 hours and 1 hour
  const OPEN_REMINDERS = [0];       // attendance: notify the moment the session opens
  const MAX_GOOGLE_EVENTS = 500;
  const $g = id => document.getElementById(id);
  let config = null, client = null, token = null, expiry = 0, account = null;
  let googleList = [], listeners = [];
  let latest = null, running = false, again = false, timer = null, expiryTimer = null, lastMode = 'off', lastMessage = '';

  let demoMode = false; // judges' demo: never read or write this browser's storage
  function pref() { if (demoMode) return {}; try { return JSON.parse(localStorage.getItem(PREF) || 'null') || {}; } catch { return {}; } }
  function savePref(v) { if (demoMode) return; try { v ? localStorage.setItem(PREF, JSON.stringify(v)) : localStorage.removeItem(PREF); } catch {} }
  const connected = () => Boolean(token && Date.now() < expiry);

  // Google events stay in this browser between visits (like the class timetable) until Disconnect.
  function publish(list) { googleList = list; for (const fn of listeners) { try { fn(list); } catch {} } }
  function loadGoogleCache() {
    try {
      const c = JSON.parse(localStorage.getItem(GOOGLE_CACHE) || 'null');
      return c && c.email === pref().email && Array.isArray(c.events) ? c.events : [];
    } catch { return []; }
  }
  function saveGoogleCache(list) {
    if (demoMode) return;
    try { list ? localStorage.setItem(GOOGLE_CACHE, JSON.stringify({ email: account, events: list })) : localStorage.removeItem(GOOGLE_CACHE); } catch {}
  }

  function show(message, mode) {
    lastMessage = message ?? lastMessage; lastMode = mode || lastMode;
    $g('gcal-message').textContent = lastMessage;
    $g('gcal-card').dataset.state = lastMode;
    const known = pref().email;
    $g('gcal-connect').hidden = connected() || lastMode === 'unconfigured';
    $g('gcal-connect').textContent = known ? 'Reconnect Google Calendar' : 'Connect UPM Google Calendar';
    $g('gcal-connect').disabled = !client || lastMode === 'busy';
    $g('gcal-sync').hidden = !connected();
    $g('gcal-sync').disabled = running || lastMode === 'busy';
    $g('gcal-disconnect').hidden = !connected() && !known;
  }

  function domainOk(d) { return Boolean(d) && config.domains.some(x => d === x || d.endsWith('.' + x)); }
  function upmAccount(info) {
    if (!info || info.email_verified !== true) return false;
    const email = String(info.email || '').toLowerCase();
    return domainOk(String(info.hd || '').toLowerCase()) && domainOk(email.split('@')[1] || '');
  }
  function revoke(value) { try { google.accounts.oauth2.revoke(value, () => {}); } catch {} }

  function loadGis() {
    return new Promise((resolve, reject) => {
      if (window.google?.accounts?.oauth2) return resolve();
      const s = document.createElement('script');
      s.src = 'https://accounts.google.com/gsi/client'; s.async = true;
      s.onload = resolve; s.onerror = () => reject(new Error('Google sign-in did not load'));
      document.head.append(s);
    });
  }

  async function init() {
    try { const r = await fetch('/api/google', { cache: 'no-store' }); config = r.ok ? await r.json() : null; } catch { config = null; }
    if (!config?.client_id || !Array.isArray(config.domains)) {
      return show('Google Calendar sync is not set up on this BlasDAR server yet (GOOGLE_CLIENT_ID is missing).', 'unconfigured');
    }
    show('Loading Google sign-in…', 'busy');
    try { await loadGis(); } catch { return show('Could not load Google sign-in. Check your connection and reload the page.', 'error'); }
    client = google.accounts.oauth2.initTokenClient({
      client_id: config.client_id, scope: SCOPE, callback: onToken,
      error_callback: e => show(e?.type === 'popup_closed' ? 'Google sign-in window was closed.' :
        e?.type === 'popup_failed_to_open' ? 'Allow pop-ups for BlasDAR, then connect again.' : 'Google sign-in did not finish.', 'off'),
    });
    const known = pref().email;
    show(known ? `Reconnect ${known} to keep your Google Calendar reminders up to date.`
      : 'Link your UPM Google Calendar: unsubmitted assignments (reminders 24 h and 1 h before) and attendance (reminder when it opens) go to Google; your Google events show here in purple.', 'off');
  }

  function connect() {
    if (!client) return;
    const known = pref().email;
    client.requestAccessToken(known ? { prompt: '', login_hint: known } : { prompt: 'select_account' });
  }

  async function onToken(r) {
    if (r?.error || !r?.access_token) return show('Google sign-in did not finish.', 'off');
    if (!google.accounts.oauth2.hasGrantedAllScopes(r, CAL_SCOPE)) {
      revoke(r.access_token);
      return show('BlasDAR needs permission to add events to your Google Calendar. Connect again and tick the calendar box.', 'error');
    }
    show('Checking that this is a UPM Google account…', 'busy');
    let info = null;
    try { const res = await fetch(USERINFO, { headers: { Authorization: 'Bearer ' + r.access_token } }); if (res.ok) info = await res.json(); } catch {}
    if (!upmAccount(info)) {
      revoke(r.access_token); token = null;
      return show(`Only UPM Google accounts (@${config.domains.join(', @')} and its subdomains) can be used. Choose your UPM account and try again.`, 'error');
    }
    if (pref().email && pref().email !== info.email) { saveGoogleCache(null); publish([]); }
    token = r.access_token; account = info.email;
    expiry = Date.now() + Math.max(60, (Number(r.expires_in) || 3600) - 120) * 1000;
    clearTimeout(expiryTimer);
    expiryTimer = setTimeout(() => { token = null; show(`Google connection for ${account} expired (it lasts about an hour). Reconnect to sync again.`, 'off'); }, expiry - Date.now());
    savePref({ email: account });
    queueSync(0);
  }

  function disconnect() {
    if (token) revoke(token);
    token = null; account = null; clearTimeout(expiryTimer); clearTimeout(timer); savePref(null);
    saveGoogleCache(null); publish([]);
    show('Disconnected. Your Google events are no longer shown here. Events BlasDAR added stay in Google Calendar until you delete them there.', 'off');
  }

  // ---- Planning: what BlasDAR puts in Google Calendar ----
  function activity(e, mod) {
    try {
      const u = new URL(e.activity_url);
      const id = u.searchParams.get('id') || '';
      return u.origin === PUTRABLAST && u.pathname.startsWith(`/mod/${mod}/`) && /^\d{1,12}$/.test(id) ? id : null;
    } catch { return null; }
  }
  function timed(v) {
    if (typeof v !== 'string' || /^\d{4}-\d{2}-\d{2}$/.test(v)) return null; // reminders need a real time
    const d = new Date(v);
    return Number.isNaN(+d) ? null : d;
  }
  // Attendance sessions: the Moodle attendance activity, or an event titled attendance/kehadiran.
  // ("Attendance" is also the catch-all type, so the type alone is not enough.)
  function attendanceKey(e) {
    const cm = activity(e, 'attendance');
    if (!cm && !/\b(attendance|kehadiran)\b/i.test(String(e.title || ''))) return null;
    const at = timed(e.event_date);
    if (!at) return null;
    // One activity has many sessions: the Moodle calendar event id tells them apart.
    return /^\d{1,15}$/.test(String(e.id || '')) ? 'attendance-' + e.id : `attendance-${cm || 'x'}-${+at / 60000}`;
  }
  function plan(list) {
    const want = new Map(), submitted = new Set();
    for (const e of list) {
      const assign = activity(e, 'assign');
      if (assign) {
        const k = 'assign-' + assign;
        if (e.submission_status === 'submitted') { submitted.add(k); continue; }
        if (e.submission_status !== 'not_submitted') continue;
        const at = timed(e.due_date);
        if (at && (!want.has(k) || at > want.get(k).at)) want.set(k, { kind: 'assignment', e, at });
        continue;
      }
      const k = attendanceKey(e);
      if (k) want.set(k, { kind: 'attendance', e, at: timed(e.event_date) });
    }
    for (const k of submitted) want.delete(k);
    return { want, submitted };
  }
  function eventBody(k, { kind, e, at }) {
    const iso = at.toISOString(), title = String(e.title || (kind === 'attendance' ? 'Attendance' : 'Assignment')).slice(0, 200);
    const code = String(e.course || '').match(/\b[A-Z]{3}\s?\d{4}[A-Z]?\b/)?.[0];
    const url = activity(e, kind === 'attendance' ? 'attendance' : 'assign') ? e.activity_url : null;
    const attendance = kind === 'attendance';
    const body = {
      summary: (attendance ? 'Attendance open · ' : '') + (code ? code + ' · ' : '') + title,
      description: [e.course, attendance ? 'Attendance opens now: take it on PutraBLAST.' : 'Status: Not yet submitted', url].filter(Boolean).join('\n') +
        (attendance ? '\n\nAdded by BlasDAR.' : '\n\nAdded by BlasDAR. It is removed from this calendar once BlasDAR sees the assignment submitted.'),
      start: { dateTime: iso, timeZone: 'Asia/Kuala_Lumpur' },
      end: { dateTime: iso, timeZone: 'Asia/Kuala_Lumpur' },
      transparency: 'transparent',
      reminders: { useDefault: false, overrides: (attendance ? OPEN_REMINDERS : DUE_REMINDERS).map(minutes => ({ method: 'popup', minutes })) },
      extendedProperties: { private: { studysync: '1', studysyncKey: k } },
    };
    if (url) body.source = { title: 'PutraBLAST', url };
    return body;
  }
  function changed(ev, body) {
    return ev.summary !== body.summary || ev.description !== body.description ||
      new Date(ev.start?.dateTime || 0).getTime() !== new Date(body.start.dateTime).getTime();
  }

  // ---- Google Calendar API ----
  async function api(method, url, body) {
    const res = await fetch(url, { method, headers: { Authorization: 'Bearer ' + token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined });
    if (res.status === 401) { const err = new Error('expired'); err.status = 401; throw err; }
    if (method === 'DELETE' && (res.status === 404 || res.status === 410)) return null; // already gone
    if (!res.ok) {
      let m = 'HTTP ' + res.status;
      try { m = (await res.json()).error?.message || m; } catch {}
      const err = new Error(m); err.status = res.status; throw err;
    }
    return res.status === 204 ? null : res.json();
  }
  const eventUrl = id => CAL + '/' + encodeURIComponent(id);

  async function existing() {
    const found = new Map();
    let page = '';
    do {
      const q = new URLSearchParams({ privateExtendedProperty: 'studysync=1', maxResults: '250', showDeleted: 'false',
        fields: 'items(id,summary,description,start,extendedProperties),nextPageToken' });
      if (page) q.set('pageToken', page);
      const r = await api('GET', CAL + '?' + q);
      for (const ev of r.items || []) {
        const k = ev.extendedProperties?.private?.studysyncKey;
        if (!k) continue;
        if (found.has(k)) await api('DELETE', eventUrl(ev.id)); // duplicate, e.g. from two open tabs
        else found.set(k, ev);
      }
      page = r.nextPageToken || '';
    } while (page);
    return found;
  }

  async function syncEvents(list) {
    const { want, submitted } = plan(list), have = await existing(), now = Date.now();
    const r = { added: 0, updated: 0, removed: 0, assignments: 0, attendance: 0 };
    for (const [k, ev] of have) {
      if (submitted.has(k)) { await api('DELETE', eventUrl(ev.id)); r.removed++; }
    }
    for (const [k, item] of want) {
      const body = eventBody(k, item), ev = have.get(k);
      if (+item.at > now) r[item.kind === 'attendance' ? 'attendance' : 'assignments']++;
      if (ev) { if (changed(ev, body)) { await api('PATCH', eventUrl(ev.id), body); r.updated++; } }
      else if (+item.at > now) { await api('POST', CAL, body); r.added++; }
    }
    return r;
  }

  // ---- Google -> BlasDAR: the student's own calendar events ----
  function plainText(v) {
    return String(v || '').replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li)>/gi, '\n').replace(/<[^>]*>/g, '')
      .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
      .replace(/\n{3,}/g, '\n\n').trim().slice(0, 2000);
  }
  function httpsLink(v, hosts) {
    try { const u = new URL(v); return u.protocol === 'https:' && hosts.includes(u.hostname) ? u.href : null; } catch { return null; }
  }
  function fromGoogle(ev) {
    const meet = ev.hangoutLink || ev.conferenceData?.entryPoints?.find(p => p.entryPointType === 'video')?.uri;
    return {
      id: 'google-' + ev.id, source: 'google', title: String(ev.summary || '(No title)').slice(0, 300),
      course: 'Google Calendar', assessment_type: 'Google Calendar', phase: 'google', date_source: 'Your Google Calendar',
      event_date: ev.start?.dateTime || ev.start?.date || null, end_date: ev.end?.dateTime || ev.end?.date || null, due_date: null,
      description: plainText(ev.description) || null, location: ev.location ? String(ev.location).slice(0, 300) : null,
      meet_url: httpsLink(meet, ['meet.google.com']), google_url: httpsLink(ev.htmlLink, ['www.google.com', 'calendar.google.com']),
    };
  }
  async function readGoogle() {
    const now = new Date(), from = new Date(now.getFullYear(), now.getMonth() - 1, 1), to = new Date(now.getFullYear(), now.getMonth() + 7, 1);
    const out = [];
    let page = '';
    do {
      const q = new URLSearchParams({ singleEvents: 'true', orderBy: 'startTime', showDeleted: 'false', maxResults: '250',
        timeMin: from.toISOString(), timeMax: to.toISOString(),
        fields: 'items(id,status,summary,description,location,start,end,hangoutLink,htmlLink,conferenceData(entryPoints(uri,entryPointType)),extendedProperties),nextPageToken' });
      if (page) q.set('pageToken', page);
      const r = await api('GET', CAL + '?' + q);
      for (const ev of r.items || []) {
        // Skip what BlasDAR itself added: those already appear as PutraBLAST items.
        if (ev.status === 'cancelled' || ev.extendedProperties?.private?.studysync) continue;
        if (out.length < MAX_GOOGLE_EVENTS) out.push(fromGoogle(ev));
      }
      page = out.length < MAX_GOOGLE_EVENTS ? r.nextPageToken || '' : '';
    } while (page);
    return out;
  }

  function queueSync(delay = 1500) { clearTimeout(timer); timer = setTimeout(runSync, delay); }

  async function runSync() {
    if (running) { again = true; return; }
    if (!connected()) {
      token = null;
      if (pref().email) show(`Google connection expired. Reconnect ${pref().email} to sync again.`, 'off');
      return;
    }
    running = true;
    show('Updating your Google Calendar…', 'busy');
    let message, mode = 'on';
    try {
      const shown = await readGoogle();
      saveGoogleCache(shown); publish(shown);
      if (!latest) throw Object.assign(new Error(''), { waiting: shown.length });
      const r = await syncEvents(latest);
      const changes = [r.added && `${r.added} added`, r.updated && `${r.updated} updated`, r.removed && `${r.removed} removed (submitted)`].filter(Boolean);
      const when = new Intl.DateTimeFormat('en-MY', { timeZone: 'Asia/Kuala_Lumpur', hour: 'numeric', minute: '2-digit' }).format(new Date());
      const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
      message = `Connected as ${account}. To Google: ${plural(r.assignments, 'unsubmitted assignment')}, ${plural(r.attendance, 'attendance session')}` +
        (changes.length ? ` (${changes.join(', ')})` : ' (no changes)') + `. From Google: ${plural(shown.length, 'event')} shown in purple. Synced ${when}.`;
    } catch (err) {
      if (err.waiting !== undefined) message = `Connected as ${account}. ${err.waiting} Google events shown in purple. Waiting for your PutraBLAST calendar…`;
      else if (err.status === 401) { token = null; message = `Google connection expired. Reconnect ${account || ''} to sync again.`; mode = 'off'; }
      else { message = `Google Calendar sync failed: ${err.message || 'unknown error'}. Try "Sync to Google now".`; mode = 'error'; }
    } finally {
      running = false;
    }
    show(message, mode);
    if (again) { again = false; queueSync(0); }
  }

  // Called by app.js every time the imported PutraBLAST events change.
  function setEvents(list) {
    latest = Array.isArray(list) ? list : [];
    if (connected()) queueSync();
  }

  // app.js subscribes to show Google events on the BlasDAR calendar.
  function onGoogleEvents(fn) { listeners.push(fn); fn(googleList); }

  // Judges' demo: show sample Google events (not saved, not sent anywhere).
  function demo() { demoMode = true; publish([]); if (lastMode !== 'unconfigured') show('Demo calendar: the sample Google event is shown in purple. Connecting Google here is not saved in this browser.', lastMode === 'busy' ? 'busy' : 'off'); }
  function showDemo(list) { publish(Array.isArray(list) ? list.filter(e => e && e.source === 'google') : []); }

  window.StudySyncGoogle = { setEvents, onGoogleEvents, showDemo, demo };
  googleList = pref().email ? loadGoogleCache() : [];
  $g('gcal-connect').addEventListener('click', connect);
  $g('gcal-sync').addEventListener('click', () => queueSync(0));
  $g('gcal-disconnect').addEventListener('click', disconnect);
  init();
})();
