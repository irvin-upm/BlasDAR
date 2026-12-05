'use strict';
// Assignment To-Do List below the calendar.
// Status comes from PutraBLAST; "Start" dates come from the AI Planner and are kept in this
// browser until the outstanding assignments change, so the AI is not asked again on every visit.
(() => {
  const PLAN_KEY = 'studysync-todo-plan-v1';
  const PUTRABLAST = 'https://putrablastdk.upm.edu.my';
  const WORK = ['Assignment', 'Project', 'Lab', 'Presentation'];
  const SHOW_PAST_DAYS = 14;
  const zone = 'Asia/Kuala_Lumpur';
  const $t = id => document.getElementById(id);
  const dayFmt = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' });
  const dateFmt = new Intl.DateTimeFormat('en-MY', { timeZone: zone, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  const timeFmt = new Intl.DateTimeFormat('en-MY', { timeZone: zone, hour: 'numeric', minute: '2-digit' });
  const startFmt = new Intl.DateTimeFormat('en-MY', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });
  let items = [], filter = 'all', plan = loadPlan(), asking = false, triedFor = null, aiNote = '', timer = null;

  function node(tag, cls, text) { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; }
  function loadPlan() { try { const p = JSON.parse(localStorage.getItem(PLAN_KEY) || 'null'); return p && typeof p.items === 'object' ? p : null; } catch { return null; } }
  function savePlan(p) { plan = p; try { localStorage.setItem(PLAN_KEY, JSON.stringify(p)); } catch {} }
  const todayKey = () => dayFmt.format(new Date());

  // ---- which calendar events are assignments ----
  function assignUrl(e) {
    try { const u = new URL(e.activity_url); return u.origin === PUTRABLAST && u.pathname.startsWith('/mod/') ? u : null; } catch { return null; }
  }
  function dueOf(e) {
    const v = e.due_date;
    if (typeof v !== 'string') return null;
    const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(v) ? v + 'T23:59:00+08:00' : v);
    return Number.isNaN(+d) ? null : { at: d, timed: !/^\d{4}-\d{2}-\d{2}$/.test(v) };
  }
  function pick(events) {
    const byKey = new Map(), oldest = Date.now() - SHOW_PAST_DAYS * 86400e3;
    for (const e of events || []) {
      if (!e || e.source === 'google') continue;
      const url = assignUrl(e);
      const isAssign = url?.pathname.startsWith('/mod/assign/');
      if (!isAssign && !WORK.includes(e.assessment_type)) continue;
      const due = dueOf(e);
      if (!due || +due.at < oldest) continue;
      const key = isAssign ? 'assign-' + url.searchParams.get('id') : 'event-' + e.id;
      const prev = byKey.get(key);
      if (!prev || +due.at > +prev.due.at) byKey.set(key, { e, due, url });
    }
    return [...byKey.values()].map(x => {
      const status = x.e.submission_status === 'submitted' ? 'submitted' : x.e.submission_status === 'not_submitted' ? 'pending' : 'unknown';
      return { ...x, id: String(x.e.id ?? ''), status, overdue: status !== 'submitted' && +x.due.at < Date.now() };
    });
  }
  const outstanding = () => items.filter(i => i.status !== 'submitted');
  const fingerprint = () => outstanding().map(i => i.id + '@' + i.e.due_date).sort().join('|');

  // ---- AI start dates ----
  function planFor(i) { return plan?.items?.[i.id] || null; }
  function planCurrent() { return Boolean(plan && plan.fingerprint === fingerprint()); }

  async function askAi(manual) {
    if (asking || !outstanding().length) return;
    const fp = fingerprint();
    if (!manual && (planCurrent() || triedFor === fp)) return;
    if (typeof viewToken !== 'string' || !viewToken) return;
    triedFor = fp; asking = true; aiNote = 'AI Planner is choosing start dates…'; render();
    try {
      const r = await fetch('/api/planner', { method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-StudySync': '1', 'X-StudySync-View': viewToken },
        body: JSON.stringify({ mode: 'schedule' }) });
      let data = {};
      try { data = await r.json(); } catch {}
      if (!r.ok || !Array.isArray(data.schedule)) throw new Error(data.error || 'The AI Planner could not plan start dates. Try again.');
      const map = {};
      for (const s of data.schedule) if (s && typeof s.id === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s.start)) map[s.id] = { start: s.start, priority: Number(s.priority) || 999, reason: String(s.reason || '').slice(0, 160) };
      savePlan({ fingerprint: fp, at: new Date().toISOString(), items: map });
      aiNote = '';
    } catch (err) {
      aiNote = err.message;
    } finally {
      asking = false; render();
    }
  }

  // ---- rendering ----
  function chip(cls, text) { return node('span', 'todo-chip ' + cls, text); }
  function card(i) {
    const li = node('li', 'todo-item ' + i.status + (i.overdue ? ' overdue' : ''));
    const box = node('span', 'todo-check'); box.setAttribute('aria-hidden', 'true'); if (i.status === 'submitted') box.textContent = '✓';
    const main = node('div', 'todo-main');
    const title = node(i.status === 'submitted' ? 's' : 'span', 'todo-title');
    if (i.url) { const a = node('a', '', i.e.title || 'Untitled'); a.href = i.url.href; a.target = '_blank'; a.rel = 'noopener noreferrer'; title.append(a); }
    else title.textContent = i.e.title || 'Untitled';
    const meta = node('div', 'todo-meta');
    const code = String(i.e.course || '').match(/\b[A-Z]{3}\s?\d{4}[A-Z]?\b/)?.[0];
    meta.append(chip('code', code || (i.e.course || 'Course').slice(0, 24)), chip('type', i.e.assessment_type || 'Assignment'),
      node('span', 'todo-date', '📅 ' + dateFmt.format(i.due.at) + (i.due.timed ? ' · Due ' + timeFmt.format(i.due.at) : '')));
    main.append(title, meta);
    if (i.status !== 'submitted') {
      const p = planFor(i), row = node('div', 'todo-start');
      if (p) {
        const today = todayKey(), soon = p.start <= today;
        row.classList.toggle('now', soon);
        row.append(node('span', 'todo-rank', '#' + (p.priority < 999 ? p.priority : '–')),
          node('strong', '', soon ? (i.overdue ? 'Start now' : 'Start today') : 'Start ' + startFmt.format(new Date(p.start + 'T00:00:00Z'))));
        if (p.reason) row.append(node('span', 'todo-reason', p.reason));
        if (!planCurrent()) row.append(node('span', 'todo-reason', '(earlier plan)'));
      } else {
        row.classList.add('none');
        row.append(node('span', '', asking ? 'AI Planner is choosing a start date…' : 'No start date yet'));
      }
      main.append(row);
    }
    const label = i.status === 'submitted' ? 'Submitted' : i.overdue ? 'Overdue' : i.status === 'pending' ? 'Not yet submitted' : 'Status unknown';
    li.append(box, main, node('span', 'todo-status ' + (i.overdue ? 'overdue' : i.status), label));
    return li;
  }

  function sorted(list) {
    const rank = i => i.status === 'submitted' ? 2 : 0;
    return [...list].sort((a, b) => rank(a) - rank(b) ||
      (rank(a) === 0 ? (planFor(a)?.priority ?? 999) - (planFor(b)?.priority ?? 999) : 0) || (+a.due.at - +b.due.at));
  }

  function render() {
    const body = $t('todo-body');
    if (!body) return;
    const open = outstanding(), done = items.length - open.length;
    $t('todo-count').textContent = items.length ? (open.length ? `${open.length} TO DO` : 'ALL DONE') : 'NO ASSIGNMENTS';
    body.replaceChildren();
    if (!items.length) {
      body.append(empty('No assignments', 'There are no assignments due right now. New coursework appears here after StudySync syncs PutraBLAST.'));
      return;
    }
    // Filters
    const bar = node('div', 'todo-bar'), filters = node('div', 'todo-filters');
    filters.setAttribute('role', 'group'); filters.setAttribute('aria-label', 'Filter assignments');
    for (const [key, text, n] of [['all', 'All', items.length], ['open', 'Not yet submitted', open.length], ['done', 'Submitted', done]]) {
      const b = node('button', 'todo-filter' + (filter === key ? ' active' : ''), `${text} (${n})`);
      b.type = 'button'; b.setAttribute('aria-pressed', String(filter === key));
      b.addEventListener('click', () => { filter = key; render(); });
      filters.append(b);
    }
    bar.append(filters);
    if (open.length) {
      const ai = node('div', 'todo-ai');
      if (aiNote) ai.append(node('span', 'todo-ai-note' + (asking ? '' : ' error'), aiNote));
      else if (plan?.at && planCurrent()) ai.append(node('span', 'todo-ai-note', 'Start dates by AI Planner · ' + new Intl.DateTimeFormat('en-MY', { timeZone: zone, day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(plan.at))));
      const b = node('button', 'todo-ai-btn', asking ? 'Planning…' : planCurrent() ? '✦ Re-plan start dates' : '✦ Get start dates');
      b.type = 'button'; b.disabled = asking; b.addEventListener('click', () => askAi(true));
      ai.append(b); bar.append(ai);
    }
    // Progress
    const pct = Math.round(done / items.length * 100);
    const prog = node('div', 'todo-progress');
    const track = node('div', 'todo-track'), fill = node('span');
    fill.style.width = pct + '%'; track.append(fill);
    track.setAttribute('role', 'progressbar'); track.setAttribute('aria-valuenow', String(pct)); track.setAttribute('aria-valuemin', '0'); track.setAttribute('aria-valuemax', '100');
    prog.append(node('strong', '', `${done} of ${items.length} assignments submitted (${pct}%)`), track);
    body.append(bar, prog);
    // List
    // Nothing left to do: say so instead of an empty list (submitted work stays under All / Submitted).
    if (!open.length && filter !== 'done') body.append(empty('No assignments left', 'Everything due is submitted. Nice work!'));
    const shown = sorted(items.filter(i => filter === 'all' || (filter === 'open') === (i.status !== 'submitted')));
    if (!shown.length) { if (filter === 'done') body.append(empty('Nothing here', 'No submitted assignments yet.')); return; }
    const list = node('ol', 'todo-list');
    for (const i of shown) list.append(card(i));
    body.append(list);
  }
  function empty(title, text) { const d = node('div', 'todo-empty'); d.append(node('span', 'todo-empty-icon', '✓'), node('strong', '', title), node('p', '', text)); return d; }

  // Called by app.js whenever the PutraBLAST events change.
  function setEvents(events) {
    items = pick(events);
    render();
    clearTimeout(timer);
    timer = setTimeout(() => askAi(false), 1200);
  }
  // The AI chat reads the same start dates so its advice matches the list.
  function startDates() {
    return plan ? Object.entries(plan.items).map(([id, p]) => ({ id, start: p.start })).slice(0, 60) : [];
  }

  window.StudySyncTodo = { setEvents, startDates };
  render();
})();
