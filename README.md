# StudySync V11 — Chrome Connector + Railway

StudySync imports a consenting student's own PutraBLAST six-month academic calendar into a private, temporary cloud workspace. V11 preserves the retro assembly-line interface, full-width monthly calendar, filters, verified dates, details and animation. It restores a one-click connection after a one-time Chrome extension installation. This is **not** official UPM SSO for StudySync: sign-in occurs only at PutraBLAST/UPM.

## 1. Deploy the website

1. Extract the project ZIP. Put the contents of `PutraBlastConnector/` at the root of your GitHub repo (not inside an additional nested folder). Keep the existing `.git` directory and commit history.
2. In VS Code, run `git add -A`, inspect `git status`, then `git commit -m "Add StudySync V10 Chrome connector"` and `git push origin main` (or use your existing branch).
3. Deploy the repository in Railway. Existing V9 services can redeploy the new commit. Use one replica and one Gunicorn worker, as configured. Dockerfile, railway.toml and requirements-cloud.txt are included. Health endpoint is `/health`.
4. Generate a public domain in Railway Settings > Networking. Set `PUBLIC_ORIGIN` to the exact HTTPS origin, for example `https://your-service.up.railway.app` (no trailing path). Redeploy. Railway's `RAILWAY_PUBLIC_DOMAIN` is used if `PUBLIC_ORIGIN` is unset. Avoid placeholders. Do not use the example URL as your actual value.
5. Open the deployed website. If the old V9 page is cached, hard refresh with Ctrl+F5.

## 2. Install the connector once per student/device

Use desktop Chrome (minimum version 120). On the deployed StudySync site, expand **First time? Install the Chrome connector**, download the ZIP and extract it. Open `chrome://extensions` in the address bar, enable Developer mode, click Load unpacked, and select the extracted `chrome_extension` folder containing `manifest.json`. Refresh StudySync. The status should say **Chrome connector ready**.

Always download the extension from the deployed StudySync website you intend to use. `/connector.zip` builds a manifest and config for that exact configured website origin. The source folder in the repository is configured for localhost testing only. There is no Chrome Web Store release in this pilot, so this manual step is necessary. Only distribute your own reviewed extension to consenting testers; check UPM rules before use. Desktop Chrome managed by an organization may block unpacked extensions.

## 3. Connect and sync

- Click **Continue with UPM-ID**. The extension opens an official PutraBLAST calendar tab. Sign in only on the official UPM page if prompted. Existing UPM SSO may sign you in automatically; we do not forcibly log you out of other university services.
- The connector reads the upcoming calendar and each month intersecting the rolling six-month horizon in the student's browser (current month from day 1 through today plus six calendar months, inclusive, Malaysian time). It discovers new event IDs directly from monthly cells, deduplicates by ID and uses read-only event details for exact timestamps and course metadata. Details are bounded to 240 lookups and 14 seconds; remaining events may have date-only values and unknown courses. Any failed/unverified monthly page aborts the refresh rather than replacing saved data with a partial scan. The 1,000-event safety limit remains. Every sync uses this rolling range. The tab closes after the import finishes. The calendar reveal animation runs in StudySync.
- **Sync now** opens the official tab again if needed. When account identity can be verified locally, auto-sync checks every hour using an inactive browser tab. The temporary workspace is bound to its own page; account mismatch or expired UPM login stops the refresh and retains the previous calendar. If local account verification is unavailable, disconnect/reconnect to refresh instead of mixing accounts.
- Keep StudySync open and Chrome running for automatic extension synchronization. Browser suspension, sleep, session expiration or closing the page interrupts it. Hourly sync is best effort, not a guaranteed cloud schedule. A fresh StudySync workspace is required on page refresh/reopen, but the official UPM sign-in may already be valid.
- Optional `.ics`, `.json` and calendar feed imports remain under Other import options. Feed-based sync runs on the server while its temporary session is valid; file import is a snapshot.

## 4. Local development

Python 3.12+ recommended. Run `python -m pip install -r requirements-cloud.txt` then `python cloud.py`, open `http://127.0.0.1:8765`. Install the repository's `chrome_extension` folder or use the local website download. For another port, use the dynamically generated download and set PUBLIC_ORIGIN appropriately. The original V8 local Playwright flow is kept separately (`run_windows.bat`, `README_LOCAL_V8.md`); don't deploy that single-user server publicly.

