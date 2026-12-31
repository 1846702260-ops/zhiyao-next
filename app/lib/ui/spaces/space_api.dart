// Owner-scoped durable Space projections; no application documents, JS,
// cookies, or content persisted on-device. The host is the source of truth.
import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:dsh_client/dsh_client.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../state/connection_state.dart';
import '../../state/hosts_state.dart';

const spacesRoute = '/dsh-go/v1/zy/spaces';
final _spaceIdPattern = RegExp(r'^space-[a-f0-9]{32}$');
final _componentIdPattern = RegExp(r'^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$');
final _requestIdPattern = RegExp(r'^[A-Za-z0-9_-]{8,120}$');
bool validSpaceId(Object? id) => id is String && _spaceIdPattern.hasMatch(id);
bool _componentId(Object? id) =>
    id is String && _componentIdPattern.hasMatch(id) && !const {'constructor', 'prototype', '__proto__'}.contains(id);
bool _validRequestId(Object? id) => id is String && _requestIdPattern.hasMatch(id);

String _text(Object? raw, {int max = 8000, bool empty = false}) {
  if (raw is! String || raw.length > max || (!empty && raw.trim().isEmpty)) {
    throw const FormatException('invalid Space text');
  }
  return raw;
}

String _id(Object? raw) {
  if (!_componentId(raw)) throw const FormatException('invalid Space component id');
  return raw as String;
}

int _revision(Object? raw) {
  if (raw is! int || raw < 0) throw const FormatException('invalid Space revision');
  return raw;
}

bool _bool(Object? raw) {
  if (raw is! bool) throw const FormatException('invalid Space flag');
  return raw;
}

Map<String, dynamic> _map(Object? raw) {
  if (raw is! Map<String, dynamic>) throw const FormatException('invalid Space object');
  return raw;
}

List<dynamic> _list(Object? raw, int maximum) {
  if (raw is! List || raw.length > maximum) throw const FormatException('invalid Space list');
  return raw;
}

void _unique(Iterable<String> ids) {
  final seen = <String>{};
  if (ids.any((id) => !seen.add(id))) throw const FormatException('duplicate Space id');
}

num _number(Object? raw) {
  if (raw is! num || !raw.isFinite) throw const FormatException('invalid Space number');
  return raw;
}

class SpacePermissions {
  const SpacePermissions({required this.chatEdit, required this.workEdit, required this.refreshEnabled});
  final bool chatEdit, workEdit, refreshEnabled;

  factory SpacePermissions.decode(Object? raw) {
    final map = _map(raw);
    return SpacePermissions(
      chatEdit: _bool(map['chatEdit']),
      workEdit: _bool(map['workEdit']),
      refreshEnabled: _bool(map['refreshEnabled']),
    );
  }
  Map<String, bool> toJson() => {'chatEdit': chatEdit, 'workEdit': workEdit, 'refreshEnabled': refreshEnabled};
}

class SpaceItem {
  const SpaceItem(this.id, this.text, this.checked);
  final String id, text;
  final bool checked;
  factory SpaceItem.decode(Object? raw) {
    final map = _map(raw);
    return SpaceItem(_id(map['id']), _text(map['text']), _bool(map['checked']));
  }
  Map<String, Object?> toJson() => {'id': id, 'text': text, 'checked': checked};
}

class SpaceColumn {
  const SpaceColumn(this.id, this.label);
  final String id, label;
  factory SpaceColumn.decode(Object? raw) {
    final map = _map(raw);
    return SpaceColumn(_id(map['id']), _text(map['label'], max: 200));
  }
  Map<String, Object?> toJson() => {'id': id, 'label': label};
}

class SpaceRow {
  const SpaceRow(this.id, this.values);
  final String id;
  final Map<String, String> values;
  factory SpaceRow.decode(Object? raw, Set<String> columnIds) {
    final map = _map(raw), values = _map(map['values']);
    if (values.keys.any((key) => !columnIds.contains(key))) {
      throw const FormatException('unexpected Space column');
    }
    return SpaceRow(
      _id(map['id']),
      Map.unmodifiable(values.map((key, value) => MapEntry(key, _text(value, empty: true)))),
    );
  }
  Map<String, Object?> toJson() => {'id': id, 'values': values};
}

class SpacePoint {
  const SpacePoint(this.label, this.value);
  final String label;
  final num value;
  factory SpacePoint.decode(Object? raw) {
    final map = _map(raw);
    return SpacePoint(_text(map['label'], max: 200), _number(map['value']));
  }
  Map<String, Object?> toJson() => {'label': label, 'value': value};
}

