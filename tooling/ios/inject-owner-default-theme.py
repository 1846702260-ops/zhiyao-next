#!/usr/bin/env python3
"""Privately personalize an unsigned IPA's pre-registered inert appearance assets.

Never use this tool on public CI or a signed IPA. The owner's archive is copied
verbatim; the app validates it using its existing ThemeLibrary/PetLibrary before use.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import runpy
import shutil
import stat
import tempfile
import zipfile

ASSET = 'assets/owner/default-theme.zip'
PLACEHOLDER = b'DSH_OWNER_DEFAULT_THEME_PLACEHOLDER_V1\n'
PET_ASSET = 'assets/owner/default-pet.zip'
PET_PLACEHOLDER = b'DSH_OWNER_DEFAULT_PET_PLACEHOLDER_V1\n'
PET_3D_ASSET = 'assets/owner/default-pet-3d.zip'
PET_3D_PLACEHOLDER = b'DSH_OWNER_DEFAULT_PET_3D_PLACEHOLDER_V1\n'
READY = b'DSH_OWNER_DEFAULT_THEME_READY_V1\n'
DUAL_READY = b'DSH_OWNER_DEFAULT_APPEARANCE_READY_V2\n'
TRIPLE_READY = b'DSH_OWNER_DEFAULT_APPEARANCE_READY_V3\n'
CAP = 64 * 1024 * 1024
CODEC = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'ohos/bundle-companion-pack.py'))


def digest(path):
    with open(path, 'rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


def entry_sha(archive, entry):
    with archive.open(entry) as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def names_safe(archive):
    names = set()
    for entry in archive.infolist():
        n = entry.filename
        path = PurePosixPath(n)
        require(n and not path.is_absolute() and '\\' not in n and
                '..' not in path.parts and ':' not in n and
                n.rstrip('/') == str(path), 'unsafe archive path')
        require(n.casefold() not in names, 'duplicate or aliased archive path')
        names.add(n.casefold())
        mode = (entry.external_attr >> 16) & 0xffff
        require(not stat.S_ISLNK(mode), 'archive symlink not accepted')
        require(not entry.flag_bits & 1, 'encrypted archive not accepted')
    return archive.namelist()


def theme_read(path, expected):
    require(path.stat().st_size <= CAP, 'theme archive too large')
    require(digest(path) == expected, 'theme SHA256 mismatch')
    with zipfile.ZipFile(path) as theme:
        names = names_safe(theme)
        require(len(names) <= 512 and sum(i.file_size for i in theme.infolist()) <= CAP,
                'theme expansion limit exceeded')
        manifests = [n for n in names if PurePosixPath(n).name == 'theme.json']
        require(len(manifests) == 1 and theme.getinfo(manifests[0]).file_size <= 1024 * 1024,
                'theme manifest missing or too large')
        require(theme.testzip() is None, 'theme CRC mismatch')
        manifest = json.loads(theme.read(manifests[0]))
        require(manifest.get('schema') == 1 and isinstance(manifest.get('id'), str) and
                isinstance(manifest.get('name'), str), 'unsupported theme manifest')
    data = path.read_bytes()
    require(hashlib.sha256(data).hexdigest() == expected, 'theme changed during validation')
    return data


def native_pet_id(pack_id):
    # Matches PetLibrary.userPetIdFor, including the user- alias.
    bare = pack_id.removeprefix('user-')
    if len(bare) <= 48 and re.fullmatch(r'[a-z0-9]+(?:-[a-z0-9]+)*', bare):
        return 'user-' + bare
    slug = re.sub('[^a-z0-9]+', '-', bare.lower()).strip('-')[:32].rstrip('-')
    return 'user-' + (slug or 'pet') + '-' + hashlib.sha256(pack_id.encode()).hexdigest()[:8]


def pet_read(path, expected):
    require(path.stat().st_size <= CAP and digest(path) == expected,
            'pet archive too large or SHA256 mismatch')
    with zipfile.ZipFile(path) as pet:
        names = names_safe(pet)
        require(len(names) <= 256 and sum(i.file_size for i in pet.infolist()) <= CAP,
                'pet expansion limit exceeded')
        manifests = [n for n in names if PurePosixPath(n).name in ('pack.json', 'pet.json')]
        require(len(manifests) == 1 and pet.getinfo(manifests[0]).file_size <= 262144,
                'pet manifest missing, ambiguous or too large')
        require(pet.testzip() is None, 'pet CRC mismatch')
        manifest = json.loads(pet.read(manifests[0]))
        require(isinstance(manifest, dict), 'pet manifest object required')
        prefix = manifests[0].removesuffix(PurePosixPath(manifests[0]).name)
        if PurePosixPath(manifests[0]).name == 'pack.json':
            animations = manifest.get('animations')
            require(manifest.get('schema') == 1 and isinstance(manifest.get('id'), str)
                    and isinstance(manifest.get('name'), str) and isinstance(animations, dict)
                    and animations, 'unsupported pet pack manifest')
            require(all(isinstance(a, dict) and isinstance(a.get('sheet'), str)
                        for a in animations.values()), 'invalid pet animation sheet')
            pack_id = manifest['id']
            require(bool(pack_id), 'pet id is empty')
            sheets = {a['sheet'] for a in animations.values()}
            require(len(sheets) <= 64 and all(n.lower().endswith('.png') for n in sheets),
                    'pet sheet count or format invalid')
        else:
            # Codex pet.json has separate version semantics; native library converts it.
            version = manifest.get('spriteVersionNumber', 1)
            require(type(version) is int and version in (1, 2), 'unsupported Codex pet manifest')
            sheet = manifest.get('spritesheetPath') or 'spritesheet.webp'
            require(isinstance(sheet, str) and sheet.lower().endswith(('.png', '.webp')),
                    'invalid Codex sprite sheet')
            sheets = {sheet}
            pack_id = manifest.get('id')
            pack_id = pack_id.strip() if isinstance(pack_id, str) else ''
        require(all(n and len(n) <= 120 and not n.startswith('.') and '/' not in n and
                    '\\' not in n and prefix + n in names for n in sheets), 'pet sheet missing or unsafe')
        sizes = [pet.getinfo(prefix + n).file_size for n in sheets]
        require(all(0 < size <= 8 * 1024 * 1024 for size in sizes)
                and sum(sizes) <= 48 * 1024 * 1024, 'pet sheet byte limit exceeded')
        if not pack_id:
            pack_id = 'codex-' + hashlib.sha256(pet.read(prefix + next(iter(sheets)))).hexdigest()[:16]
    data = path.read_bytes()
    require(hashlib.sha256(data).hexdigest() == expected, 'pet changed during validation')
    return data, native_pet_id(pack_id)


def verify_manifest(raw, keys):
    manifest, end = CODEC['decode'](raw)
    require(end == len(raw) and isinstance(manifest, dict), 'invalid AssetManifest.bin')
    for key in keys:
        require(isinstance(manifest.get(key), list) and
                any(isinstance(entry, dict) and entry.get('asset') == key
                    for entry in manifest[key]), 'asset not registered in manifest')
    return manifest


def verify_public_assets(directory):
    for key, placeholder in ((ASSET, PLACEHOLDER), (PET_ASSET, PET_PLACEHOLDER), (PET_3D_ASSET, PET_3D_PLACEHOLDER)):
        require((directory / key).read_bytes() == placeholder, 'not exact public placeholder')
    verify_manifest((directory / 'AssetManifest.bin').read_bytes(), (ASSET, PET_ASSET, PET_3D_ASSET))


def inject(source, theme, output, source_sha, theme_sha, *, pet=None, pet_sha=None, pet_3d=None, pet_3d_sha=None):
    require((theme is None) == (theme_sha is None) and (pet is None) == (pet_sha is None)
            and (pet_3d is None) == (pet_3d_sha is None),
            'supply each ZIP with its expected SHA256')
    require(theme is not None or pet is not None or pet_3d is not None, 'at least one private ZIP required')
    require(all(p.resolve() != output.resolve() for p in (source, theme, pet, pet_3d) if p is not None)
            and not output.exists(), 'output must be a new private file')
    require(digest(source) == source_sha, 'source IPA SHA256 mismatch')
    data = {}
    if theme is not None:
        data[ASSET] = theme_read(theme, theme_sha)
    pet_id = None
    if pet is not None:
        data[PET_ASSET], pet_id = pet_read(pet, pet_sha)
    if pet_3d is not None:
        data[PET_3D_ASSET], pet_3d_id = pet_read(pet_3d, pet_3d_sha)
        require(pet_id != pet_3d_id, 'pet archives use the same native id')
    fd, pending = tempfile.mkstemp(prefix='.private-ipa-', dir=output.parent)
    os.close(fd)
    try:
        with zipfile.ZipFile(source) as src:
            names = names_safe(src)
            suffix = '/Frameworks/App.framework/flutter_assets/' + ASSET
            assets = [n for n in names if n.startswith('Payload/') and n.endswith(suffix)]
            require(len(assets) == 1, 'expected exactly one registered theme asset')
            asset = assets[0]
            app = asset.split('/Frameworks/App.framework/')[0]
            require(PurePosixPath(app).parts[0] == 'Payload' and
                    len(PurePosixPath(app).parts) == 2 and app.endswith('.app'),
                    'unexpected app bundle path')
            framework = app + '/Frameworks/App.framework'
            for root in (app, framework):
                require(not any(n.startswith(root + '/_CodeSignature/') or
                                n == root + '/embedded.mobileprovision' for n in names),
                        'signed app/framework; refuse mutation')
            marker = framework + '/owner-default-theme.ready'
            require(marker in names, 'ownerThemeSlot=unavailable; use manual import')
            readiness = src.read(marker)
            require(readiness in (READY, DUAL_READY, TRIPLE_READY),
                    'ownerThemeSlot=unavailable; use manual import')
            prefix = asset.removesuffix(ASSET)
            raw = src.read(prefix + 'AssetManifest.bin')
            manifest = verify_manifest(raw, (ASSET,))
            # Existing theme-only unsigned archives remain usable by their original CLI.
            # A new two-slot archive may never omit either exact unused slot.
            has_pet = readiness in (DUAL_READY, TRIPLE_READY) or prefix + PET_ASSET in names or PET_ASSET in manifest or pet is not None
            require(src.read(asset) == PLACEHOLDER, 'not the exact unused theme placeholder')
            if has_pet:
                require(prefix + PET_ASSET in names and src.read(prefix + PET_ASSET) == PET_PLACEHOLDER,
                        'not the exact unused pet placeholder')
                verify_manifest(raw, (ASSET, PET_ASSET))
            has_3d = readiness == TRIPLE_READY or prefix + PET_3D_ASSET in names or PET_3D_ASSET in manifest or pet_3d is not None
            if has_3d:
                require(readiness == TRIPLE_READY, '3D pet requires verified V3 source')
                require(prefix + PET_3D_ASSET in names and src.read(prefix + PET_3D_ASSET) == PET_3D_PLACEHOLDER,
                        'not the exact unused 3D pet placeholder')
                verify_manifest(raw, (ASSET, PET_ASSET, PET_3D_ASSET))
            replacements = {prefix + key: value for key, value in data.items()}
            with zipfile.ZipFile(pending, 'w') as dst:
                dst.comment = src.comment
                for entry in src.infolist():
                    if entry.filename in replacements:
                        dst.writestr(entry, replacements[entry.filename])
                    elif entry.is_dir():
                        dst.writestr(entry, b'')
                    else:
                        with src.open(entry) as reader, dst.open(entry, 'w', force_zip64=entry.file_size >= 2**31) as writer:
                            shutil.copyfileobj(reader, writer, 1024 * 1024)
        with zipfile.ZipFile(source) as original, zipfile.ZipFile(pending) as dst:
            require(original.namelist() == dst.namelist() and original.comment == dst.comment,
                    'output archive layout changed')
            require(dst.testzip() is None and
                    all(dst.read(key) == value for key, value in replacements.items()),
                    'output integrity failed')
            for before, after in zip(original.infolist(), dst.infolist()):
                if before.filename not in replacements:
                    require((before.CRC, before.file_size, before.external_attr, before.internal_attr,
                             before.create_system, before.compress_type, before.date_time, before.is_dir()) ==
                            (after.CRC, after.file_size, after.external_attr, after.internal_attr,
                             after.create_system, after.compress_type, after.date_time, after.is_dir()) and
                            entry_sha(original, before) == entry_sha(dst, after),
                            'unrelated archive content or metadata changed')
        require(digest(source) == source_sha, 'source IPA changed during injection')
        os.link(pending, output)
        receipt = {'sourceSha256': source_sha, 'privateIpaSha256': digest(output),
                   'changedEntries': len(replacements)}
        if theme is not None:
            receipt['themeSha256'] = theme_sha
        if pet is not None:
            receipt['petSha256'] = pet_sha
        if pet_3d is not None:
            receipt['pet3dSha256'] = pet_3d_sha
        print(json.dumps(receipt))
    finally:
        Path(pending).unlink(missing_ok=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--verify-public-assets-dir', type=Path)
    parser.add_argument('--source-ipa', type=Path)
    parser.add_argument('--theme-zip', type=Path)
    parser.add_argument('--output-ipa', type=Path)
    parser.add_argument('--source-sha256')
    parser.add_argument('--theme-sha256')
    parser.add_argument('--pet-zip', type=Path)
    parser.add_argument('--pet-sha256')
    parser.add_argument('--pet-3d-zip', type=Path)
    parser.add_argument('--pet-3d-sha256')
    args = parser.parse_args()
    if args.verify_public_assets_dir is not None:
        verify_public_assets(args.verify_public_assets_dir)
    else:
        if not (args.source_ipa and args.output_ipa and args.source_sha256):
            parser.error('source IPA, expected source SHA256 and output IPA are required')
        inject(args.source_ipa, args.theme_zip, args.output_ipa, args.source_sha256, args.theme_sha256,
               pet=args.pet_zip, pet_sha=args.pet_sha256, pet_3d=args.pet_3d_zip, pet_3d_sha=args.pet_3d_sha256)