## 5. Security and limits

- No UPM passwords, cookies, Moodle sesskeys or identity tokens are collected by StudySync. The extension reads only the official calendar in its own browser tab, using explicit permissions. Chrome's tabs permission is used to follow the connector-created tab across the official login redirect and close it; it does not scan the student's tabs. The extension locally remembers a Moodle account identifier to detect account changes, but never includes it in the cloud upload.
- Cloud data and optional feed URLs are held in RAM for up to 24 hours; disconnect removes the workspace. Redeploys clear all workspaces. Workspace tokens are held in the webpage's memory and aren't shared with the extension. Separate tabs have separate temporary workspaces. Not a production account/SSO system. No permanent database or AI planner in this release.
- No guessed deadline times. Missing dates remain in date review. Only visible calendar event IDs are queried, not arbitrary accounts. An unrecognized or empty calendar is treated conservatively as an unsuccessful refresh to avoid erasing existing records.
- Do not commit any real calendar data, login state, token, private feed URL or `.env`. Do not publish to the Chrome Web Store without reviewing privacy, UPM authorization and extension permissions.

## 6. Troubleshooting

| Symptom                                    | Action                                                                                                                                                                        |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Origin rejected / cannot open workspace    | Check exact PUBLIC_ORIGIN in Railway and redeploy.                                                                                                                            |
| Chrome connector not detected              | Download from the correct deployed site, load unpacked, then refresh; ensure extension enabled.                                                                               |
| Login opens but sync stalls                | Finish official login in the connector tab, return to StudySync; do not close the connector tab manually.                                                                     |
| UPM session expired                        | Click Sync now; official login may be required.                                                                                                                               |
| Account changed / verification unavailable | Disconnect StudySync and connect again. Use the correct UPM account.                                                                                                          |
| No events or unverified dates              | Try your own authorized calendar feed/file. The JavaScript port may require adjustments to PutraBLAST's live markup. Never send credentials or private tokens in screenshots. |

## 7. Tests

`python -m unittest discover -s tests -v` `node tests/test_extension.js` and `node tests/test_gcal.js`. The AI Planner tests mock the ILMU API; no key is needed. The JS tests simulate Chrome APIs and a Moodle calendar. They test timestamp lookup, minimized activity URLs, origin restriction, job isolation, account matching, expired sessions and tab cleanup. Actual extension browser integration and UPM login require testing on a student's device; the test environment blocked Chromium navigation. Railway deployment has not been executed by this project package.

## 8. Google Calendar link (UPM Google accounts only)

The **Connect UPM Google Calendar** button (under the sync buttons) links the student's UPM Google Calendar both ways:

- **Assignments → Google:** every assignment or lab that PutraBLAST shows as **Not yet submitted** becomes an event at its due time, with pop-up reminders **24 hours** and **1 hour** before. When a later sync shows it **Submitted**, StudySync deletes the event. If the due date changes, the event moves.
- **Attendance → Google:** every upcoming attendance session (the PutraBLAST attendance activity, or a calendar event titled attendance/kehadiran) becomes an event named `Attendance open · …` at the session start, with a pop-up **the moment it opens**, so the student can take attendance.
- **Google → StudySync:** the student's own Google Calendar events (Google Meet calls, meetings, holidays…) from last month to six months ahead appear in **purple** on the BlasDAR calendar, with *Join Google Meet* and *Open in Google Calendar* links. Events StudySync created itself are not shown twice. They stay in this browser between visits, until **Disconnect**.

Everything updates after each PutraBLAST sync and when the student clicks **Sync to Google now**.

- Only UPM Google accounts are accepted: the account's Workspace domain and email must be `upm.edu.my` or a subdomain such as `student.upm.edu.my`. Any other account is refused and its token revoked before anything is written.
- Everything runs in the student's browser. Google gives the page a token that lasts about an hour and stays in page memory; StudySync's server never sees it, nor any Google password or refresh token. After the hour, the student clicks **Reconnect Google Calendar**.
- StudySync only touches events it created (marked with a private `studysync` property). Assignments without a due time, past-due assignments or attendance sessions, and assignments with an unknown status are not added. Disconnecting removes the purple Google events from StudySync but leaves the events StudySync added in Google Calendar.

