import argparse
import json
import sys
import time
from pathlib import Path
from datetime import datetime, timezone


def sync(args):
    if args.source == 'feed':
        from calendar_feed import fetch_feed
        events = fetch_feed()
    else:
        from auth import PutraBlastAuth
        from scraper import PutraBlastScraper
        with PutraBlastAuth(headless=args.headless) as auth:
            events = PutraBlastScraper(auth.login()).scrape_calendar()
    events.sort(key=lambda e: (e.get('event_date') is None, e.get('event_date') or '', e['id']))
    stamp = datetime.now(timezone.utc).isoformat()
    for event in events:
        event['last_synced_at'] = stamp
    out = Path(args.output)
    out.parent.mkdir(parents=True, exist_ok=True)
    temporary = out.with_suffix(out.suffix + '.tmp')
    temporary.write_text(json.dumps(events, ensure_ascii=False, indent=2), encoding='utf-8')
    temporary.replace(out)
    print(f'[SYNC] Saved {len(events)} events to {out}.')
    print(f'[SYNC] {sum(bool(e.get("due_date")) for e in events)} recognized deadlines; {sum(not e.get("event_date") for e in events)} events without machine-readable dates.')
    return events


def main():
    parser = argparse.ArgumentParser(description='Local authorized PutraBLAST calendar connector')
    parser.add_argument('--source', choices=['browser', 'feed'], default='browser')
    parser.add_argument('--headless', action='store_true', help='Browser only: reuse existing session without displaying Chromium')
    parser.add_argument('--output', default='data/events.json')
    parser.add_argument('--watch', type=int, metavar='MINUTES', help='Repeat locally while running; minimum 60 minutes')
    args = parser.parse_args()
    if args.watch is not None and args.watch < 60:
        parser.error('--watch must be at least 60 minutes; follow university policy and rate limits.')
    try:
        while True:
            sync(args)
            if not args.watch:
                return 0
            print(f'[SYNC] Next local check in {args.watch} minutes. Ctrl+C to stop.', flush=True)
            time.sleep(args.watch * 60)
    except KeyboardInterrupt:
        print('\nStopped.')
        return 0
    except (RuntimeError, ValueError) as exc:
        print(f'[ERROR] {exc}', file=sys.stderr)
    except Exception as exc:
        # Avoid logging URLs, tokens, cookies, HTML or account data from exceptions.
        print(f'[ERROR] {type(exc).__name__}. Check connectivity, installed dependencies and calendar layout.', file=sys.stderr)
    return 1


if __name__ == '__main__':
    sys.exit(main())