enum SpaceBlockType { text, checklist, table, metric, chart }

class SpaceBlock {
  const SpaceBlock({
    required this.id,
    required this.type,
    required this.title,
    this.text,
    this.items = const [],
    this.columns = const [],
    this.rows = const [],
    this.value,
    this.unit,
    this.points = const [],
  });
  final String id, title;
  final SpaceBlockType type;
  final String? text, unit;
  final List<SpaceItem> items;
  final List<SpaceColumn> columns;
  final List<SpaceRow> rows;
  final num? value;
  final List<SpacePoint> points;

  factory SpaceBlock.decode(Object? raw) {
    final map = _map(raw);
    final id = _id(map['id']), title = _text(map['title'], max: 200, empty: true);
    final type = SpaceBlockType.values.byName(_text(map['type'], max: 20));
    switch (type) {
      case SpaceBlockType.text:
        return SpaceBlock(id: id, type: type, title: title, text: _text(map['text'], empty: true));
      case SpaceBlockType.checklist:
        final items = _list(map['items'], 200).map(SpaceItem.decode).toList(growable: false);
        _unique(items.map((e) => e.id));
        return SpaceBlock(id: id, type: type, title: title, items: List.unmodifiable(items));
      case SpaceBlockType.table:
        final columns = _list(map['columns'], 20).map(SpaceColumn.decode).toList(growable: false);
        _unique(columns.map((e) => e.id));
        if (columns.isEmpty) throw const FormatException('Space table has no columns');
        final ids = columns.map((e) => e.id).toSet();
        final rows = _list(map['rows'], 200).map((e) => SpaceRow.decode(e, ids)).toList(growable: false);
        _unique(rows.map((e) => e.id));
        return SpaceBlock(
          id: id,
          type: type,
          title: title,
          columns: List.unmodifiable(columns),
          rows: List.unmodifiable(rows),
        );
      case SpaceBlockType.metric:
        return SpaceBlock(
          id: id,
          type: type,
          title: title,
          value: _number(map['value']),
          unit: map['unit'] == null ? null : _text(map['unit'], max: 80, empty: true),
        );
      case SpaceBlockType.chart:
        final points = _list(map['points'], 200).map(SpacePoint.decode).toList(growable: false);
        return SpaceBlock(
          id: id,
          type: type,
          title: title,
          points: List.unmodifiable(points),
          unit: map['unit'] == null ? null : _text(map['unit'], max: 80, empty: true),
        );
    }
  }

  Map<String, Object?> toJson() => {
    'id': id,
    'title': title,
    'type': type.name,
    if (type == SpaceBlockType.text) 'text': text,
    if (type == SpaceBlockType.checklist) 'items': items.map((e) => e.toJson()).toList(),
    if (type == SpaceBlockType.table) ...{
      'columns': columns.map((e) => e.toJson()).toList(),
      'rows': rows.map((e) => e.toJson()).toList(),
    },
    if (type == SpaceBlockType.metric) 'value': value,
    if (type == SpaceBlockType.chart) 'points': points.map((e) => e.toJson()).toList(),
    if (unit != null && type == SpaceBlockType.metric) 'unit': unit,
  };
}

class SpaceLink {
  const SpaceLink(this.kind, this.id, this.resolved, this.title, {this.status, this.updatedAt});
  final String kind, id;
  final bool resolved;
  final String? title, status;
  final DateTime? updatedAt;
  factory SpaceLink.decode(Object? raw) {
    final m = _map(raw), kind = m['kind'];
    if (!const ['feed', 'idea', 'goal'].contains(kind)) throw const FormatException('invalid native Space link');
    return SpaceLink(
      kind as String,
      _id(m['id']),
      _bool(m['resolved']),
      m['title'] == null ? null : _text(m['title'], max: 200, empty: true),
      status: m['status'] is String ? _text(m['status'], max: 100, empty: true) : null,
      updatedAt: spaceTime(m['updatedAt']),
    );
  }
}

