# BlasDAR — Blast Through Your Academic Chaos by SoHighs

Team: LIM JUN WEI, ERVIN TONG YUAN ZHEN, TEE WEI HON, LIM QIN KAI

BlasDAR imports a consenting student's own PutraBLAST six-month academic calendar into a private, temporary cloud workspace. It keeps the retro assembly-line interface, the full-width monthly calendar, filters, verified dates, details and animation, and connects with one click after a one-time Chrome extension installation. This is **not** official UPM SSO: sign-in happens only at PutraBLAST/UPM.

## 1. Install the extension once per student/device

Use desktop Chrome (version 120 or newer). On the BlasDAR website, expand **First time? Install the BlasDAR Chrome extension**, download the ZIP and extract it. Open `chrome://extensions` in a new tab (the login page copies the address for you). Turn on **Developer mode** (top right), click **Load unpacked** (top left) and select the extracted `chrome_extension` folder containing `manifest.json`. Refresh BlasDAR. The status should say **Chrome connector ready**.

Always download the extension from the BlasDAR website you intend to use: `/connector.zip` builds a manifest and config for that website's exact address. The source folder in the repository is configured for localhost testing only. There is no Chrome Web Store release, so this manual step is necessary. Only give your own reviewed extension to consenting testers, and check UPM rules before use. Chrome managed by an organization may block unpacked extensions.

**Judges without a UPM account:** click **Judges: try the demo calendar →** on the login page. It loads a sample December 2026 student calendar (attendance, assignments, a Google Calendar event and a weekly class timetable) without signing in. The demo does not read or change anything saved in the browser, such as a real timetable or AI plan.

## 2. Connect and sync

- Click **Continue with UPM-ID**. The extension opens an official PutraBLAST calendar tab. Sign in only on the official UPM page if prompted. An existing UPM SSO session may sign you in automatically; BlasDAR does not log you out of other university services.
- The extension reads the upcoming calendar and each month in the rolling six-month range in the student's browser: from day 1 of the current month to today plus six calendar months, inclusive, Malaysian time. It finds event IDs in the monthly cells, removes duplicates, and uses read-only event details for exact times and course information. Detail lookups are limited to 240 events and 14 seconds; any remaining events may get date-only values and unknown courses. If any monthly page fails or can't be verified, the refresh is abandoned rather than replacing saved data with a partial scan. At most 1,000 events are kept. When the import finishes, the tab closes and you return to the BlasDAR tab, where the calendar reveal animation plays.
- When the account can be verified locally, auto-sync checks every hour using an inactive browser tab. The temporary workspace belongs to its own page. If the account changes or the UPM login expires, the refresh stops and the previous calendar stays. If account verification isn't available, disconnect and reconnect to refresh instead of mixing accounts.
- Keep BlasDAR open and Chrome running for automatic sync. Browser suspension, sleep, an expired session or closing the page interrupts it, so hourly sync is best effort, not a guaranteed schedule. Refreshing or reopening the page needs a fresh BlasDAR workspace, but the official UPM sign-in may still be valid.

## 3. Local development

Python 3.12+ recommended. Run `python -m pip install -r requirements-cloud.txt`, then `python cloud.py`, and open `http://127.0.0.1:8765`. Install the repository's `chrome_extension` folder or use the local website's download. For another port, use the generated download and set `PUBLIC_ORIGIN` to match. The original local Playwright flow is kept separately (`run_windows.bat`, `README_LOCAL_V8.md`); don't deploy that single-user server publicly.

## 4. Security and limits

- BlasDAR never collects UPM passwords, cookies, Moodle sesskeys or identity tokens. The extension reads only the official calendar in its own browser tab, using explicit permissions. Chrome's tabs permission is used only to follow the extension's own tab through the official login redirect, close it, and return to the BlasDAR tab; it does not scan the student's tabs. The extension remembers a Moodle account identifier locally to detect account changes, but never uploads it.
- Calendar data is held in the server's memory for up to 24 hours; disconnecting removes the workspace, and redeploys clear all workspaces. Workspace tokens stay in the webpage's memory and aren't shared with the extension. Separate tabs have separate temporary workspaces. This is not a production account or SSO system, and there is no permanent database.
- No guessed deadline times: events without a verified date stay under date review. Only calendar event IDs visible to the student are queried. An unrecognized or empty calendar counts as a failed refresh, so existing records aren't erased.
- Never commit real calendar data, login state, tokens, private feed URLs or `.env`. Don't publish to the Chrome Web Store without reviewing privacy, UPM authorization and extension permissions.

## 5. Google Calendar link (UPM Google accounts only)

The **Connect UPM Google Calendar** button in the _Factory-built schedule updates_ section (top-bar link: **Sync with Google Calendar**) links the student's UPM Google Calendar both ways:

