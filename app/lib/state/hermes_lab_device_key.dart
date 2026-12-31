import 'dart:convert';

import 'package:cryptography/cryptography.dart';

import '../secrets/secure_storage.dart';

String _wire(List<int> bytes) => base64Url.encode(bytes).replaceAll('=', '');

/// A test enrollment private key is local to this device's secure storage.
/// The lab host is enrolled with the public key and exact work session only.
class HermesLabDeviceKey {
  HermesLabDeviceKey(this._pair, this.publicKey);
  static const storageKey = 'zhiyao.hermes.readonly-lab.ed25519.v1';
  final SimpleKeyPair _pair;
  final String publicKey;

  /// Must be reached from a deliberate action in the local approval UI.
  static Future<HermesLabDeviceKey> open(AppSecureStorage storage) async {
    final signer = Ed25519();
    final raw = await storage.read(key: storageKey);
    final SimpleKeyPair pair;
    if (raw == null) {
      pair = await signer.newKeyPair();
      final seed = await pair.extractPrivateKeyBytes();
      await storage.write(key: storageKey, value: base64Url.encode(seed));
    } else {
      final seed = base64Url.decode(raw);
      if (seed.length != 32) throw const FormatException('Invalid device enrollment');
      pair = await signer.newKeyPairFromSeed(seed);
    }
    return HermesLabDeviceKey(pair, _wire((await pair.extractPublicKey()).bytes));
  }

  Future<String> sign(List<int> message) async => _wire((await Ed25519().sign(message, keyPair: _pair)).bytes);
}