class OwnerSpace {
  const OwnerSpace({
    required this.id,
    required this.title,
    required this.description,
    required this.revision,
    required this.viewVersion,
    required this.dataRevision,
    required this.archived,
    required this.pinned,
    required this.order,
    required this.permissions,
    required this.blocks,
    this.createdAt,
    this.updatedAt,
    this.refresh,
    this.activeWorkGrants = 0,
    this.links = const [],
    this.lastUpdate,
    this.app,
  });
  final String id, title, description;
  final int revision, viewVersion, dataRevision, order;
  final bool archived, pinned;
  final DateTime? createdAt, updatedAt;
  final SpacePermissions permissions;
  final List<SpaceBlock> blocks;
  final Map<String, dynamic>? refresh;
  final int activeWorkGrants;
  final List<SpaceLink> links;
  final Map<String, dynamic>? lastUpdate;
  final Map<String, dynamic>? app;

  factory OwnerSpace.decode(Object? raw) {
    final map = _map(raw);
    final status = map['status'];
    if (!validSpaceId(map['id'])) throw const FormatException('invalid host Space id');
    if (status != 'active' && status != 'archived') throw const FormatException('invalid Space status');
    final blocks = _list(map['blocks'], 100).map(SpaceBlock.decode).toList(growable: false);
    _unique(blocks.map((e) => e.id));
    return OwnerSpace(
      id: map['id'] as String,
      title: _text(map['title'], max: 200),
      description: _text(map['description'], empty: true),
      revision: _revision(map['revision']),
      viewVersion: _revision(map['viewVersion']),
      dataRevision: _revision(map['dataRevision']),
      archived: status == 'archived',
      pinned: _bool(map['pinned']),
      order: _revision(map['order']),
      createdAt: spaceTime(map['createdAt']),
      updatedAt: spaceTime(map['updatedAt']),
      permissions: SpacePermissions.decode(map['permissions']),
      blocks: List.unmodifiable(blocks),
      links: map['links'] == null ? const [] : List.unmodifiable(_list(map['links'], 20).map(SpaceLink.decode)),
      lastUpdate: map['lastUpdate'] == null ? null : Map.unmodifiable(_map(map['lastUpdate'])),
      activeWorkGrants: map['activeWorkGrants'] == null ? 0 : _revision(map['activeWorkGrants']),
      refresh: map['refresh'] == null ? null : Map.unmodifiable(_map(map['refresh'])),
      app: map['app'] == null ? null : Map.unmodifiable(_map(map['app'])),
    );
  }
}

DateTime? spaceTime(Object? value) {
  try {
    if (value is int) return DateTime.fromMillisecondsSinceEpoch(value).toLocal();
    if (value is String) return DateTime.tryParse(value)?.toLocal();
  } catch (_) {}
  return null;
}

class SpaceVersion {
  const SpaceVersion({
    required this.revision,
    required this.dataRevision,
    required this.viewVersion,
    required this.title,
    this.updatedAt,
    this.summary,
  });
  final int revision, dataRevision, viewVersion;
  final String title;
  final DateTime? updatedAt;
  final String? summary;
  factory SpaceVersion.decode(Object? raw) {
    final m = _map(raw);
    return SpaceVersion(
      revision: _revision(m['revision']),
      dataRevision: _revision(m['dataRevision']),
      viewVersion: _revision(m['viewVersion']),
      title: _text(m['title'], max: 200),
      updatedAt: spaceTime(m['updatedAt']),
      summary: m['summary'] is String ? _text(m['summary'], empty: true) : null,
    );
  }
}

class SpaceException implements Exception {
  const SpaceException(this.code, {this.status});
  final String code;
  final int? status;
  bool get conflict => status == 409;
  bool get unsupported => status == 404 && (code == 'route-not-found' || code == 'zy/route-not-found');
  bool get missing => status == 404 && !unsupported;
}

// Owner writes always receive a random, opaque idempotency request identifier;
// no Chat/session text is used. Caller keeps it until the result is resolved.
String newSpaceRequestId() {
  final random = Random.secure();
  return 'sp-${List.generate(16, (_) => random.nextInt(256).toRadixString(16).padLeft(2, '0')).join()}';
}

class SpacesApi {
  const SpacesApi(this.client);
  final DshClient? client;

  DshConnection _connection() {
    final c = client;
    if (c == null || !c.canReachDshGo) throw const SpaceException('not-connected');
    final connection = c.connection;
    if (!connection.hasCookie ||
        (!const ['127.0.0.1', '::1'].contains(connection.baseUri.host) && connection.baseUri.scheme != 'https')) {
      throw const SpaceException('owner-required');
    }
    return connection;
  }

