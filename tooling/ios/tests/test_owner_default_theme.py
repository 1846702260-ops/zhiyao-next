import importlib.util
import json
import pathlib
import tempfile
import unittest
import zipfile

spec = importlib.util.spec_from_file_location(
    'inject_theme', pathlib.Path(__file__).resolve().parents[1] / 'inject-owner-default-theme.py')
subject = importlib.util.module_from_spec(spec)
spec.loader.exec_module(subject)
root = 'Payload/Runner.app/'
assets = root + 'Frameworks/App.framework/flutter_assets/'


class InjectionTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.folder = pathlib.Path(self.tmp.name)
        self.theme = self.folder / 'fixture.zip'
        self.source = self.folder / 'source.ipa'
        self.output = self.folder / 'private.ipa'
        self.make_theme()
        self.make_source()

    def tearDown(self):
        self.tmp.cleanup()

    def make_theme(self, bad=None):
        with zipfile.ZipFile(self.theme, 'w') as z:
            z.writestr('theme.json', json.dumps({'schema': 1, 'id': 'fixture', 'name': 'Fixture'}))
            if bad:
                z.writestr(bad, 'bad')

    def make_source(self, *, registered=True, signed=False, placeholder=subject.PLACEHOLDER):
        manifest = {subject.ASSET: [{'asset': subject.ASSET}]} if registered else {}
        codec = subject.CODEC['encode'](manifest, bytearray())
        with zipfile.ZipFile(self.source, 'w') as z:
            z.writestr(assets + 'AssetManifest.bin', codec)
            z.writestr(assets + subject.ASSET, placeholder)
            z.writestr(root + 'Runner', b'untouched executable fixture')
            if signed:
                z.writestr(root + '_CodeSignature/CodeResources', b'signature fixture')

    def inject(self):
        subject.inject(self.source, self.theme, self.output,
                       subject.digest(self.source), subject.digest(self.theme))

    def test_only_pre_registered_slot_changes_and_output_is_private(self):
        self.inject()
        self.assertEqual(self.output.stat().st_mode & 0o777, 0o600)
        with zipfile.ZipFile(self.output) as z:
            self.assertEqual(z.read(assets + subject.ASSET), self.theme.read_bytes())
            self.assertEqual(z.read(root + 'Runner'), b'untouched executable fixture')
        with self.assertRaises(ValueError):
            self.inject()

    def test_reject_unregistered_signed_non_placeholder_and_traversal(self):
        for opts in ({'registered': False}, {'signed': True}, {'placeholder': b'already-custom'}):
            self.make_source(**opts)
            with self.assertRaises(ValueError):
                self.inject()
            self.assertFalse(self.output.exists())
        self.make_source()
        self.make_theme('../outside')
        with self.assertRaises(ValueError):
            self.inject()
        self.assertFalse(self.output.exists())

    def test_reject_wrong_hash(self):
        with self.assertRaises(ValueError):
            subject.inject(self.source, self.theme, self.output, 'f' * 64, subject.digest(self.theme))


if __name__ == '__main__':
    unittest.main()
