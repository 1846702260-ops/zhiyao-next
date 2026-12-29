import importlib.util
import json
import pathlib
import os
import subprocess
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
        self.pet = self.folder / 'pet.zip'
        self.pet3d = self.folder / 'pet3d.zip'
        self.source = self.folder / 'source.ipa'
        self.output = self.folder / 'private.ipa'
        self.make_theme()
        with zipfile.ZipFile(self.pet,'w') as z:
            z.writestr('pack.json', json.dumps({'schema':1,'id':'test-pet','name':'Fixture','animations':{'idle':{'sheet':'sheet.png'}}}))
            z.writestr('sheet.png', b'fixture sheet; native image validation remains separate')
        self.make_3d()
        self.make_source()

    def make_3d(self, pet_id='test-pet-3d'):
        with zipfile.ZipFile(self.pet3d,'w') as z:
            z.writestr('pack.json', json.dumps({'schema':1,'id':pet_id,'name':'Fixture 3D','animations':{'idle':{'sheet':'sheet.png'}}}))
            z.writestr('sheet.png', b'fixture 3D sheet; native image validation remains separate')

    def tearDown(self):
        self.tmp.cleanup()

    def make_theme(self, bad=None):
        with zipfile.ZipFile(self.theme, 'w') as z:
            z.writestr('theme.json', json.dumps({'schema': 1, 'id': 'fixture', 'name': 'Fixture'}))
            if bad:
                z.writestr(bad, 'bad')

    def make_source(self, *, registered=True, signed=False, ready=True, placeholder=subject.PLACEHOLDER, pet_slot=False, pet_registered=True, pet_placeholder=subject.PET_PLACEHOLDER, triple=False, third_registered=True, third_placeholder=subject.PET_3D_PLACEHOLDER):
        manifest = {subject.ASSET: [{'asset': subject.ASSET}]} if registered else {}
        pet_slot = pet_slot or triple
        if triple and third_registered:
            manifest[subject.PET_3D_ASSET] = [{'asset': subject.PET_3D_ASSET}]
        if pet_slot and pet_registered:
            manifest[subject.PET_ASSET] = [{'asset': subject.PET_ASSET}]
        codec = subject.CODEC['encode'](manifest, bytearray())
        with zipfile.ZipFile(self.source, 'w') as z:
            z.writestr(assets + 'AssetManifest.bin', codec)
            z.writestr(assets + subject.ASSET, placeholder)
            if pet_slot:
                z.writestr(assets + subject.PET_ASSET, pet_placeholder)
            if triple:
                z.writestr(assets + subject.PET_3D_ASSET, third_placeholder)
            runner = zipfile.ZipInfo(root + 'Runner')
            runner.create_system = 3
            runner.external_attr = 0o100755 << 16
            z.writestr(runner, b'untouched executable fixture')
            if ready:
                z.writestr(root + 'Frameworks/App.framework/owner-default-theme.ready', subject.TRIPLE_READY if triple else subject.DUAL_READY if pet_slot else subject.READY)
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
            self.assertEqual(z.getinfo(root + 'Runner').external_attr >> 16, 0o100755)
        with self.assertRaises(ValueError):
            self.inject()

    def test_reject_unregistered_signed_non_placeholder_and_traversal(self):
        for opts in ({'registered': False}, {'signed': True}, {'ready': False}, {'placeholder': b'already-custom'}):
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

    def test_pet_only_both_and_legacy_theme_only(self):
        self.make_source(pet_slot=True)
        for theme in (None, self.theme):
            subject.inject(self.source, theme, self.output, subject.digest(self.source),
                           subject.digest(theme) if theme else None, pet=self.pet,
                           pet_sha=subject.digest(self.pet))
            with zipfile.ZipFile(self.output) as z:
                self.assertEqual(z.read(assets + subject.PET_ASSET), self.pet.read_bytes())
                self.assertEqual(z.read(assets + subject.ASSET),
                                 self.theme.read_bytes() if theme else subject.PLACEHOLDER)
            self.output.unlink()

    def test_pet_rejects_missing_slot_manifest_or_hash(self):
        for opts in ({}, {'pet_slot':True,'pet_registered':False},
                     {'pet_slot':True,'pet_placeholder':b'private'}):
            self.make_source(**opts)
            with self.assertRaises(ValueError):
                subject.inject(self.source, None, self.output, subject.digest(self.source),
                               None, pet=self.pet, pet_sha=subject.digest(self.pet))
            self.assertFalse(self.output.exists())
        self.make_source(pet_slot=True)
        with self.assertRaises(ValueError):
            subject.inject(self.source, None, self.output, subject.digest(self.source),
                           None, pet=self.pet, pet_sha='f'*64)



    def test_triple_v3_and_only_3d(self):
        self.make_source(triple=True)
        for all_three in (False, True):
            subject.inject(self.source, self.theme if all_three else None, self.output,
                           subject.digest(self.source), subject.digest(self.theme) if all_three else None,
                           pet=self.pet if all_three else None,
                           pet_sha=subject.digest(self.pet) if all_three else None,
                           pet_3d=self.pet3d, pet_3d_sha=subject.digest(self.pet3d))
            with zipfile.ZipFile(self.output) as z:
                self.assertEqual(z.read(assets + subject.PET_3D_ASSET), self.pet3d.read_bytes())
                self.assertEqual(z.read(assets + subject.PET_ASSET),
                                 self.pet.read_bytes() if all_three else subject.PET_PLACEHOLDER)
                self.assertEqual(z.read(assets + subject.ASSET),
                                 self.theme.read_bytes() if all_three else subject.PLACEHOLDER)
            self.output.unlink()

    def test_3d_requires_v3_and_all_verified_slots(self):
        for opts in ({}, {'pet_slot':True}, {'triple':True,'third_registered':False},
                     {'triple':True,'third_placeholder':b'private'}):
            self.make_source(**opts)
            with self.assertRaises(ValueError):
                subject.inject(self.source, None, self.output, subject.digest(self.source),
                               None, pet_3d=self.pet3d, pet_3d_sha=subject.digest(self.pet3d))
            self.assertFalse(self.output.exists())
        # Native aliases must not collide, even if source metadata strings differ.
        self.make_source(triple=True)
        self.make_3d('user-test-pet')
        with self.assertRaises(ValueError):
            subject.inject(self.source, None, self.output, subject.digest(self.source),
                           None, pet=self.pet, pet_sha=subject.digest(self.pet),
                           pet_3d=self.pet3d, pet_3d_sha=subject.digest(self.pet3d))
        self.assertFalse(self.output.exists())



class OptionalSlotTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.folder = pathlib.Path(self.tmp.name)
        self.app = self.folder / 'Payload' / 'Runner.app'
        self.aot = self.app / 'Frameworks' / 'App.framework'
        self.slot = self.aot / 'flutter_assets' / subject.ASSET
        self.slot.parent.mkdir(parents=True)
        self.slot.write_bytes(subject.PLACEHOLDER)
        self.pet_slot = self.aot / 'flutter_assets' / subject.PET_ASSET
        self.pet_slot.write_bytes(subject.PET_PLACEHOLDER)
        self.source_pet = self.folder / 'pet-source.zip'
        self.source_pet.write_bytes(subject.PET_PLACEHOLDER)
        self.pet_3d_slot = self.aot / 'flutter_assets' / subject.PET_3D_ASSET
        self.pet_3d_slot.write_bytes(subject.PET_3D_PLACEHOLDER)
        self.source_pet_3d = self.folder / 'pet-3d-source.zip'
        self.source_pet_3d.write_bytes(subject.PET_3D_PLACEHOLDER)
        self.source = self.folder / 'source.zip'
        self.source.write_bytes(subject.PLACEHOLDER)
        (self.app / 'Runner').write_text('unsigned')
        (self.aot / 'App').write_text('adhoc')
        (self.aot / '_CodeSignature').mkdir()
        (self.aot / '_CodeSignature/CodeResources').write_bytes(b'original')
        self.bin = self.folder / 'bin'
        self.bin.mkdir()
        self.mock('codesign', '''#!/bin/bash
path="${@: -1}"
if [ -d "$path" ]; then path="$path/App"; fi
if [ "$1" = --remove-signature ]; then
  echo unsigned > "$path"
  [ "${MOCK_REMOVE_FAIL:-0}" != 1 ] || exit 1
  exit 0
fi
read -r signature < "$path" || true
case "$signature" in
  unsigned) echo 'code object is not signed at all' >&2; exit 1 ;;
  adhoc) echo 'Signature=adhoc' >&2; exit 0 ;;
  developer) echo 'Authority=Apple Developer' >&2; exit 0 ;;
  *) echo 'unknown signature' >&2; exit 1 ;;
esac
''')
        self.mock('lipo', '''#!/bin/bash
if [ "${MOCK_ARCH_FAIL:-0}" = 1 ] && grep -qx unsigned "$2"; then echo x86_64; else echo arm64; fi
''')
        self.mock('otool', '#!/bin/bash\necho "$2:"; echo "unchanged links"\n')
        script = (pathlib.Path(__file__).resolve().parents[1] / 'check-archive.sh').read_text()
        self.helper = script.split('# BEGIN OWNER THEME SLOT', 1)[1].split('# END OWNER THEME SLOT', 1)[0]
        # The first line is a comment tail.
        self.helper = self.helper[self.helper.index('owner_theme_slot()'):]

    def mock(self, name, content):
        path = self.bin / name
        path.write_text(content)
        path.chmod(0o700)

    def tearDown(self):
        self.tmp.cleanup()

    def run_slot(self, **extra):
        env = dict(os.environ, PATH=str(self.bin) + os.pathsep + os.environ['PATH'], **extra)
        return subprocess.run(['bash', '-c', self.helper + '\nowner_theme_slot "$@"',
                               'fixture', str(self.app), str(self.source),
                               str(self.bin / 'codesign'), str(self.folder), str(self.source_pet), str(self.source_pet_3d)],
                              env=env, capture_output=True, text=True)

    def tree(self):
        return {str(f.relative_to(self.aot)): f.read_bytes()
                for f in self.aot.rglob('*') if f.is_file()}

    def test_success_replaces_only_framework_copy(self):
        self.assertEqual(self.run_slot().returncode, 0)
        self.assertEqual((self.aot / 'owner-default-theme.ready').read_bytes(), subject.TRIPLE_READY)
        self.assertEqual((self.aot / 'App').read_text().strip(), 'unsigned')
        self.assertFalse((self.aot / '_CodeSignature').exists())
        self.assertEqual(self.slot.read_bytes(), subject.PLACEHOLDER)

    def test_failed_removal_or_arch_check_retains_original(self):
        before = self.tree()
        for env in ({'MOCK_REMOVE_FAIL': '1'}, {'MOCK_ARCH_FAIL': '1'}):
            self.assertEqual(self.run_slot(**env).returncode, 1)
            self.assertEqual(self.tree(), before)
        (self.aot / 'App').write_text('developer')
        before = self.tree()
        self.assertEqual(self.run_slot().returncode, 1)
        self.assertEqual(self.tree(), before)

    def test_bad_placeholder_or_signed_runner_hard_fails(self):
        for path in (self.source, self.slot, self.source_pet, self.pet_slot, self.source_pet_3d, self.pet_3d_slot):
            path.write_bytes(b'private-data')
            before = self.tree()
            self.assertEqual(self.run_slot().returncode, 2)
            self.assertEqual(self.tree(), before)
            path.write_bytes(subject.PET_3D_PLACEHOLDER if path in (self.source_pet_3d,self.pet_3d_slot) else subject.PET_PLACEHOLDER if path in (self.source_pet,self.pet_slot) else subject.PLACEHOLDER)
        (self.app / 'Runner').write_text('developer')
        before = self.tree()
        self.assertEqual(self.run_slot().returncode, 2)
        self.assertEqual(self.tree(), before)


if __name__ == '__main__':
    unittest.main()