- **Assignments → Google:** every assignment or lab that PutraBLAST shows as **Not yet submitted** becomes an event at its due time, with pop-up reminders **24 hours** and **1 hour** before. When a later sync shows it **Submitted**, BlasDAR deletes the event. If the due date changes, the event moves.
- **Attendance → Google:** every upcoming attendance session (the PutraBLAST attendance activity, or a calendar event titled attendance/kehadiran) becomes an event named `Attendance open · …` at the session start, with a pop-up **the moment it opens**, so the student can take attendance.
- **Google → BlasDAR:** the student's own Google Calendar events (Google Meet calls, meetings, holidays…) from last month to six months ahead appear in **purple** on the BlasDAR calendar, with _Join Google Meet_ and _Open in Google Calendar_ links. Events BlasDAR created itself are not shown twice. They stay in this browser between visits, until **Disconnect**.

Everything updates after each PutraBLAST sync and when the student clicks **Sync to Google now**.

- Only UPM Google accounts are accepted: the account's Workspace domain and email must be `upm.edu.my` or a subdomain such as `student.upm.edu.my`. Any other account is refused and its token revoked before anything is written.
- Everything runs in the student's browser. Google gives the page a token that lasts about an hour and stays in page memory; BlasDAR's server never sees it, nor any Google password or refresh token. After the hour, the student clicks **Reconnect Google Calendar**.
- BlasDAR only touches events it created (marked with a private `studysync` property). Assignments without a due time, past-due assignments or attendance sessions, and assignments with an unknown status are not added. Disconnecting removes the purple Google events from BlasDAR but leaves the events BlasDAR added in Google Calendar.

Setup (once, by whoever runs the server):

1. In the [Google Cloud Console](https://console.cloud.google.com/), create a project and enable **Google Calendar API** (APIs & Services → Library).
2. Open the **OAuth consent screen**. Choose **Internal** if the project belongs to UPM's Google Workspace, so only UPM accounts can sign in. Otherwise choose **External** and add each tester under _Test users_. Add the scopes `openid`, `email` and `https://www.googleapis.com/auth/calendar.events`.
3. Go to **Credentials → Create credentials → OAuth client ID → Web application**. Under **Authorized JavaScript origins**, add your Railway URL (for example `https://your-app.up.railway.app`) and, for local use, `http://localhost:8765`. No redirect URI is needed.
4. Set the variable `GOOGLE_CLIENT_ID` to the client ID (`…apps.googleusercontent.com`): in Railway under **Variables**, locally in `.env`. `GOOGLE_ALLOWED_DOMAINS` is optional, defaults to `upm.edu.my` and takes a comma-separated list. Locally, open BlasDAR at `http://localhost:8765`.

UPM's Workspace administrators can block third-party apps; if so, the Google sign-in window shows an "access blocked" message and needs their approval.

## 6. AI Planner (ILMU)

The **✦ AI Planner** button at the bottom right of the calendar opens a chat window on the same page. It first answers "which work should I complete first, and which is most important?" with three sections: _Do first_, _Important, plan ahead_ and _This week_. The student can then ask follow-up questions. ↻ makes a fresh plan, and × or Esc closes the chat.

- It uses ILMU's Anthropic-compatible Messages API (`POST {ILMU_BASE_URL}/v1/messages`). The page talks only to BlasDAR. BlasDAR's server adds the work list and calls ILMU with the key, which never reaches the browser.
- **What is sent:** outstanding work only, meaning items not submitted, due in the future or overdue by up to 14 days. For each item: title, course, type, due time and status, plus the weekly class times when a timetable is loaded. Descriptions, links, names, emails and Google events are not sent. The chat lives only in the open tab.
- **Limits:** one question at a time and 30 messages an hour per page. Answers are capped at about 1,500 tokens.

**Assignment To-Do List** (below the calendar; top-bar link: **To-Do List**)

- Shows each PutraBLAST assignment, lab, project or presentation due from two weeks ago onwards. Each has its status: _Submitted_, _Not yet submitted_, _Overdue_ or _Status unknown_. You can filter by All, Not yet submitted or Submitted, and a progress bar shows how much is submitted.
- **Start dates come from the AI Planner.** Whenever the outstanding work changes, the page asks once (`POST /api/planner` with `{"mode": "schedule"}`) for a start date, a priority rank and a short reason for each item. BlasDAR keeps every start date between today and the due date. The plan is saved in the browser, so the AI isn't asked again until the assignments change. The chat receives the same start dates, so its advice matches the list.
- With nothing left to do, it shows **No assignments left**; with no assignments at all, it shows **No assignments**. There is no "add task" button: the list always follows PutraBLAST.

Set these variables in Railway under **Variables**, or locally in `.env`. Never commit the key.

```
ILMU_API_KEY=your-ilmu-key
ILMU_BASE_URL=https://api.ilmu.ai/anthropic   # optional, this is the default
ILMU_MODEL=ilmu-glm-5.3                       # optional, this is the default
```

These are the same values as `ANTHROPIC_API_KEY`, `ANTHROPIC_BASE_URL` and `ANTHROPIC_MODEL` in an ILMU Claude Code `settings.json`. To use the faster model, set `ILMU_MODEL=ilmu-mini-v3.3`.
