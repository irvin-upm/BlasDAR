from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright, TimeoutError as PlaywrightTimeout

BASE_URL = 'https://putrablastdk.upm.edu.my'
DASHBOARD_URL = BASE_URL + '/my/'
PROFILE_DIR = Path.home() / '.putrablast_connector' / 'browser_profile'


def is_dashboard(url):
    parsed = urlparse(str(url))
    return parsed.scheme == 'https' and parsed.hostname == 'putrablastdk.upm.edu.my' and parsed.path.rstrip('/') == '/my'


class ConnectionRequired(RuntimeError):
    reconnect_required = True


class PutraBlastAuth:
    """Local, dedicated browser profile; no password collection or cookie export."""
    def __init__(self, headless=False, fresh_profile=False):
        self.headless = headless
        self.fresh_profile = fresh_profile
        self.temp_profile = None
        self.playwright = self.context = self.page = None

    def __enter__(self):
        if self.fresh_profile:
            self.temp_profile = TemporaryDirectory(prefix="studysync-login-")
            profile = self.temp_profile.name
        else:
            PROFILE_DIR.mkdir(parents=True, exist_ok=True, mode=0o700)
            profile = str(PROFILE_DIR)
        self.playwright = sync_playwright().start()
        try:
            self.context = self.playwright.chromium.launch_persistent_context(
                profile, headless=self.headless,
                viewport={'width': 1280, 'height': 900}, accept_downloads=False)
            self.page = self.context.pages[0] if self.context.pages else self.context.new_page()
            return self
        except Exception:
            self.playwright.stop()
            if self.temp_profile:
                self.temp_profile.cleanup()
            raise

    def login(self, interactive=None):
        if interactive is None:
            interactive = not self.headless
        print('[AUTH] Checking existing PutraBLAST session...')
        self.page.goto(DASHBOARD_URL, wait_until='domcontentloaded', timeout=60000)
        if not is_dashboard(self.page.url):
            if not interactive:
                # A saved SSO session may complete a redirect shortly after DOM load.
                try:
                    self.page.wait_for_url(is_dashboard, timeout=8000, wait_until='domcontentloaded')
                except PlaywrightTimeout:
                    raise ConnectionRequired('Saved session unavailable; official UPM sign-in required.') from None
            else:
                self.page.bring_to_front()
                print('[AUTH] Sign in on the official UPM login page (password or QR, if available).')
                print('[AUTH] Credentials are entered only on the official university page.')
                try:
                    self.page.wait_for_url(is_dashboard, timeout=300000, wait_until='domcontentloaded')
                except PlaywrightTimeout:
                    raise ConnectionRequired('Dashboard not reached. Complete login and open /my/ in the same browser tab.') from None
        try:
            self.page.locator('a[href*="/login/logout.php"], body.loggedin .usermenu').first.wait_for(state='attached', timeout=15000)
        except PlaywrightTimeout:
            raise RuntimeError('Could not verify a signed-in Moodle dashboard. Authentication markers may differ on UPM.') from None
        print('[AUTH] Signed-in dashboard detected.')
        return self.page

    def minimize(self):
        """Minimize the same Chromium window without ending authentication."""
        if self.headless:
            return True
        cdp = None
        try:
            cdp = self.context.new_cdp_session(self.page)
            window = cdp.send('Browser.getWindowForTarget')
            cdp.send('Browser.setWindowBounds', {
                'windowId': window['windowId'], 'bounds': {'windowState': 'minimized'}})
            return True
        except Exception:
            print('[WINDOW] Could not minimize automatically; minimize the connector manually.', flush=True)
            return False
        finally:
            if cdp:
                try: cdp.detach()
                except Exception: pass

    def __exit__(self, *args):
        try:
            if self.context:
                self.context.close()
        finally:
            try:
                if self.playwright:
                    self.playwright.stop()
            finally:
                if self.temp_profile:
                    self.temp_profile.cleanup()