  Map<String, dynamic> _decode(DshHttpResponse response) {
    Map<String, dynamic>? map;
    try {
      map = _map(jsonDecode(response.text));
    } catch (_) {}
    if (response.statusCode == 200 || response.statusCode == 201) {
      if (map == null || map['v'] != 1 || map['ok'] != true) throw const FormatException('invalid Space response');
      return map;
    }
    final err = map?['error'];
    throw SpaceException(
      err is Map && err['code'] is String ? err['code'] as String : 'http-${response.statusCode}',
      status: response.statusCode,
    );
  }

  Future<List<OwnerSpace>> list() async {
    final data = _decode(await _connection().getOwnerSpaces());
    final rows = _list(data['spaces'], 200).map(OwnerSpace.decode).toList();
    _unique(rows.map((e) => e.id));
    rows.sort((a, b) {
      if (a.archived != b.archived) return a.archived ? 1 : -1;
      if (a.pinned != b.pinned) return a.pinned ? -1 : 1;
      final order = a.order.compareTo(b.order);
      return order != 0 ? order : a.id.compareTo(b.id);
    });
    return List.unmodifiable(rows);
  }

  Future<OwnerSpace> read(String id) async {
    if (!validSpaceId(id)) throw const FormatException('invalid Space id');
    final result = OwnerSpace.decode(_decode(await _connection().getOwnerSpaces(spaceId: id))['space']);
    if (result.id != id) throw const FormatException('mismatched Space readback');
    return result;
  }

  Future<List<SpaceVersion>> versions(String id) async {
    if (!validSpaceId(id)) throw const FormatException('invalid Space id');
    final data = _decode(await _connection().getOwnerSpaceVersions(id));
    final versions = _list(data['versions'], 200).map(SpaceVersion.decode).toList();
    if (versions.map((e) => e.revision).toSet().length != versions.length)
      throw const FormatException('duplicate Space versions');
    versions.sort((a, b) => b.revision.compareTo(a.revision));
    return List.unmodifiable(versions);
  }

  Future<OwnerSpace> export(String id) async {
    final data = _decode(await _connection().exportOwnerSpace(id));
    if (data['format'] != 'zy-space-export/1') throw const FormatException('invalid Space export format');
    final space = OwnerSpace.decode(data['space']);
    if (space.id != id) throw const FormatException('mismatched Space export');
    return space;
  }

  Future<Map<String, dynamic>> exportRich(String id) async {
    if (!validSpaceId(id)) throw const FormatException('invalid Space id');
    final data = _decode(await _connection().exportOwnerSpace(id));
    if (data['format'] != 'zy-space-export/1' || OwnerSpace.decode(data['space']).id != id)
      throw const FormatException('invalid rich Space export');
    return data;
  }

  Future<Map<String, dynamic>> readRich(String id) async {
    if (!validSpaceId(id)) throw const FormatException('invalid Space id');
    final data = _decode(await _connection().getOwnerRichSpace(id));
    if (OwnerSpace.decode(data['space']).id != id) throw const FormatException('mismatched rich Space readback');
    return data;
  }

  Future<Map<String, dynamic>> actionRich(String id, Map<String, Object?> payload) async {
    if (!validSpaceId(id) || !_validRequestId(payload['requestId']))
      throw const FormatException('invalid rich Space write');
    final data = _decode(await _connection().postOwnerRichSpaceAction(id, payload));
    if (OwnerSpace.decode(data['space']).id != id) throw const FormatException('mismatched rich Space writeback');
    return data;
  }

  Future<OwnerSpace> action(Map<String, Object?> payload) async {
    if (!_validRequestId(payload['requestId'])) throw const FormatException('invalid Space request id');
    if (payload['spaceId'] != null && !validSpaceId(payload['spaceId']))
      throw const FormatException('invalid Space target');
    final result = OwnerSpace.decode(_decode(await _connection().postOwnerSpaceAction(payload))['space']);
    final id = payload['spaceId'];
    if (id != null && result.id != id) throw const FormatException('mismatched Space writeback');
    return result;
  }
}

// Identity changes on real reconnect/generation switch, not a cosmetic host
// rename. Invalidation retires every pending read and write display.
final spacesApiProvider = Provider<SpacesApi>((ref) {
  ref.watch(activeHostProvider);
  final c = ref.watch(activeConnectionProvider.select((value) => value.asData?.value?.client));
  if (c != null) {
    final generation = c.mux.generation;
    final sub = c.mux.generations.listen((next) {
      if (ref.mounted && !identical(next, generation)) ref.invalidateSelf();
    });
    ref.onDispose(() => unawaited(sub.cancel()));
  }
  return SpacesApi(c);
});