Setup (once, by whoever runs the server):

1. In the [Google Cloud Console](https://console.cloud.google.com/), create a project and enable **Google Calendar API** (APIs & Services → Library).
2. Open the **OAuth consent screen**. Choose **Internal** if the project belongs to UPM's Google Workspace, so only UPM accounts can sign in. Otherwise choose **External** and add each tester under *Test users*. Add the scopes `openid`, `email` and `https://www.googleapis.com/auth/calendar.events`.
3. Go to **Credentials → Create credentials → OAuth client ID → Web application**. Under **Authorized JavaScript origins**, add your Railway URL (for example `https://your-app.up.railway.app`) and, for local use, `http://localhost:8765`. No redirect URI is needed.
4. Set the variable `GOOGLE_CLIENT_ID` to the client ID (`…apps.googleusercontent.com`): in Railway under **Variables**, locally in `.env`. `GOOGLE_ALLOWED_DOMAINS` is optional, defaults to `upm.edu.my` and takes a comma-separated list. Locally, open StudySync at `http://localhost:8765`.

UPM's Workspace administrators can block third-party apps; if so, the Google sign-in window shows an "access blocked" message and needs their approval.

## 9. AI Planner (ILMU)

The **✦ AI Planner** button at the bottom right of the calendar opens a chat window on the same page. It first answers "which work should I complete first, and which is most important?" with three sections: *Do first*, *Important, plan ahead* and *This week*. The student can then ask follow-up questions. ↻ makes a fresh plan, and × or Esc closes the chat.

- It uses ILMU's Anthropic-compatible Messages API (`POST {ILMU_BASE_URL}/v1/messages`). The page talks only to StudySync. StudySync's server adds the work list and calls ILMU with the key, which never reaches the browser.
- **What is sent:** outstanding work only, meaning items not submitted, due in the future or overdue by up to 14 days. For each item: title, course, type, due time and status, plus the weekly class times when a timetable is loaded. Descriptions, links, names, emails and Google events are not sent. The chat lives only in the open tab.
- **Limits:** one question at a time and 30 messages an hour per page. Answers are capped at about 1,500 tokens.

**Assignment To-Do List** (below the calendar)
- Shows each PutraBLAST assignment, lab, project or presentation due from two weeks ago onwards. Each has its status: *Submitted*, *Not yet submitted*, *Overdue* or *Status unknown*. You can filter by All, Not yet submitted or Submitted, and a progress bar shows how much is submitted.
- **Start dates come from the AI Planner.** When the outstanding work changes, the page asks once (`POST /api/planner` with `{"mode": "schedule"}`) for a start date, a priority rank and a short reason for each item. StudySync keeps every start date between today and the due date. The plan is saved in the browser, so the AI isn't asked again until the assignments change; **✦ Re-plan start dates** asks again on demand. The chat receives the same start dates, so its advice matches the list.
- With nothing left to do, it shows **No assignments left**; with no assignments at all, it shows **No assignments**. There is no "add task" button: the list always follows PutraBLAST.

Set these variables in Railway under **Variables**, or locally in `.env`. Never commit the key.

```
ILMU_API_KEY=your-ilmu-key
ILMU_BASE_URL=https://api.ilmu.ai/anthropic   # optional, this is the default
ILMU_MODEL=ilmu-glm-5.3                       # optional, this is the default
```

These are the same values as `ANTHROPIC_API_KEY`, `ANTHROPIC_BASE_URL` and `ANTHROPIC_MODEL` in an ILMU Claude Code `settings.json`. To use the faster model, set `ILMU_MODEL=ilmu-mini-v3.3`.

## V11 upgrade

Replace the project files in your existing repository, redeploy, then download a new connector from the deployed login page. Remove the old extension or replace its extracted files and reload it. Version 1.1.0 or newer is required by the updated UI. Keep PUBLIC_ORIGIN unchanged.
