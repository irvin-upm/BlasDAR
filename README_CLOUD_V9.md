# StudySync V9 — Railway pilot

StudySync imports and displays academic events with an animated factory calendar. The original V8 local Playwright connector is preserved; **do not expose `webapp.py` publicly**. Railway runs the separate `cloud.py` entry point.

## Cloud connection (read before testing)
- This is a temporary, isolated calendar workspace, **not official UPM SSO**. It never asks for a UPM password or university browser cookies.
- In PutraBLAST, sign in on UPM's official site, open https://putrablastdk.upm.edu.my/calendar/export.php, choose all events and a suitable upcoming time range, and generate a private calendar URL if offered. Paste that URL into StudySync. The accepted URL must be HTTPS, on `putrablastdk.upm.edu.my`, path `/calendar/export_execute.php`, and contain an `authtoken` query parameter. Never share or commit a real URL.
- If the export URL is unavailable, import your own downloaded `.ics` file or the `data/events.json` produced by the existing local V8 connector. This is a snapshot and does **not** refresh automatically. `examples/sample_events.json` is synthetic demo data, not actual student data.
- Live feed availability and access from Railway have NOT been verified. Confirm UPM's policies and permission before connecting real accounts; use synthetic sample data until then.
- A subscription automatically refreshes hourly while the Railway instance is running and the session is valid. Failed sync preserves the calendar and pauses auto-sync. Manual successful sync resumes it.
- Session tokens are random, sent in a header, and isolated by workspace. Data and subscription links are RAM-only. Active workspaces expire after 24 hours; unused workspaces expire after 10 minutes. Disconnect deletes that workspace. Refresh/reopen creates a new workspace; the old workspace expires unless disconnected first. Restart/redeploy clears everything. No account system or durable database yet. Limit 100 sessions and four concurrent import workers; a small pilot, not audited production software.

## GitHub + Railway
1. Create an empty GitHub repository (private recommended initially). Extract this folder. Open Git Bash or CMD **inside PutraBlastConnector** (where Dockerfile is).
2. Review `git status`, never add `.env`, `data/`, browser profiles, private URLs or exported student data. If starting a new repo:

```bash
git init
git add .
git status
git commit -m "Prepare StudySync Railway calendar pilot"
git branch -M main
git remote add origin https://github.com/YOUR_USERNAME/YOUR_REPO.git
git push -u origin main
```

If you already have a team repo, clone it, copy the source files into it (do not overwrite `.git`), review changes and commit/push on the team's branch instead. Preserve your hackathon commit history. Do not force-push.

3. Open https://railway.com/ → New Project → Deploy from GitHub repo → select your repo and main branch. Allow GitHub access if prompted. Dockerfile and railway.toml configure the build and health check. If the repo contains the enclosing PutraBlastConnector folder, set the service Root Directory to `/PutraBlastConnector`; if Dockerfile is at repo root leave the default.
4. Service Settings → Networking/Public Networking → Generate Domain. Under Variables set `PUBLIC_ORIGIN` to your generated public origin, e.g. `https://YOUR-SERVICE.up.railway.app` (no path). Redeploy after changing variables. Railway supplies PORT. Keep a single replica and one Gunicorn worker: in-memory sessions cannot be shared between replicas. No volume needed for this temporary pilot. Disable server sleep if expecting periodic sync; Railway usage may incur charges.
5. Open the domain and import `examples/sample_events.json` for a safe demo. Test two separate browser windows; one workspace must not see the other's events. Next test a permitted real feed from your own account. Disconnect at the end.

## Local testing

```bash
python -m pip install -r requirements-cloud.txt
python cloud.py
```

Open http://127.0.0.1:8765/ (do not expose this development server publicly). For local V8 scraping, see `README_LOCAL_V8.md` and run `setup_windows.bat`, then `run_windows.bat` instead; both default to port 8765 so run one at a time.

```bash
python -m unittest discover -s tests -v
```

Cloud session isolation, URL validation, mock feed sync/failure and JSON import are tested. Real PutraBLAST calendar export, full browser rendering, Docker build and actual Railway deployment require verification. The iCalendar fixture test was skipped in the authoring environment because icalendar was unavailable; the Dockerfile installs it.

## Next steps before a production launch
Official UPM identity integration and read-only data access require UPM approval; use institutional SSO/API if offered. For persistent accounts, add real identity authentication, per-user encrypted calendar token storage, database authorization, retention/deletion controls and a durable scheduler. Do not store university passwords. AI planning and notifications are not included in this version. Google Calendar reminders: see README.md section 8.
