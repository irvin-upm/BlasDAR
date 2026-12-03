'use strict';
// Google Calendar reminders for assignments that are not yet submitted.
// Only UPM Google accounts are accepted. Google gives this page a short-lived
// access token, kept in memory only and never sent to the StudySync server.
(() => {
  const CAL_SCOPE = 'https://www.googleapis.com/auth/calendar.events';
  const SCOPE = 'openid email ' + CAL_SCOPE;
  const CAL = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';
  const USERINFO = 'https://www.googleapis.com/oauth2/v3/userinfo';
  const PUTRABLAST = 'https://putrablastdk.upm.edu.my';
  const PREF = 'studysync-google-v1';
  const REMINDERS = [1440, 60]; // minutes before the due time: 24 hours and 1 hour
  const $g = id => document.getElementById(id);
  let config = null, client = null, token = null, expiry = 0, account = null;
  let latest = null, running = false, again = false, timer = null, expiryTimer = null, lastMode = 'off', lastMessage = '';

  function pref() { try { return JSON.parse(localStorage.getItem(PREF) || 'null') || {}; } catch { return {}; } }
  function savePref(v) { try { v ? localStorage.setItem(PREF, JSON.stringify(v)) : localStorage.removeItem(PREF); } catch {} }
  const connected = () => Boolean(token && Date.now() < expiry);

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
      return show('Google Calendar sync is not set up on this StudySync server yet (GOOGLE_CLIENT_ID is missing).', 'unconfigured');
    }
    show('Loading Google sign-in…', 'busy');
    try { await loadGis(); } catch { return show('Could not load Google sign-in. Check your connection and reload the page.', 'error'); }
    client = google.accounts.oauth2.initTokenClient({
      client_id: config.client_id, scope: SCOPE, callback: onToken,
      error_callback: e => show(e?.type === 'popup_closed' ? 'Google sign-in window was closed.' :
        e?.type === 'popup_failed_to_open' ? 'Allow pop-ups for StudySync, then connect again.' : 'Google sign-in did not finish.', 'off'),
    });
    const known = pref().email;
    show(known ? `Reconnect ${known} to keep your Google Calendar reminders up to date.`
      : 'Put your not-yet-submitted assignments in your UPM Google Calendar, with reminders 24 hours and 1 hour before they are due.', 'off');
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
      return show('StudySync needs permission to add events to your Google Calendar. Connect again and tick the calendar box.', 'error');
    }
    show('Checking that this is a UPM Google account…', 'busy');
    let info = null;
    try { const res = await fetch(USERINFO, { headers: { Authorization: 'Bearer ' + r.access_token } }); if (res.ok) info = await res.json(); } catch {}
    if (!upmAccount(info)) {
      revoke(r.access_token); token = null;
      return show(`Only UPM Google accounts (@${config.domains.join(', @')} and its subdomains) can be used. Choose your UPM account and try again.`, 'error');
    }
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
    show('Disconnected. Events already added stay in Google Calendar until you delete them there.', 'off');
  }

  // ---- Planning: which assignments belong in Google Calendar ----
  function assignmentKey(e) {
    try {
      const u = new URL(e.activity_url);
      const id = u.searchParams.get('id') || '';
      return u.origin === PUTRABLAST && u.pathname.startsWith('/mod/assign/') && /^\d{1,12}$/.test(id) ? 'assign-' + id : null;
    } catch { return null; }
  }
  function dueAt(e) {
    const v = e.due_date;
    if (typeof v !== 'string' || /^\d{4}-\d{2}-\d{2}$/.test(v)) return null; // needs a real due time for the reminders
    const d = new Date(v);
    return Number.isNaN(+d) ? null : d;
  }
  function plan(list) {
    const want = new Map(), submitted = new Set();
    for (const e of list) {
      const k = assignmentKey(e);
      if (!k) continue;
      if (e.submission_status === 'submitted') { submitted.add(k); continue; }
      if (e.submission_status !== 'not_submitted') continue;
      const due = dueAt(e);
      if (due && (!want.has(k) || due > want.get(k).due)) want.set(k, { e, due });
    }
    for (const k of submitted) want.delete(k);
    return { want, submitted };
  }
  function eventBody(k, { e, due }) {
    const iso = due.toISOString(), title = String(e.title || 'Assignment').slice(0, 200);
    const code = String(e.course || '').match(/\b[A-Z]{3}\s?\d{4}[A-Z]?\b/)?.[0];
    const url = assignmentKey(e) ? e.activity_url : null;
    const body = {
      summary: (code ? code + ' · ' : '') + title,
      description: [e.course, 'Status: Not yet submitted', url].filter(Boolean).join('\n') +
        '\n\nAdded by StudySync. It is removed from this calendar once StudySync sees the assignment submitted.',
      start: { dateTime: iso, timeZone: 'Asia/Kuala_Lumpur' },
      end: { dateTime: iso, timeZone: 'Asia/Kuala_Lumpur' },
      transparency: 'transparent',
      reminders: { useDefault: false, overrides: REMINDERS.map(minutes => ({ method: 'popup', minutes })) },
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
    const r = { added: 0, updated: 0, removed: 0, upcoming: 0 };
    for (const [k, ev] of have) {
      if (submitted.has(k)) { await api('DELETE', eventUrl(ev.id)); r.removed++; }
    }
    for (const [k, item] of want) {
      const body = eventBody(k, item), ev = have.get(k);
      if (+item.due > now) r.upcoming++;
      if (ev) { if (changed(ev, body)) { await api('PATCH', eventUrl(ev.id), body); r.updated++; } }
      else if (+item.due > now) { await api('POST', CAL, body); r.added++; }
    }
    return r;
  }

  function queueSync(delay = 1500) { clearTimeout(timer); timer = setTimeout(runSync, delay); }

  async function runSync() {
    if (running) { again = true; return; }
    if (!connected()) {
      token = null;
      if (pref().email) show(`Google connection expired. Reconnect ${pref().email} to sync again.`, 'off');
      return;
    }
    if (!latest) return show(`Connected as ${account}. Waiting for your PutraBLAST calendar…`, 'on');
    running = true;
    show('Updating your Google Calendar…', 'busy');
    let message, mode = 'on';
    try {
      const r = await syncEvents(latest);
      const changes = [r.added && `${r.added} added`, r.updated && `${r.updated} updated`, r.removed && `${r.removed} removed (submitted)`].filter(Boolean);
      const when = new Intl.DateTimeFormat('en-MY', { timeZone: 'Asia/Kuala_Lumpur', hour: 'numeric', minute: '2-digit' }).format(new Date());
      message = `Connected as ${account}. ${r.upcoming} unsubmitted assignment${r.upcoming === 1 ? '' : 's'} with reminders` +
        (changes.length ? ` · ${changes.join(', ')}` : ' · no changes') + ` · synced ${when}.`;
    } catch (err) {
      if (err.status === 401) { token = null; message = `Google connection expired. Reconnect ${account || ''} to sync again.`; mode = 'off'; }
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

  window.StudySyncGoogle = { setEvents };
  $g('gcal-connect').addEventListener('click', connect);
  $g('gcal-sync').addEventListener('click', () => queueSync(0));
  $g('gcal-disconnect').addEventListener('click', disconnect);
  init();
})();
