import 'dart:convert';
import 'dart:math';

import 'package:http/http.dart' as http;

import '../secrets/secure_storage.dart';
import 'private_memory.dart';

class DeviceRevoked implements Exception {}

class DeviceDenied implements Exception {}

class DeviceSync {
  DeviceSync({this.storage = const AppSecureStorage()});
  final AppSecureStorage storage;
  static const storageKey = 'zhiyao.private.pocketbase.device.v1';
  MemoryMap? _session;
  String? get origin => _session?['origin'];
  bool get prefs => _session?['prefs'] == true;
  bool get notes => _session?['notes'] == true;
  String? get lastSync => _session?['last'];
  bool get pending => _session?['pending'] == true;
  final records = <String, MemoryMap>{};
  int _cursor = 0;

  Future<void> restore() async {
    final raw = await storage.read(key: storageKey);
    _session = raw == null ? null : jsonDecode(raw) as MemoryMap;
    _clear();
  }

  void _clear() {
    records.clear();
    _cursor = 0;
  }

  Future<void> logout() async {
    _session = null;
    _clear();
    await storage.delete(key: storageKey);
  }

  Future<void> _persist(MemoryMap session) async {
    await storage.write(key: storageKey, value: jsonEncode(session));
    _session = session;
  }

  Future<MemoryMap> _request(String path, {MemoryMap? body, String? server}) async {
    final base = Uri.parse(server ?? origin!);
    if (base.scheme != 'https' ||
        base.host.isEmpty ||
        base.userInfo.isNotEmpty ||
        base.hasQuery ||
        base.hasFragment ||
        (base.path.isNotEmpty && base.path != '/')) {
      throw const MemoryFailure(400);
    }
    final client = http.Client();
    try {
      final request = http.Request(body == null ? 'GET' : 'POST', base.resolve(path))..followRedirects = false;
      if (server == null) request.headers['Authorization'] = _session!['token'] as String;
      if (body != null) {
        request.headers['Content-Type'] = 'application/json';
        request.bodyBytes = utf8.encode(jsonEncode(body));
      }
      final response = await client.send(request).then(http.Response.fromStream).timeout(const Duration(seconds: 12));
      final status = response.statusCode;
      if (server == null && (status == 401 || status == 403)) {
        await logout();
        if (status == 403 &&
            path == '/api/zy/access' &&
            jsonDecode(utf8.decode(response.bodyBytes))['state'] == 'revoked') {
          throw DeviceRevoked();
        }
        throw MemoryFailure(status);
      }
      if (status != 200) throw MemoryFailure(status);
      return jsonDecode(utf8.decode(response.bodyBytes)) as MemoryMap;
    } finally {
      client.close();
    }
  }

  Future<void> login(String address, String identity, String password) async {
    final result = await _request(
      '/api/collections/endpoints/auth-with-password',
      server: address,
      body: {'identity': identity, 'password': password},
    );
    final token = result['token'] as String;
    if (token.isEmpty || result['record']?['role'] != 'device') throw DeviceDenied();
    _clear();
    await _persist({'origin': address, 'token': token, 'prefs': false, 'notes': false});
  }

  Future<void> scopes({required bool theme, required bool memory}) async {
    _clear();
    await _persist({..._session!, 'prefs': theme, 'notes': memory});
  }

  Future<void> _authorize() async {
    final access = await _request('/api/zy/access');
    if (access['state'] != 'authorized' || (prefs && access['prefs'] != true) || (notes && access['notes'] != true)) {
      _clear();
      throw DeviceDenied();
    }
  }

  Future<void> pull({bool full = false}) async {
    if (origin == null || (!prefs && !notes)) return;
    await _authorize();
    final next = full ? <String, MemoryMap>{} : {...records};
    var cursor = full ? 0 : _cursor;
    final scope = prefs && notes
        ? ''
        : prefs
        ? ' && slot="theme"'
        : ' && slot~"memo-%"';
    while (true) {
      final filter = Uri.encodeQueryComponent('seq>$cursor$scope');
      final page = await _request('/api/collections/items/records?filter=$filter&sort=seq&perPage=100');
      final rows = (page['items'] as List).cast<MemoryMap>();
      for (final row in rows) {
        final seq = row['seq'] as int;
        final slot = row['slot'] as String;
        if (seq <= cursor || !(slot == 'theme' ? prefs : notes && slot.startsWith('memo-'))) {
          throw const FormatException();
        }
        cursor = seq;
        if (row['removed'] == true) {
          next.remove(slot);
        } else {
          next[slot] = row;
        }
      }
      if (rows.length < 100) break;
    }
    await _authorize();
    records
      ..clear()
      ..addAll(next);
    _cursor = cursor;
    await _persist({..._session!, 'last': DateTime.now().toIso8601String()});
  }

  String _id() {
    final random = Random.secure();
    return List.generate(16, (_) => random.nextInt(256).toRadixString(16).padLeft(2, '0')).join();
  }

  Future<void> save(String value, {String? slot, bool remove = false}) async {
    if (origin == null || (slot == 'theme' ? !prefs : !notes) || pending) throw DeviceDenied();
    await _authorize();
    final key = slot ?? 'memo-${_id()}';
    final base = records[key]?['rev'] ?? 0;
    await _persist({..._session!, 'pending': true});
    try {
      final result = await _request(
        '/api/zy/save',
        body: {'key': key, 'value': value, 'base': base, 'op': _id(), 'removed': remove},
      );
      if (result['rev'] != base + 1 || result['cursor'] is! int) throw const FormatException();
    } on MemoryFailure catch (error) {
      if (error.status == 409) await acknowledge();
      rethrow;
    }
    await pull();
    await acknowledge();
  }

  Future<void> acknowledge() => _persist({..._session!, 'pending': false});
}
