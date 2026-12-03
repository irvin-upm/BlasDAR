# StudySync V8 — Fresh login, minimized connector

## Start on Windows
1. Stop the previous version with Ctrl+C, including any old connector browser.
2. Extract this ZIP. Install Python 3.10+ if needed, then run `setup_windows.bat` in the extracted project.
3. Run `run_windows.bat`. The site opens at http://127.0.0.1:8765/.
4. Click **Continue with UPM-ID** on the new login screen. Sign in directly on the official UPM page (password or QR, if offered).
5. The connector requests Chromium to minimize its window once the authenticated dashboard is verified. It stays running in the taskbar; do not close it. Your calendar opens after the import and its assembly-line reveal plays.
6. Click **Sync now** to test that the same live browser session is reused. Automatic sync runs every 60 minutes while the local Python server remains running and UPM authentication remains valid.

## New login behavior
Every full page opening or refresh starts a fresh StudySync view, stops previously scheduled sync, and requires new UPM sign-in before any calendar is displayed. A new sign-in uses a temporary dedicated browser profile, not V7's saved profile. The previous connector is closed when the next interactive sign-in begins. This is a single-user app: opening another tab invalidates the older tab. If a previous request is already running, the new view waits for it to finish; close an abandoned login window if necessary. Prior in-flight results cannot unlock a new view.

The university may expire a session, or its authentication provider may offer passwordless sign-in. StudySync does not control UPM's sign-in rules. If the session expires, click Reconnect. The calendar from a successful sync stays visible if a later automatic/manual refresh fails. Reopening the website intentionally hides old data until successful new sign-in.

## Window handling
V8 uses Chromium's DevTools window-minimization command, not a new headless context, so it preserves V7's live-session behavior. This is minimization rather than termination or true headless execution. If your Windows desktop does not honor the minimize command, minimize the connector manually, and leave it running. Only the official login window is meant to be in the foreground; subsequent syncs do not intentionally bring it forward.

## Features retained
- Full-width calendar, confirmed date extraction, course and assessment filters, activity details.
- SVG/CSS factory animation on sync and deadline insertion.
- Hourly and manual sync, pause, last/next sync status.
- Local JSON output in `data/events.json`, overwritten after each successful import; no need to copy old data into V8.
- Original CLI and optional calendar-feed importer still available (see README_CLI.md; CLI behavior is separate from V8).

## Privacy and deployment
No UPM passwords are collected, saved, or transmitted by StudySync. Temporary Chromium profiles hold authenticated session data locally while the connector runs and are cleaned up on normal closure. Academic records are stored locally in JSON; do not share them or commit them to GitHub. To remove local event data, stop the server and delete the `data` directory. A prior version's persistent profile is not used by V8's web connector. The server is loopback-only, not a public multi-user product. Obtain university authorization before scaling any automated access. AI planner remains outside this release. Google Calendar reminders: see README.md section 8.

## Local API
POST /api/open issues a new per-view token and resets the sign-in gate. GET /api/state, POST /api/connect, POST /api/sync and POST /api/pause require X-StudySync-View with the current token. POST requests additionally require matching local Origin and X-StudySync: 1. Old tokens cannot read calendar data. This is local single-user protection, not production authentication.

## Tests
`python -m unittest discover -s tests -v` and `node --check web/app.js`. Automated tests use mock authentication and calendar fixtures. Real UPM login and actual Windows window minimization must be tested on your PC. The optional iCalendar test requires the icalendar dependency.
