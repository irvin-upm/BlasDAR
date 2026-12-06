import io
import json
import unittest
import zipfile
from unittest.mock import patch
import cloud

class ExtensionPackageTests(unittest.TestCase):
    def test_download_origin_bound(self):
        with patch('cloud.origins',return_value={'https://studysync-example.up.railway.app'}):
            data=cloud.connector_zip()
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            manifest=json.loads(z.read('chrome_extension/manifest.json'))
            self.assertEqual(manifest['manifest_version'],3)
            self.assertEqual(manifest['version'],'1.2.1')
            self.assertEqual(manifest['content_scripts'][0]['matches'],['https://studysync-example.up.railway.app/*'])
            self.assertEqual(manifest['host_permissions'],['https://putrablastdk.upm.edu.my/*','https://esmp.upm.edu.my/*'])
            self.assertNotIn('cookies',manifest['permissions'])
            self.assertIn('https://studysync-example.up.railway.app',z.read('chrome_extension/config.js').decode())
            self.assertIn('chrome_extension/scraper.js',z.namelist())
    def test_invalid_origin(self):
        with patch('cloud.origins',return_value={'https://${{RAILWAY_PUBLIC_DOMAIN}}','https://example.com/path'}):
            with self.assertRaises(ValueError):cloud.connector_zip()
