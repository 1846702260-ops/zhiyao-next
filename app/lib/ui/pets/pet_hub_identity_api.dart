import 'dart:convert';

import 'package:dsh_client/dsh_client.dart';

import 'pet_hub_data.dart';

const personaRoute = '/dsh-go/v1/zy/persona';
const curatedMemoryRoute = '/dsh-go/v1/zy/memory';
const memoryCategories = ['all', 'fact', 'preference', 'commitment'];
const durableMemoryCategories = [...memoryCategories, 'uncategorized'];
const _sourceStates = ['owner-confirmed', 'source-pending'];

/// One real owner Host. These are display projections of the existing native
/// persona and MemOS; the client never persists a second profile or memory.
class HubIdentityApi {
  HubIdentityApi(DshClient client) : _host = PetHubHost(client);
  final PetHubHost _host;

  Future<HubMap> _decode(DshHttpResponse result) async {
    HubMap body;
    try {
      body = hubMap(jsonDecode(utf8.decode(result.body)));
    } on FormatException {
      throw PetHubActionError('identity-http-${result.statusCode}');
    }
    if (result.statusCode != 200 || body['v'] != 1 || body['ok'] != true) {
      // Only known safe machine reason codes are exposed to the UI.
      final code = hubString(hubMap(body['error'])['code']);
      throw PetHubActionError(code ?? 'identity-http-${result.statusCode}');
    }
    return body;
  }

  Future<HubMap> _read(String route, {Map<String, String>? query}) async => _decode(
    await _host.connection.getBounded(
      route,
      query: query,
      maxBytes: 512 * 1024,
      autoUncompress: true,
      timeout: const Duration(seconds: 18),
    ),
  );

  Future<HubMap> _write(String route, HubMap body) async =>
      _decode(await _host.connection.postOwnerIdentityAction(route, body));

  Future<HubMap> profile() async => checkedProfile(hubMap((await _read(personaRoute))['profile']));

  Future<HubMap> saveProfile(HubMap body) async =>
      checkedProfile(hubMap((await _write(personaRoute, body))['profile']));

  Future<HubMap> memories({String category = 'all', String? cursor, bool durable = false, String query = ''}) async {
    if (!(durable ? durableMemoryCategories : memoryCategories).contains(category)) throw const FormatException('invalid memory category');
    final body = durable
        ? await _write(curatedMemoryRoute, {'action': 'list.durable', 'category': category, 'limit': 20, 'q': query, 'cursor': ?cursor})
        : await _read(curatedMemoryRoute, query: {'category': category, 'limit': '20', 'cursor': ?cursor});
    final result = hubMap(body['memory']);
    return checkedCuratedMemory(result, durable: durable);
  }

  Future<HubMap> durableDetail(String id) async {
    final m = hubMap((await _write(curatedMemoryRoute, {'action': 'list.durable', 'detailId': id}))['memory']);
    if (m['view'] != 'durable') throw const FormatException('invalid durable view');
    final entry = checkedMemoryEntry(hubMap(m['detail']), durable: true);
    if (entry['id'] != id) throw const FormatException('wrong memory identity');
    return entry;
  }

  Future<HubMap> memoryAction(HubMap body) async {
    final result = await _write(curatedMemoryRoute, body);
    if (result['verified'] != true) throw const PetHubActionError('not-verified');
    final id = body['id'];
    if (body['action'] == 'entry.forget' && result['deletedId'] != id) throw const PetHubActionError('not-verified');
    if (body['action'] == 'entry.update') {
      final entry = checkedMemoryEntry(hubMap(result['entry']), durable: true);
      if (result['replacedId'] != id || entry['text'] != body['text'] || entry['version'] == body['expectedVersion']) {
        throw const PetHubActionError('not-verified');
      }
    }
    return result;
  }
}

bool validHubRevision(Object? v) => (v is int && v >= 0) || (v is String && v.isNotEmpty && v.length <= 128);

HubMap? checkedAvatarRef(Object? raw) {
  if (raw == null) return null;
  final m = hubMap(raw);
  final id = hubString(m['id']);
  if (id == null ||
      !(m['kind'] == 'builtin' && const ['spark', 'spark-3d'].contains(id) ||
          m['kind'] == 'pet' && RegExp(r'^user-[a-zA-Z0-9_-]{1,100}$').hasMatch(id))) {
    throw const FormatException('invalid local avatar reference');
  }
  return {'kind': m['kind'], 'id': id};
}

HubMap checkedProfile(HubMap p) {
  final source = hubMap(p['source']), growth = hubMap(p['growth']);
  if (!validHubRevision(p['revision']) ||
      hubString(p['displayName']) == null ||
      p['soulMarkdown'] is! String ||
      !_sourceStates.contains(source['status']) ||
      !validHubRevision(source['version']) ||
      growth['enabled'] is! bool ||
      growth['proposals'] is! List ||
      growth['history'] is! List) {
    throw const FormatException('invalid persona source');
  }
  checkedAvatarRef(p['avatarRef']);
  return p;
}

HubMap checkedMemoryEntry(HubMap entry, {bool durable = false}) {
  if (hubString(entry['id']) == null ||
      !validHubRevision(entry['version']) ||
      !(durable ? durableMemoryCategories : memoryCategories).skip(1).contains(entry['category']) ||
      entry['text'] is! String ||
      entry['source'] is! Map) {
    throw const FormatException('invalid curated memory entry');
  }
  return entry;
}

HubMap checkedCuratedMemory(HubMap m, {bool durable = false}) {
  if (m['source'] != 'native-memos' || (durable && m['view'] != 'durable') ||
      m['entries'] is! List ||
      m['markdown'] is! String ||
      (m['nextCursor'] != null && hubString(m['nextCursor']) == null)) {
    throw const FormatException('invalid native memory view');
  }
  for (final row in m['entries'] as List) {
    checkedMemoryEntry(hubMap(row), durable: durable);
  }
  return m;
}

bool sameHubAvatar(Object? a, Object? b) {
  if (a == null || b == null) return a == b;
  final x = checkedAvatarRef(a), y = checkedAvatarRef(b);
  return x?['kind'] == y?['kind'] && x?['id'] == y?['id'];
}
