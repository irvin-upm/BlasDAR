"use strict";
const $ = (id) => document.getElementById(id);
const zone = "Asia/Kuala_Lumpur";
let viewToken = null,
  gateOpen = true,
  viewInvalid = false;
let timetableConnector = false,
  connectorReady = false,
  connectorBusy = false,
  activeJob = null,
  operation = 0,
  clientNotice = "";
let clientSync = false,
  clientCanRefresh = false,
  clientPaused = false,
  clientNext = 0;
const CONNECTOR_INTERVAL = 3600000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function connectorRequest(action, extra = {}, timeout = 40000) {
  return new Promise((resolve) => {
    const request = crypto.randomUUID();
    const done = (result) => {
      clearTimeout(timer);
      window.removeEventListener("message", receive);
      resolve(result);
    };
    function receive(e) {
      if (
        e.source === window &&
        e.origin === location.origin &&
        e.data?.channel === "studysync-response-v10" &&
        e.data.request === request
      )
        done(e.data.result);
    }
    const timer = setTimeout(
      () =>
        done({
          status: "error",
          message:
            "Chrome connector did not respond. Install or reload it, then refresh BlasDAR.",
        }),
      timeout,
    );
    window.addEventListener("message", receive);
    window.postMessage(
      { channel: "studysync-request-v10", request, action, ...extra },
      location.origin,
    );
  });
}
function gateButtons() {
  const unavailable =
    Boolean(latestState?.busy) ||
    pending ||
    connectorBusy ||
    !viewToken ||
    viewInvalid;
  $("gate-connect").disabled = unavailable || !connectorReady;
  $("feed-connect").disabled = unavailable;
  $("import-file").disabled = unavailable;
  $("cancel-connector").hidden = !connectorBusy;
}
async function detectConnector() {
  let r;
  for (let i = 0; i < 3; i++) {
    r = await connectorRequest("ping", {}, 1500);
    if (r?.status === "ready") break;
    await sleep(300);
  }
  const parts = String(r?.version || "0")
    .split(".")
    .map(Number);
  connectorReady =
    r?.status === "ready" &&
    (parts[0] > 1 || (parts[0] === 1 && parts[1] >= 1));
  timetableConnector =
    r?.status === "ready" &&
    (parts[0] > 1 || (parts[0] === 1 && parts[1] >= 2));
  $("connector-status").classList.toggle("ready", connectorReady);
  $("connector-status").textContent = connectorReady
    ? "Chrome connector ready · six-month sync"
    : r?.status === "ready"
      ? "Update your Chrome connector (v1.1.0 required)"
      : "Chrome connector not detected";
  if (!connectorReady) $("connector-install").open = true;
  gateButtons();
}

