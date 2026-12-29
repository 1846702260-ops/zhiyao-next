// Private owner bundle asset. Public source contains a harmless text sentinel;
// only an owner's authorized personal build may replace it with a native ZIP.
// No private artwork or identity is embedded in the public repository.
import 'dart:io';

import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'pet_library.dart';
import 'pet_pack.dart';
import 'pet_pack_validator.dart';

const ownerDefaultPetAsset = 'assets/owner/default-pet.zip';
const ownerDefaultPetInstalledKey = 'pet.owner_default_installed';
final ownerDefaultPetBundleProvider = Provider<AssetBundle>((ref) => rootBundle);

Future<bool> _existingSheets(PetPack pack) async {
  final dir = pack.dir;
  if (dir == null || !isUserPet(pack.id)) return false;
  for (final sheet in pack.animations.values.map((a) => a.sheet).toSet()) {
    if (!await File('$dir/$sheet').exists()) return false;
  }
  return true;
}

/// Use existing native import, never overwrite a same-id pack. Marker prevents
/// reinstall after the owner removes the default. No marker for missing or
/// invalid assets: the ordinary public built-in remains available.
Future<String?> loadOwnerDefaultPet(
  AssetBundle bundle, PetLibrary library, SharedPreferences prefs,
) async {
  Directory? temporary;
  try {
    final asset = await bundle.load(ownerDefaultPetAsset);
    if (asset.lengthInBytes < 4 || asset.lengthInBytes > petArchiveByteCap ||
        asset.getUint32(0) != 0x504b0304) return null;
    final remembered = prefs.getString(ownerDefaultPetInstalledKey);
    temporary = await Directory.systemTemp.createTemp('dsh-owner-default-pet-');
    final zip = File('${temporary.path}/owner.zip');
    await zip.writeAsBytes(asset.buffer.asUint8List(asset.offsetInBytes, asset.lengthInBytes));
    final id = await library.installIfAbsent(zip, previouslyInstalled: remembered);
    final existing = await library.load(id);
    if (existing.id != id || !await _existingSheets(existing)) return null;
    if (remembered != id) await prefs.setString(ownerDefaultPetInstalledKey, id);
    return id;
  } catch (_) {
    // Optional asset is absent, invalid, removed, or storage is temporarily
    // unavailable. Stay on a real built-in; never mark a broken import installed.
    return null;
  } finally {
    try { await temporary?.delete(recursive: true); } on FileSystemException { /* OS temp cleanup */ }
  }
}
