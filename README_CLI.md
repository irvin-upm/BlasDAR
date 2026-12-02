# PutraBLAST Connector — hackathon prototype

Python 3.10+ local proof of concept for UPM's academic calendar. It opens the official PutraBLAST site and allows students to authenticate directly with UPM. It does not collect passwords, export session cookies, bypass SSO or provide official third-party UPM SSO. Only use your own authorized account and comply with UPM policies; obtain approval before deploying multi-user scraping.

## Windows quick start

1. Extract the entire ZIP into a folder.
2. Install Python 3.10+ from python.org if necessary.
3. Double-click `setup_windows.bat` (installs dependencies and Playwright Chromium).
4. Double-click `run_windows.bat`.
5. Complete login directly on the official UPM page. The connector waits for the dashboard, opens the calendar and writes `data/events.json`.
6. Run again to reuse the local browser profile while the session remains valid.

## Manual setup (Windows PowerShell)

```powershell
py -3 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe -m playwright install chromium
.\.venv\Scripts\python.exe main.py
```

On macOS/Linux use `python3 -m venv .venv` and `.venv/bin/python` instead.

## Automatic local synchronization

After a successful interactive run, use the same virtual environment:

```sh
python main.py --headless
python main.py --headless --watch 60
```

The watch command performs a sync immediately and repeats every 60 minutes while the process runs. It stops on failure; if the university session expires, reconnect using the interactive command. Do not run simultaneous processes against the same dedicated profile. If headless mode fails due to site behavior, run with the browser visible. There is no always-on cloud service in this package.

## Optional calendar feed (if enabled by UPM)

Open https://putrablastdk.upm.edu.my/calendar/view.php?view=month after login. Look for calendar export and generate a URL, selecting the relevant date range. Copy `.env.example` to `.env` and set `PUTRABLAST_CALENDAR_URL` locally. Never send this URL to others or commit it. The importer only accepts the official host and standard `/calendar/export_execute.php` path; actual UPM availability is unverified.

```sh
python main.py --source feed
python main.py --source feed --watch 60
```

## Output and integration

`data/events.json` is a snapshot of the selected source. Each record includes `id`, `title`, `course_id`, `course`, `assessment_type`, `phase`, `event_date`, `due_date`, `activity_url`, `description`, `source`, `last_synced_at` (and additional source-specific fields). Dates with times are normalized to Asia/Kuala_Lumpur. A date-only event remains date-only. No deadline is inferred from an opening date or unknown event phase. Classifications are heuristics, and missing dates remain null. Review uncertain events manually.

For your web app, use a per-user database and upsert by source + event ID. Compare snapshots to detect date changes; do not delete missing events automatically because the feed or calendar window may be limited. Sanitize imported descriptions before displaying them. Add the planner, notification system and Google Calendar integration separately. Never upload browser profiles or credentials to the backend. A true cloud service needs an authorized API or consent-based calendar connection; normal website login does not inherit UPM browser cookies.

## Troubleshooting / limitations

- Actual authenticated PutraBLAST pages could not be tested during development. Moodle routes and selectors are candidates, not guaranteed to match UPM's customized layout.
- If no event cards are found, the connector reports an error rather than overwriting the previous snapshot. Inspect the calendar markup locally or try the feed. The calendar could simply be empty.
- If login succeeds but the dashboard marker is not recognized, inspect the dashboard markup locally; do not share private HTML, cookies, or tokens.
- Calendar entries may not contain assignment submission status, instructions or all deadlines. The upcoming calendar is not a guarantee of complete semester coverage.
- The browser profile lives in your home directory under `.putrablast_connector/browser_profile`; it contains sensitive login state. Use a private OS account, protect it and remove it locally to reset the connection. Do not share it. Log out of UPM when appropriate.
- `examples/` contains synthetic fixtures, not actual student data. Use `python -m unittest discover -s tests -v` to run tests after installing dependencies.