const dayFmt = new Intl.DateTimeFormat("en-CA", {
  timeZone: zone,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const dateFmt = new Intl.DateTimeFormat("en-MY", {
  timeZone: zone,
  dateStyle: "medium",
  timeStyle: "short",
});

function dayKey(date) {
  const p = Object.fromEntries(
    dayFmt.formatToParts(date).map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day}`;
}
function key(y, m, d) {
  return new Date(Date.UTC(y, m, d)).toISOString().slice(0, 10);
}
function eventDay(e) {
  const v = e.due_date || e.event_date;
  if (typeof v !== "string") return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  const d = new Date(v);
  return Number.isNaN(+d) ? null : dayKey(d);
}
function eventTime(e) {
  const v = e.due_date || e.event_date;
  if (!v || /^\d{4}-\d{2}-\d{2}$/.test(v))
    return e.source === "google" && v ? "All day" : "Time not specified";
  const d = new Date(v);
  return Number.isNaN(+d)
    ? "Time not specified"
    : new Intl.DateTimeFormat("en-MY", {
        timeZone: zone,
        hour: "numeric",
        minute: "2-digit",
      }).format(d);
}
function displayDate(v) {
  if (!v) return "Date not verified";
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return `${v} · time unspecified`;
  const d = new Date(v);
  return Number.isNaN(+d) ? "Date not verified" : dateFmt.format(d);
}
const today = () => dayKey(new Date());
const currentMonth = () => today().slice(0, 7);
let month = currentMonth(),
  selected = null;
let googleEvents = [];
const allEvents = () => events.concat(googleEvents);
let events = [],
  lastFingerprint = "",
  ready = false,
  pending = false;
let prevBusy = false,
  repairRunning = false,
  lastStamp = null,
  initialized = false,
  requestInFlight = false,
  latestState = null,
  repairToken = 0;

function el(tag, cls, txt) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (txt !== undefined) n.textContent = txt;
  return n;
}
function btn(cls, txt, fn) {
  const n = el("button", cls, txt);
  n.type = "button";
  n.addEventListener("click", fn);
  return n;
}
function group(e) {
  return e.source === "google"
    ? "google"
    : ["Quiz", "Test"].includes(e.assessment_type)
      ? "quiz"
      : ["Assignment", "Project", "Lab", "Presentation"].includes(
            e.assessment_type,
          )
        ? "assignment"
        : "other";
}
function typeLabel(e) {
  return !e.assessment_type || e.assessment_type === "Other"
    ? "Attendance"
    : e.assessment_type;
}
const STATUS_TEXT = {
  submitted: "Submitted",
  not_submitted: "Not yet submitted",
};
function statusBadge(e) {
  const t = STATUS_TEXT[e.submission_status];
  return t
    ? el("span", "chip-status " + e.submission_status.replace("_", "-"), t)
    : null;
}
function phase(e) {
  return e.source === "google"
    ? "Google Calendar"
    : e.due_date
      ? "Deadline"
      : e.phase === "opening"
        ? "Opening"
        : e.phase === "cutoff"
          ? "Cut-off"
          : e.phase === "deadline"
            ? "Deadline · date unverified"
            : "Calendar event";
}
function filtered() {
  return allEvents().filter(
    (e) =>
      (!$("course-filter").value ||
        (e.course || "Unknown course") === $("course-filter").value) &&
      (!$("type-filter").value || typeLabel(e) === $("type-filter").value),
  );
}
function setOptions(id, values, label) {
  const s = $(id),
    old = s.value;
  s.replaceChildren(
    new Option(label, ""),
    ...Array.from(new Set(values))
      .sort()
      .map((v) => new Option(v, v)),
  );
  if ([...s.options].some((o) => o.value === old)) s.value = old;
}
function detail(e) {
  const body = $("detail-body");
  body.replaceChildren(
    el("div", "eyebrow", phase(e)),
    el("h2", "", e.title || "Untitled"),
    ...(statusBadge(e) ? [statusBadge(e)] : []),
    el("p", "", e.course || "Unknown course"),
    el("p", "", displayDate(e.due_date || e.event_date)),
    el(
      "p",
      "",
      e.date_source
        ? "Date source: " + e.date_source
        : "Date source: not recorded",
    ),
    el("p", "", e.description || e.raw_text || "No additional details."),
  );
  try {
    const u = new URL(e.activity_url);
    if (
      e.source !== "google" &&
      u.origin === "https://putrablastdk.upm.edu.my" &&
      u.pathname.startsWith("/mod/")
    ) {
      const a = el("a", "", "Open activity on PutraBLAST");
      a.href = u.href;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      body.append(a);
    }
  } catch {}
  if (e.source === "google") googleDetail(e, body);
  $("detail").showModal();
}
// Google Calendar events (from gcal.js): location, Meet call and a link back to Google Calendar.
function googleDetail(e, body) {
  if (e.location) body.append(el("p", "", "Location: " + e.location));
  for (const [url, text, host] of [
    [e.meet_url, "Join Google Meet", ["meet.google.com"]],
    [
      e.google_url,
      "Open in Google Calendar",
      ["www.google.com", "calendar.google.com"],
    ],
  ]) {
    try {
      const u = new URL(url);
      if (u.protocol !== "https:" || !host.includes(u.hostname)) continue;
      const a = el("a", "google-link", text);
      a.href = u.href;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      body.append(a);
    } catch {}
  }
}
function selectDay(day) {
  selected = selected === day ? null : day;
  render();
}

function renderCalendar(items) {
  const [y, m] = month.split("-").map(Number),
    first = new Date(Date.UTC(y, m - 1, 1)),
    offset = (first.getUTCDay() + 6) % 7,
    days = new Date(Date.UTC(y, m, 0)).getUTCDate(),
    cells = Math.ceil((offset + days) / 7) * 7;
  $("month").textContent = new Intl.DateTimeFormat("en", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(first);
  const grid = $("grid");
  grid.replaceChildren();
  const byDay = new Map();
  for (const e of items) {
    const k = eventDay(e);
    if (k) {
      if (!byDay.has(k)) byDay.set(k, []);
      byDay.get(k).push(e);
    }
  }
  for (let i = 0; i < cells; i++) {
    const k = key(y, m - 1, i - offset + 1),
      cell = el(
        "div",
        "day" +
          (k.slice(0, 7) !== month ? " outside" : "") +
          (k === today() ? " is-today" : "") +
          (k === selected ? " selected" : ""),
      );
    const number = btn("date-button", String(Number(k.slice(-2))), () =>
      selectDay(k),
    );
    number.setAttribute("aria-label", `Show activities on ${k}`);
    cell.append(number);
    const list = byDay.get(k) || [];
    for (const e of list) {
      const chip = btn("event-chip " + group(e), e.title || "Untitled", () =>
        detail(e),
      );
      chip.title =
        (e.title || "") +
        (STATUS_TEXT[e.submission_status]
          ? " · " + STATUS_TEXT[e.submission_status]
          : "") +
        " · " +
        displayDate(e.due_date || e.event_date);
      const badge = statusBadge(e);
      if (badge) chip.append(badge);
      chip.append(
        el("span", "chip-time", (e.due_date ? "Due · " : "") + eventTime(e)),
      );
      cell.append(chip);
    }
    grid.append(cell);
  }
  const hasDated = items.some((e) => eventDay(e)?.startsWith(month));
  $("calendar-empty-note").hidden = hasDated;
  $("calendar-empty-note").textContent = !events.length
    ? "No events imported yet. Connect PutraBLAST and sync."
    : events.every((e) => !eventDay(e))
      ? "Imported events have no verified dates yet. Sync again to retrieve event details."
      : "No dated activities in this month or filter. Use the month arrows to see other dates.";
}

function updateMetrics(allEvents) {
  $("count").textContent = allEvents.length;
  $("due").textContent = allEvents.filter(
    (e) => e.due_date && eventDay(e) >= today(),
  ).length;
  $("courses").textContent = new Set(
    allEvents.map((e) => e.course_id || e.course).filter(Boolean),
  ).size;
  $("unknown").textContent = allEvents.filter((e) => !eventDay(e)).length;
}

function render() {
  updateMetrics(events);
  renderCalendar(filtered());
}

function refreshOptions() {
  setOptions(
    "course-filter",
    allEvents().map((e) => e.course || "Unknown course"),
    "All courses",
  );
  setOptions("type-filter", allEvents().map(typeLabel), "All types");
}

function commitEvents(nextEvents, fingerprint) {
  const first = !events.some((e) => eventDay(e));
  events = nextEvents || [];
  lastFingerprint = fingerprint;
  if (first && events.length) {
    const nearest = events.map(eventDay).filter(Boolean).sort();
    if (nearest.length && !nearest.some((k) => k.startsWith(month)))
      month = (nearest.find((k) => k >= today()) || nearest[0]).slice(0, 7);
  }
  refreshOptions();
  window.StudySyncGoogle?.setEvents(events);
  window.StudySyncTodo?.setEvents(events);
  render();
}

function setSyncStage(mode) {
  $("sync-stage").classList.remove("idle", "waiting", "repairing");
  $("sync-stage").classList.add(mode);
}
function setButtonsDisabled(disabled) {
  const lock = disabled || pending || connectorBusy;
  $("connect").disabled = lock;
  $("connect-top").disabled = lock;
  $("connect-hero").disabled = lock;
  $("sync").disabled =
    lock ||
    !ready ||
    !(latestState?.can_sync || (clientSync && clientCanRefresh));
  $("pause").disabled = lock;
}

function showCalendarOverlay(title, text) {
  $("calendar-overlay").classList.remove("hidden");
  $("calendar-shell").classList.add("animating");
  $("overlay-title").textContent = title;
  $("overlay-text").textContent = text;
}
function hideCalendarOverlay() {
  $("calendar-overlay").classList.add("hidden");
  $("calendar-shell").classList.remove("animating");
  $("calendar-bot").className = "calendar-factory waiting";
}
function startBusyAnimation() {
  if (repairRunning) {
    repairToken++;
    repairRunning = false;
  }
  $("calendar-shell").classList.remove("reveal");
  setSyncStage("waiting");
  $("sync-title").textContent = "Assembly line running";
  showCalendarOverlay(
    "Collecting academic events…",
    "We are processing your calendar records and checking their dates.",
  );
  $("calendar-bot").className = "calendar-factory waiting";
}

function runRepairAnimation(nextEvents, fingerprint, stamp) {
  repairRunning = true;
  const token = ++repairToken;
  lastStamp = stamp;
  setSyncStage("repairing");
  const dated = nextEvents.filter((e) => eventDay(e)).length;
  showCalendarOverlay(
    "Delivering your calendar…",
    `${dated} dated events are ready to be placed in their calendar cells.`,
  );
  $("sync-title").textContent = "Installing updated calendar data";
  $("calendar-bot").className = "calendar-factory fly";
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  setTimeout(
    () => {
      if (token === repairToken)
        $("calendar-bot").className = "calendar-factory repair";
    },
    reduced ? 0 : 650,
  );
  setTimeout(
    () => {
      if (token !== repairToken) return;
      try {
        commitEvents(nextEvents, fingerprint);
        hideCalendarOverlay();
        $("calendar-shell").classList.add("reveal");
        setSyncStage("idle");
        $("sync-title").textContent = dated
          ? `Calendar updated · ${dated} dated events`
          : "Sync complete · no verified dates";
      } finally {
        repairRunning = false;
        if (latestState) apply(latestState);
      }
    },
    reduced ? 20 : 2700,
  );
}

function updateConnectionTexts(s) {
  const label =
    {
      not_connected: "Not connected",
      cached: "Saved data",
      connecting: "Signing in…",
      syncing: "Synchronizing…",
      connected: s.auto_sync ? "Auto-sync active" : "Connected",
      attention: "Check connection",
    }[s.status] || s.status;
  $("status").className = "pill " + s.status;
  $("status").textContent =
    s.status === "connected" && clientSync
      ? clientCanRefresh && !clientPaused
        ? "Browser auto-sync active"
        : "Browser connected"
      : label;
  $("message").textContent = clientNotice || s.message;
  $("sync-info").textContent =
    (s.last_sync
      ? "Last sync: " + displayDate(s.last_sync)
      : "No successful sync yet.") +
    (clientSync && clientNext && !clientPaused
      ? " · Next: " + displayDate(new Date(clientNext).toISOString())
      : s.next_sync
        ? " · Next: " + displayDate(new Date(s.next_sync * 1000).toISOString())
        : "") +
    (clientSync && !clientCanRefresh
      ? " · Reconnect to refresh (account verification unavailable)."
      : "");
  $("connect").textContent = s.busy ? "Please wait…" : "Disconnect / reconnect";
  $("connect-top").textContent = s.busy ? "Please wait…" : "Disconnect";
  $("connect-hero").textContent = s.busy
    ? "Please wait…"
    : "Disconnect / reconnect";
  $("pause").hidden = !(
    s.auto_sync ||
    (clientSync && clientCanRefresh && !clientPaused)
  );
  setButtonsDisabled(Boolean(s.busy) || repairRunning);
}

function updateGate(s) {
  const show = !s.signed_in;
  const wasOpen = gateOpen;
  gateOpen = show;
  $("login-gate").hidden = !show;
  $("app-header").hidden = show;
  $("app-main").hidden = show;
  gateButtons();
  $("gate-message").textContent =
    clientNotice || s.message || "Connect a calendar to continue.";
  if (!show && wasOpen)
    requestAnimationFrame(() =>
      $("calendar-zone").scrollIntoView({
        block: "start",
        behavior: "instant",
      }),
    );
}
function invalidateView() {
  viewInvalid = true;
  viewToken = null;
  clientNext = 0;
  clientPaused = true;
  repairToken++;
  repairRunning = false;
  latestState = null;
  if ($("detail").open) $("detail").close();
  ttClientBusy = false;
  ttClientMessage = "";
  updateTimetable(null);
  commitEvents([], "[]");
  updateGate({
    signed_in: false,
    message:
      "Your temporary workspace expired or the server restarted. Reload to connect again.",
  });
  $("gate-reload").hidden = false;
}
function apply(s) {
  const previousStamp = latestState?.last_sync;
  latestState = s;
  updateTimetable(s);
  if (
    clientSync &&
    s.status === "connected" &&
    s.last_sync &&
    s.last_sync !== previousStamp
  ) {
    clientNotice = "";
    if (clientCanRefresh && !clientPaused)
      clientNext = Date.now() + CONNECTOR_INTERVAL;
  }
  if (s.status === "attention" && clientSync) {
    clientPaused = true;
    clientNext = 0;
  }
  updateGate(s);
  ready =
    Boolean(s.last_sync) || s.status === "connected" || s.status === "cached";
  updateConnectionTexts(s);
  const next = Array.isArray(s.events) ? s.events : [];
  const fp = JSON.stringify(next);
  const isBusy = Boolean(s.busy);
  const wasBusy = prevBusy;
  prevBusy = isBusy;
  if (!initialized) {
    initialized = true;
    lastStamp = s.last_sync;
    commitEvents(next, fp);
    if (!isBusy)
      $("sync-title").textContent = ready
        ? "Saved calendar ready"
        : "Waiting for connection";
  }
  if (isBusy) {
    if (!s.signed_in && events.length) commitEvents([], "[]");
    if (!wasBusy) startBusyAnimation();
    return;
  }
  if (s.status === "attention") {
    repairToken++;
    repairRunning = false;
    hideCalendarOverlay();
    setSyncStage("idle");
    $("sync-title").textContent = "Connection needs attention";
    if (fp !== lastFingerprint) commitEvents(next, fp);
    return;
  }
  if (repairRunning) return;
  if (
    s.status === "connected" &&
    s.last_sync &&
    (s.last_sync !== lastStamp || wasBusy)
  ) {
    runRepairAnimation(next, fp, s.last_sync);
    return;
  }
  if (fp !== lastFingerprint) commitEvents(next, fp);
  hideCalendarOverlay();
  setSyncStage("idle");
}
async function state() {
  if (requestInFlight || pending || connectorBusy || !viewToken || viewInvalid)
    return;
  requestInFlight = true;
  try {
    const r = await fetch("/api/state", {
      cache: "no-store",
      headers: { "X-StudySync-View": viewToken },
    });
    if (r.status === 409) {
      invalidateView();
      return;
    }
    if (!r.ok) throw Error();
    const snapshot = await r.json();
    if (!pending && !connectorBusy) apply(snapshot);
  } catch {
    if (gateOpen) {
      $("gate-message").textContent =
        "Cloud server unavailable. Reload and try again.";
      $("gate-reload").hidden = false;
    }
    $("message").textContent =
      "Cloud server is unavailable. Reconnect when it returns.";
    $("sync-info").textContent = "Previously imported events remain visible.";
    repairToken++;
    repairRunning = false;
    hideCalendarOverlay();
    setSyncStage("idle");
    $("sync-title").textContent = "Connector unavailable";
  } finally {
    requestInFlight = false;
  }
}
async function action(path, payload) {
  if (pending || repairRunning || connectorBusy || !viewToken || viewInvalid)
    return false;
  pending = true;
  $("gate-connect").disabled = true;
  if (path === "connect" || path === "sync" || path === "import") {
    startBusyAnimation();
    prevBusy = true;
    if (!gateOpen)
      $("calendar-zone").scrollIntoView({
        block: "start",
        behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
          ? "auto"
          : "smooth",
      });
  }
  setButtonsDisabled(true);
  try {
    const r = await fetch("/api/" + path, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-StudySync": "1",
        "X-StudySync-View": viewToken,
      },
      body: JSON.stringify(payload || {}),
    });
    const s = await r.json();
    if (s.status) {
      apply(s);
      return r.ok;
    } else if (r.status === 409) {
      invalidateView();
      return false;
    } else {
      $("gate-message").textContent = s.error || "Request failed";
      $("message").textContent = s.error || "Request failed";
      prevBusy = false;
      hideCalendarOverlay();
      setSyncStage("idle");
      return false;
    }
  } catch {
    $("gate-message").textContent =
      "Could not reach BlasDAR. Reload and try again.";
    $("gate-reload").hidden = false;
    $("message").textContent = "Could not reach BlasDAR.";
    prevBusy = false;
    hideCalendarOverlay();
    setSyncStage("idle");
    return false;
  } finally {
    pending = false;
    gateButtons();
    setButtonsDisabled(Boolean(latestState?.busy) || repairRunning);
  }
}
function move(n) {
  const [y, m] = month.split("-").map(Number);
  month = key(y, m - 1 + n, 1).slice(0, 7);
  selected = null;
  render();
}
async function disconnect() {
  if (pending || connectorBusy || !viewToken) return;
  try {
    const r = await fetch("/api/disconnect", {
      method: "POST",
      headers: { "X-StudySync": "1", "X-StudySync-View": viewToken },
    });
    if (!r.ok && r.status !== 409) throw Error();
    location.reload();
  } catch {
    $("message").textContent = "Could not disconnect. Try again.";
  }
}
["connect", "connect-top", "connect-hero"].forEach((id) =>
  $(id).addEventListener("click", disconnect),
);
$("sync").addEventListener("click", () =>
  clientSync ? runConnector(false, true) : action("sync"),
);
$("pause").addEventListener("click", () => {
  if (clientSync) {
    clientPaused = true;
    clientNext = 0;
    clientNotice = "Browser auto-sync paused. Use Sync now to resume.";
    if (latestState) updateConnectionTexts(latestState);
  } else action("pause");
});
$("prev").addEventListener("click", () => move(-1));
$("next").addEventListener("click", () => move(1));
$("today").addEventListener("click", () => {
  month = currentMonth();
  selected = null;
  render();
});
$("course-filter").addEventListener("change", render);
$("type-filter").addEventListener("change", render);
$("close-detail").addEventListener("click", () => $("detail").close());
$("feed-connect").addEventListener("click", () => {
  clientNotice = "";
  clientSync = false;
  clientNext = 0;
  const url = $("feed-url").value.trim();
  if (!url) {
    $("gate-message").textContent =
      "Paste your generated subscription URL first.";
    return;
  }
  $("feed-url").value = "";
  action("connect", { url });
});
$("import-file").addEventListener("change", async () => {
  clientNotice = "";
  clientSync = false;
  clientNext = 0;
  const file = $("import-file").files[0];
  $("import-file").value = "";
  if (!file) return;
  if (file.size > 1500000) {
    $("gate-message").textContent = "Choose a file smaller than 1.5 MB.";
    return;
  }
  try {
    const content = await file.text();
    const format = file.name.toLowerCase().endsWith(".json") ? "json" : "ics";
    await action("import", {
      format,
      content: format === "json" ? JSON.parse(content) : content,
    });
  } catch {
    $("gate-message").textContent = "Could not read this calendar file.";
  }
});
$("gate-reload").addEventListener("click", () => location.reload());
window.addEventListener("pageshow", (e) => {
  if (e.persisted) location.reload();
});
async function openView() {
  try {
    const r = await fetch("/api/open", {
      method: "POST",
      headers: { "X-StudySync": "1" },
    });
    if (r.status === 403)
      throw Error(
        "Workspace origin rejected. Set PUBLIC_ORIGIN to the exact Railway HTTPS URL and redeploy.",
      );
    if (!r.ok)
      throw Error(
        "Cannot open a cloud workspace (HTTP " +
          r.status +
          "). Reload and try again.",
      );
    const s = await r.json();
    viewToken = s.view_token;
    apply(s);
  } catch (e) {
    $("gate-message").textContent =
      e.message || "Cannot open a cloud workspace. Reload and try again.";
    $("gate-reload").hidden = false;
  }
}
function connectionMessage(message) {
  if (gateOpen) $("gate-message").textContent = message;
  else {
    $("message").textContent = message;
    $("sync-info").textContent = message;
  }
}
async function runConnector(background = false, refresh = false) {
  if (
    connectorBusy ||
    pending ||
    repairRunning ||
    latestState?.busy ||
    !viewToken ||
    viewInvalid
  )
    return;
  const generation = ++operation;
  clientNotice = "";
  connectorBusy = true;
  activeJob = null;
  gateButtons();
  setButtonsDisabled(true);
  $("login-gate").classList.add("connector-running");
  if (!gateOpen) {
    startBusyAnimation();
    if (!background)
      $("calendar-zone").scrollIntoView({ block: "start", behavior: "smooth" });
  }
  connectionMessage(
    background
      ? "Refreshing six months of academic events…"
      : "Opening the official UPM sign-in tab…",
  );
  try {
    let r = await connectorRequest("start", { background, refresh }, 12000);
    if (generation !== operation) {
      if (r?.job) connectorRequest("cancel", { job: r.job }, 3000);
      return;
    }
    activeJob = r?.job || null;
    while (r?.status === "waiting") {
      connectionMessage(r.message || "Waiting for PutraBLAST…");
      await sleep(1200);
      if (generation !== operation) return;
      r = await connectorRequest("poll", { job: activeJob }, 55000);
      if (generation !== operation) return;
    }
    if (r?.status !== "done" || !Array.isArray(r.events))
      throw Error(r?.message || "No calendar records returned.");
    activeJob = null;
    clientSync = true;
    clientCanRefresh = Boolean(r.canRefresh);
    clientPaused = false;
    clientNext = 0;
    connectorBusy = false;
    // The page retains the workspace bearer. The extension receives neither that token nor cloud credentials.
    const accepted = await action("import", {
      format: "json",
      content: r.events,
    });
    if (!accepted) {
      clientPaused = true;
      clientNext = 0;
      throw Error(
        "Calendar transfer failed. Retry in a moment. Existing data is retained.",
      );
    }
  } catch (e) {
    if (generation !== operation) return;
    if (activeJob) connectorRequest("cancel", { job: activeJob }, 3000);
    activeJob = null;
    clientNext = 0;
    clientPaused = true;
    hideCalendarOverlay();
    setSyncStage("idle");
    $("sync-title").textContent = "Connection needs attention";
    clientNotice = e.message || "Connection failed. Try again.";
    connectionMessage(clientNotice);
  } finally {
    if (generation === operation) {
      connectorBusy = false;
      activeJob = null;
      $("login-gate").classList.remove("connector-running");
      gateButtons();
      setButtonsDisabled(Boolean(latestState?.busy) || repairRunning);
    }
  }
}
$("gate-connect").addEventListener("click", () => runConnector());
$("cancel-connector").addEventListener("click", () => {
  const job = activeJob;
  operation++;
  activeJob = null;
  connectorBusy = false;
  if (job) connectorRequest("cancel", { job }, 3000);
  $("login-gate").classList.remove("connector-running");
  connectionMessage("Connection cancelled. You can try again.");
  gateButtons();
  setButtonsDisabled(false);
});
render();
openView();
detectConnector();
setInterval(state, 2500);
setInterval(() => {
  if (
    clientSync &&
    clientCanRefresh &&
    !clientPaused &&
    clientNext &&
    Date.now() >= clientNext &&
    !connectorBusy &&
    !pending &&
    !repairRunning &&
    !latestState?.busy
  )
    runConnector(true, true);
}, 15000);
const TT_IMPORT_PATH = "/api/timetable";
// Cloud: the Chrome connector (v1.2.0+) opens e-SMP in a tab and returns only the My Timetable table.
async function connectTimetable() {
  if (ttClientBusy || !viewToken || viewInvalid) return;
  if (!timetableConnector) {
    ttClientMessage =
      "Install or update the BlasDAR Chrome connector (v1.2.0) to connect e-SMP, or import a saved My Timetable page.";
    updateTimetable(latestState);
    return;
  }
  ttClientBusy = true;
  ttClientMessage = "Opening the official e-SMP tab…";
  updateTimetable(latestState);
  let job = null,
    html = null;
  try {
    let r = await connectorRequest("timetable", {}, 12000);
    job = r?.job || null;
    while (r?.status === "waiting") {
      ttClientMessage = r.message || "Waiting for e-SMP…";
      updateTimetable(latestState);
      await sleep(1500);
      r = await connectorRequest("poll", { job }, 55000);
    }
    job = null;
    if (r?.status !== "done" || typeof r.html !== "string")
      throw Error(r?.message || "Timetable not received.");
    html = r.html;
  } catch (e) {
    if (job) connectorRequest("cancel", { job }, 3000);
    ttClientMessage = e.message || "Could not load the timetable.";
  } finally {
    ttClientBusy = false;
    updateTimetable(latestState);
  }
  if (html !== null) {
    ttClientMessage = "";
    await postTimetable("/api/timetable", { format: "html", content: html });
  }
}

// ---- Class timetable (e-SMP My Timetable), shown on the back of the calendar ----
const TT_DAYS = [
  "MONDAY",
  "TUESDAY",
  "WEDNESDAY",
  "THURSDAY",
  "FRIDAY",
  "SATURDAY",
  "SUNDAY",
];
let ttFingerprint = "",
  ttClientBusy = false,
  ttClientMessage = "";
function slotLabel(s) {
  const f = (t) => Number(t.slice(0, 2)) + "." + t.slice(3);
  return `${f(s.start)} - ${f(s.end)}`;
}
function defaultSlots() {
  return Array.from({ length: 15 }, (_, i) => ({
    start: String(8 + i).padStart(2, "0") + ":00",
    end: String(9 + i).padStart(2, "0") + ":00",
  }));
}
function classBlock(e) {
  const kind = String(e.kind || "").toUpperCase();
  const b = el(
    "div",
    "tt-class " +
      (/LAB|AMALI|PRACTICAL/.test(kind)
        ? "lab"
        : /LECTURE|KULIAH/.test(kind)
          ? "lecture"
          : "other"),
  );
  if (e.code) {
    b.append(el("strong", "", e.code));
    if (e.group) b.append(el("span", "", `(GROUP ${e.group})`));
    if (e.venue) b.append(el("span", "", e.venue));
    if (e.kind) b.append(el("span", "tt-kind", `(${e.kind})`));
  } else b.append(el("span", "", e.text || ""));
  b.title =
    [e.code && e.name ? e.code + " " + e.name : null, e.venue_full, e.kind]
      .filter(Boolean)
      .join(" · ") ||
    e.text ||
    "";
  return b;
}
function renderTimetable(tt) {
  const slots =
      Array.isArray(tt?.slots) && tt.slots.length ? tt.slots : defaultSlots(),
    entries = Array.isArray(tt?.entries) ? tt.entries : [];
  const head = el("tr");
  head.append(
    Object.assign(el("th", "tt-corner", "Time / Day"), { scope: "col" }),
  );
  for (const s of slots)
    head.append(
      Object.assign(el("th", "tt-slot", slotLabel(s)), { scope: "col" }),
    );
  const thead = el("thead"),
    tbody = el("tbody");
  thead.append(head);
  TT_DAYS.forEach((name, d) => {
    const tr = el("tr");
    tr.append(Object.assign(el("th", "tt-day", name), { scope: "row" }));
    const covering = (i) =>
      entries.filter(
        (e) =>
          e.day === d && e.start <= slots[i].start && e.end > slots[i].start,
      );
    for (let i = 0; i < slots.length; ) {
      const here = covering(i);
      let span = 1;
      // One class stored across several hours (a merged e-SMP cell) stays one wide cell.
      if (here.length)
        while (i + span < slots.length) {
          const next = covering(i + span);
          if (
            next.length !== here.length ||
            next.some((e) => !here.includes(e))
          )
            break;
          span++;
        }
      const td = el("td", here.length ? "tt-cell has-class" : "tt-cell");
      if (span > 1) td.colSpan = span;
      for (const e of here) td.append(classBlock(e));
      tr.append(td);
      i += span;
    }
    tbody.append(tr);
  });
  $("timetable").replaceChildren(thead, tbody);
}
// The last loaded timetable is kept in this browser until a new one is loaded (or it is forgotten).
const TT_STORE = "studysync-timetable-v1";
function validTimetable(t) {
  return Boolean(
    t &&
    typeof t === "object" &&
    Array.isArray(t.slots) &&
    Array.isArray(t.entries) &&
    t.slots.every(
      (x) => x && typeof x.start === "string" && typeof x.end === "string",
    ) &&
    t.entries.every(
      (e) =>
        e &&
        Number.isInteger(e.day) &&
        typeof e.start === "string" &&
        typeof e.end === "string",
    ),
  );
}
function loadSavedTimetable() {
  try {
    const t = JSON.parse(localStorage.getItem(TT_STORE) || "null");
    return validTimetable(t) ? t : null;
  } catch {
    return null;
  }
}
let savedTimetable = loadSavedTimetable(),
  ttForgottenStamp = null,
  demoMode = false; // judges' demo: nothing is read from or saved to this browser's storage
function saveTimetable(t) {
  savedTimetable = t;
  if (demoMode) return;
  try {
    localStorage.setItem(TT_STORE, JSON.stringify(t));
  } catch {}
}
function forgetTimetable() {
  ttForgottenStamp =
    latestState?.timetable?.fetched_at || savedTimetable?.fetched_at || null;
  savedTimetable = null;
  if (!demoMode) try {
    localStorage.removeItem(TT_STORE);
  } catch {}
  ttClientMessage = "Saved timetable removed from this browser.";
  updateTimetable(latestState);
}
function updateTimetable(s) {
  const fresh =
    validTimetable(s?.timetable) && s.timetable.fetched_at !== ttForgottenStamp
      ? s.timetable
      : null;
  if (fresh && fresh.fetched_at !== savedTimetable?.fetched_at)
    saveTimetable(fresh);
  const tt = fresh || (demoMode ? null : savedTimetable),
    fp = JSON.stringify(tt);
  if (fp !== ttFingerprint) {
    ttFingerprint = fp;
    renderTimetable(tt);
  }
  const busy = Boolean(s?.timetable_busy) || ttClientBusy;
  const savedNote =
    !fresh && tt
      ? `Saved timetable${tt.fetched_at ? " from " + displayDate(tt.fetched_at) : ""}. Click Refresh from e-SMP to update it.`
      : "";
  $("timetable-message").textContent =
    ttClientMessage ||
    (busy ? s?.timetable_message : "") ||
    savedNote ||
    s?.timetable_message ||
    "Connect e-SMP to load your class timetable.";
  $("timetable-connect").disabled = busy || !viewToken || viewInvalid;
  $("timetable-connect").textContent = busy
    ? "Waiting for e-SMP…"
    : tt
      ? "Refresh from e-SMP"
      : "Connect e-SMP";
  $("timetable-file").disabled = busy || !viewToken || viewInvalid;
  $("timetable-forget").hidden = !tt;
  $("timetable-forget").disabled = busy;
}
function flipTimetable(show) {
  const on = show ?? !$("flip-card").classList.contains("flipped");
  $("flip-card").classList.toggle("flipped", on);
  $("timetable-toggle").setAttribute("aria-pressed", String(on));
  $("timetable-toggle").textContent = on
    ? "Academic Calendar"
    : "Class Timetable";
  $("calendar-panel").inert = on;
  $("timetable-panel").inert = !on;
  $("calendar-panel").setAttribute("aria-hidden", String(on));
  $("timetable-panel").setAttribute("aria-hidden", String(!on));
}
$("timetable-toggle").addEventListener("click", () => flipTimetable());
$("timetable-connect").addEventListener("click", () => connectTimetable());
$("timetable-forget").addEventListener("click", forgetTimetable);
$("timetable-file").addEventListener("change", async () => {
  const file = $("timetable-file").files[0];
  $("timetable-file").value = "";
  if (!file) return;
  if (file.size > 1900000) {
    ttClientMessage = "Choose a saved page smaller than 1.9 MB.";
    updateTimetable(latestState);
    return;
  }
  ttClientMessage = "";
  await postTimetable(TT_IMPORT_PATH, {
    format: "html",
    content: await file.text(),
  });
});
async function postTimetable(path, payload) {
  if (ttClientBusy || !viewToken || viewInvalid) return;
  ttClientBusy = true;
  updateTimetable(latestState);
  try {
    const r = await fetch(path, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-StudySync": "1",
        "X-StudySync-View": viewToken,
      },
      body: JSON.stringify(payload || {}),
    });
    let s;
    try {
      s = await r.json();
    } catch {
      s = {
        error: `BlasDAR server error (HTTP ${r.status}). Try again in a moment.`,
      };
    }
    if (s.status) {
      ttClientMessage = "";
      ttClientBusy = false;
      apply(s);
    } else if (r.status === 409) invalidateView();
    else ttClientMessage = s.error || "Timetable request failed.";
  } catch {
    ttClientMessage = "Could not reach BlasDAR. Try again.";
  } finally {
    ttClientBusy = false;
    updateTimetable(latestState);
  }
}
updateTimetable(null);
window.StudySyncGoogle?.onGoogleEvents((list) => {
  googleEvents = Array.isArray(list) ? list : [];
  refreshOptions();
  render();
});

// Judges' demo: loads a sample December 2026 calendar, no UPM account needed.
$("demo-load").addEventListener("click", async () => {
  const button = $("demo-load");
  button.disabled = true;
  $("gate-message").textContent = "Loading the demo calendar…";
  try {
    const r = await fetch("/demo-events.json", { cache: "no-store" });
    if (!r.ok) throw new Error();
    const demo = await r.json();
    // Demo mode: the student's saved timetable, AI plan and Google events are not shown or changed.
    demoMode = true;
    savedTimetable = null;
    window.StudySyncTodo?.demo();
    window.StudySyncGoogle?.demo();
    updateTimetable(latestState);
    const ok = await action("import", { format: "json", content: demo.events });
    if (ok) {
      window.StudySyncGoogle?.showDemo(demo.google_events || []);
      if (demo.timetable_html)
        await postTimetable("/api/timetable", { format: "html", content: demo.timetable_html });
    }
    else if ($("gate-message").textContent === "Loading the demo calendar…")
      $("gate-message").textContent = "BlasDAR is still starting. Try the demo again in a moment.";
  } catch {
    $("gate-message").textContent = "Could not load the demo. Reload and try again.";
  } finally {
    button.disabled = false;
  }
});

// chrome:// pages cannot be opened from a website, so the address is copied for the student.
$("copy-extensions-url").addEventListener("click", async () => {
  const note = $("copy-extensions-note");
  try {
    await navigator.clipboard.writeText("chrome://extensions");
    note.textContent = "Copied! Open a new tab (Ctrl+T), paste it (Ctrl+V) and press Enter.";
  } catch {
    note.textContent = "Copy this address into a new tab: chrome://extensions";
  }
});
