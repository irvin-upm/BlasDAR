"""Google Calendar sync settings shared by the local and cloud servers.

Only the public OAuth client ID is served to the page. The page asks Google for
a short-lived access token in the student's browser; StudySync servers never see
that token, a Google password or a refresh token.
"""
import os
import re

CLIENT_ID = re.compile(r'[0-9A-Za-z._-]{1,200}\.apps\.googleusercontent\.com')
DOMAIN = re.compile(r'[a-z0-9-]+(\.[a-z0-9-]+)+')
GSI = 'https://accounts.google.com/gsi/'

# The page loads Google Identity Services and calls the Calendar API from the browser.
CSP = ("default-src 'self'; "
       f"script-src 'self' {GSI}client; "
       f"style-src 'self' {GSI}style; "
       f"connect-src 'self' https://www.googleapis.com https://oauth2.googleapis.com {GSI}; "
       f"frame-src {GSI}; "
       "frame-ancestors 'none'; base-uri 'none'; form-action 'none'")


def google_config():
    client_id = os.environ.get('GOOGLE_CLIENT_ID', '').strip()
    domains = [d.strip().lower() for d in os.environ.get('GOOGLE_ALLOWED_DOMAINS', 'upm.edu.my').split(',')]
    domains = [d for d in domains if DOMAIN.fullmatch(d)]
    return {'client_id': client_id if CLIENT_ID.fullmatch(client_id) else None,
            'domains': domains or ['upm.edu.my']}
