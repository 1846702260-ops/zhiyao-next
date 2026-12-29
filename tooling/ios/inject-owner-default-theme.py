#!/usr/bin/env python3
"""Privately personalize an unsigned IPA's pre-registered inert theme asset.

Never use this tool on public CI or a signed IPA. The owner's archive is copied
verbatim; the app validates it using its existing ThemeLibrary before use.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import runpy
import shutil
import stat
import tempfile
import zipfile

ASSET = 'assets/owner/default-theme.zip'
PLACEHOLDER = b'DSH_OWNER_DEFAULT_THEME_PLACEHOLDER_V1\n'
READY = b'DSH_OWNER_DEFAULT_THEME_READY_V1\n'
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


def inject(source, theme, output, source_sha, theme_sha):
    require(source.resolve() != output.resolve() and theme.resolve() != output.resolve() and
            not output.exists(), 'output must be a new private file')
    require(digest(source) == source_sha, 'source IPA SHA256 mismatch')
    data = theme_read(theme, theme_sha)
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
            require(marker in names and src.read(marker) == READY,
                    'ownerThemeSlot=unavailable; use manual theme import')
            prefix = asset.removesuffix(ASSET)
            require(src.read(asset) == PLACEHOLDER, 'not the exact unused placeholder')
            raw = src.read(prefix + 'AssetManifest.bin')
            manifest, end = CODEC['decode'](raw)
            require(end == len(raw) and isinstance(manifest, dict) and
                    isinstance(manifest.get(ASSET), list) and
                    any(isinstance(entry, dict) and entry.get('asset') == ASSET
                        for entry in manifest[ASSET]), 'asset not registered in manifest')
            with zipfile.ZipFile(pending, 'w') as dst:
                dst.comment = src.comment
                for entry in src.infolist():
                    if entry.filename == asset:
                        dst.writestr(entry, data)
                    elif entry.is_dir():
                        dst.writestr(entry, b'')
                    else:
                        with src.open(entry) as reader, dst.open(entry, 'w', force_zip64=entry.file_size >= 2**31) as writer:
                            shutil.copyfileobj(reader, writer, 1024 * 1024)
        with zipfile.ZipFile(source) as original, zipfile.ZipFile(pending) as dst:
            require(original.namelist() == dst.namelist() and original.comment == dst.comment,
                    'output archive layout changed')
            require(dst.testzip() is None and dst.read(asset) == data, 'output integrity failed')
            for before, after in zip(original.infolist(), dst.infolist()):
                if before.filename != asset:
                    require((before.CRC, before.file_size, before.external_attr, before.internal_attr,
                             before.create_system, before.compress_type, before.date_time, before.is_dir()) ==
                            (after.CRC, after.file_size, after.external_attr, after.internal_attr,
                             after.create_system, after.compress_type, after.date_time, after.is_dir()) and
                            entry_sha(original, before) == entry_sha(dst, after),
                            'unrelated archive content or metadata changed')
        require(digest(source) == source_sha, 'source IPA changed during injection')
        # Non-overwriting, same filesystem, exclusive private tmp-file.
        os.link(pending, output)
        print(json.dumps({'sourceSha256': source_sha, 'themeSha256': theme_sha,
                          'privateIpaSha256': digest(output), 'changedEntries': 1}))
    finally:
        Path(pending).unlink(missing_ok=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source-ipa', required=True, type=Path)
    parser.add_argument('--theme-zip', required=True, type=Path)
    parser.add_argument('--output-ipa', required=True, type=Path)
    parser.add_argument('--source-sha256', required=True)
    parser.add_argument('--theme-sha256', required=True)
    args = parser.parse_args()
    inject(args.source_ipa, args.theme_zip, args.output_ipa, args.source_sha256, args.theme_sha256)
