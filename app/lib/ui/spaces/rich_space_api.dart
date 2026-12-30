// Data authority remains the Host. Only this app's active data reaches the
// sandbox; source, credentials, other spaces and native authority do not.
import 'dart:convert';

import 'package:crypto/crypto.dart';

import 'space_api.dart';

final richId = RegExp(r'^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$');
bool validRichId(Object? v) =>
    v is String && richId.hasMatch(v) && !const {'__proto__', 'constructor', 'prototype'}.contains(v);
Map<String, Object?> richMap(Object? value) {
  if (value is! Map || value.keys.any((k) => k is! String)) throw const FormatException('invalid rich object');
  return Map<String, Object?>.from(value);
}

String _str(Object? v, {int max = 200}) {
  if (v is! String || v.length > max) throw const FormatException('invalid rich text');
  return v;
}

int _rev(Object? v) {
  if (v is! int || v < 0) throw const FormatException('invalid rich revision');
  return v;
}

bool _bool(Object? v) {
  if (v is! bool) throw const FormatException('invalid rich flag');
  return v;
}

List<Object?> _list(Object? v, int limit) {
  if (v is! List || v.length > limit) throw const FormatException('invalid rich list');
  return List<Object?>.from(v);
}

String _id(Object? v) {
  if (!validRichId(v)) throw const FormatException('invalid rich id');
  return v as String;
}

void _unique(List<String> ids) {
  if (ids.toSet().length != ids.length) throw const FormatException('duplicate rich id');
}

Object? richJson(Object? value, [int depth = 0]) {
  if (depth > 16) throw const FormatException('rich value too deep');
  if (value == null || value is bool || value is String && value.length <= 65536 || value is num && value.isFinite) {
    return value;
  }
  if (value is List && value.length <= 1024) return List.unmodifiable(value.map((x) => richJson(x, depth + 1)));
  if (value is Map && value.length <= 1024) {
    return Map.unmodifiable(
      value.map((k, x) {
        if (k is! String || k.length > 160 || const {'__proto__', 'constructor', 'prototype'}.contains(k)) {
          throw const FormatException('invalid rich key');
        }
        return MapEntry(k, richJson(x, depth + 1));
      }),
    );
  }
  throw const FormatException('invalid rich value');
}

class RichSpaceField {
  RichSpaceField(this.id, this.label, this.type, this.required, this.initial);
  final String id, label, type;
  final bool required;
  final Object? initial;
  factory RichSpaceField.decode(Object? value) {
    final m = richMap(value), type = _str(m['type']);
    if (!const {'string', 'number', 'boolean', 'date', 'json'}.contains(type))
      throw const FormatException('invalid rich field type');
    return RichSpaceField(_id(m['id']), _str(m['label']), type, _bool(m['required']), richJson(m['default']));
  }
  Object? checked(Object? value) {
    if (value == null) {
      if (required) throw const FormatException('required field');
      return null;
    }
    final ok = switch (type) {
      'string' => value is String && value.length <= 65536,
      'number' => value is num && value.isFinite,
      'boolean' => value is bool,
      'date' => value is String && value.length <= 40 && DateTime.tryParse(value) != null,
      'json' => true,
      _ => false,
    };
    if (!ok) throw const FormatException('invalid typed value');
    return richJson(value);
  }

  Map<String, Object?> toJson() => {
    'id': id,
    'label': label,
    'type': type,
    'required': required,
    if (initial != null) 'default': initial,
  };
}

class RichSpaceCollection {
  RichSpaceCollection(this.id, this.label, this.fields);
  final String id, label;
  final List<RichSpaceField> fields;
  factory RichSpaceCollection.decode(Object? value) {
    final m = richMap(value), fields = _list(m['fields'], 128).map(RichSpaceField.decode).toList();
    _unique(fields.map((x) => x.id).toList());
    return RichSpaceCollection(_id(m['id']), _str(m['label']), List.unmodifiable(fields));
  }
  Map<String, Object?> values(Object? raw) {
    final result = <String, Object?>{};
    for (final entry in richMap(raw).entries) {
      final field = fields.where((f) => f.id == entry.key).firstOrNull;
      if (field == null) throw const FormatException('unknown rich field');
      result[entry.key] = field.checked(entry.value);
    }
    return result;
  }

  Map<String, Object?> toJson() => {'id': id, 'label': label, 'fields': fields.map((x) => x.toJson()).toList()};
}

class RichSpaceRecord {
  RichSpaceRecord(this.id, this.values);
  final String id;
  final Map<String, Object?> values;
  factory RichSpaceRecord.decode(Object? value, RichSpaceCollection c) {
    final m = richMap(value);
    return RichSpaceRecord(_id(m['id']), Map.unmodifiable(c.values(m['values'])));
  }
  Map<String, Object?> toJson() => {'id': id, 'values': values};
}

class RichSpaceVersion {
  RichSpaceVersion(this.revision, this.hash, this.createdAt);
  final int revision;
  final String hash;
  final DateTime? createdAt;
  factory RichSpaceVersion.decode(Object? x) {
    final m = richMap(x);
    return RichSpaceVersion(_rev(m['appRevision']), _str(m['sourceHash'], max: 128), spaceTime(m['createdAt']));
  }
}

class RichSpaceApp {
  RichSpaceApp({
    required this.space,
    required this.appRevision,
    required this.dataRevision,
    required this.sourceHash,
    required this.source,
    required this.collections,
    required this.records,
    required this.runScripts,
    required this.interactiveWrite,
    required this.status,
    required this.versions,
    this.lastUpdate,
    this.deletedIds = const {},
    this.schemaRevision = 0,
    this.runtimeStatus,
    this.workPublish = false,
  });
  final OwnerSpace space;
  final int appRevision, dataRevision;
  final String sourceHash, source, status;
  final List<RichSpaceCollection> collections;
  final Map<String, List<RichSpaceRecord>> records;
  final bool runScripts, interactiveWrite, workPublish;
  final List<RichSpaceVersion> versions;
  final Object? lastUpdate, runtimeStatus;
  final Map<String, List<String>> deletedIds;
  final int schemaRevision;
  factory RichSpaceApp.decode(Map<String, dynamic> result) {
    final space = OwnerSpace.decode(result['space']), m = richMap(result['app']);
    if (m['spaceId'] != space.id) throw const FormatException('wrong rich Space id');
    final source = _str(m['source'], max: 256 * 1024), hash = _str(m['sourceHash'], max: 128);
    if (utf8.encode(source).length > 256 * 1024 || sha256.convert(utf8.encode(source)).toString() != hash) {
      throw const FormatException('rich source hash mismatch');
    }
    final collections = _list(richMap(m['schema'])['collections'], 64).map(RichSpaceCollection.decode).toList();
    _unique(collections.map((x) => x.id).toList());
    final wireRecords = richMap(m['records']), records = <String, List<RichSpaceRecord>>{};
    if (wireRecords.keys.any((k) => !collections.any((c) => c.id == k)))
      throw const FormatException('unknown record collection');
    for (final c in collections) {
      final rows = _list(wireRecords[c.id] ?? [], 2000).map((x) => RichSpaceRecord.decode(x, c)).toList();
      _unique(rows.map((r) => r.id).toList());
      records[c.id] = List.unmodifiable(rows);
    }
    final p = richMap(m['permissions']);
    final wireDeleted = richMap(m['deletedIds'] ?? {}), deleted = <String, List<String>>{};
    if (wireDeleted.keys.any((id) => !collections.any((c) => c.id == id)))
      throw const FormatException('unknown deleted collection');
    for (final c in collections) {
      final ids = _list(wireDeleted[c.id] ?? [], 2000).map(_id).toList();
      _unique(ids);
      if (ids.any((id) => records[c.id]!.any((r) => r.id == id)))
        throw const FormatException('record both active and deleted');
      deleted[c.id] = List.unmodifiable(ids);
    }
    return RichSpaceApp(
      space: space,
      appRevision: _rev(m['appRevision']),
      dataRevision: _rev(m['dataRevision']),
      sourceHash: hash,
      source: source,
      collections: List.unmodifiable(collections),
      records: Map.unmodifiable(records),
      runScripts: _bool(p['runScripts']),
      interactiveWrite: _bool(p['interactiveWrite']),
      workPublish: p['workPublish'] == null ? false : _bool(p['workPublish']),
      status: _str(m['status']),
      versions: List.unmodifiable(_list(m['versions'], 128).map(RichSpaceVersion.decode)),
      lastUpdate: m['lastUpdate'],
      deletedIds: Map.unmodifiable(deleted),
      schemaRevision: _rev(m['schemaRevision'] ?? 0),
      runtimeStatus: m['runtimeStatus'],
    );
  }
  Map<String, Object?> snapshot() => {
    'appRevision': appRevision,
    'dataRevision': dataRevision,
    'schemaRevision': schemaRevision,
    'deletedIds': deletedIds,
    'schema': {'collections': collections.map((x) => x.toJson()).toList()},
    'records': records.map((k, v) => MapEntry(k, v.map((x) => x.toJson()).toList())),
    'links': space.links
        .map(
          (l) => {
            'kind': l.kind,
            'id': l.id,
            'resolved': l.resolved,
            'title': l.title,
            if (l.status != null) 'status': l.status,
            if (l.updatedAt != null) 'updatedAt': l.updatedAt!.toUtc().toIso8601String(),
          },
        )
        .toList(),
    'canWrite': runScripts && interactiveWrite && !space.archived,
  };
  List<Map<String, Object?>> operations(Object? value) {
    final operations = _list(value, 32);
    if (operations.isEmpty) throw const FormatException('empty rich operation');
    final result = <Map<String, Object?>>[];
    for (final op in operations) {
      final m = richMap(op);
      if (m.keys.any((k) => !const {'op', 'collectionId', 'recordId', 'values'}.contains(k))) {
        throw const FormatException('unknown operation field');
      }
      final action = m['op'];
      if (!const {'insert', 'update', 'delete', 'restore'}.contains(action))
        throw const FormatException('invalid operation');
      final c = collections.where((x) => x.id == m['collectionId']).firstOrNull;
      if (c == null) throw const FormatException('unknown collection');
      if (action != 'insert' || m['recordId'] != null) _id(m['recordId']);
      final values = action == 'insert' || action == 'update' ? c.values(m['values']) : null;
      if (values == null && m.containsKey('values')) throw const FormatException('unexpected values');
      result.add({
        'op': action,
        'collectionId': c.id,
        if (m['recordId'] != null) 'recordId': m['recordId'],
        if (values != null) 'values': values,
      });
    }
    if (utf8.encode(jsonEncode(result)).length > 65536) throw const FormatException('operation too large');
    return result;
  }
}

// Only native owner export calls this. Historical code and hidden/deleted
// records are never part of snapshot(), model tools, or renderer messages.
Map<String, Object?> ownerRichBackup(Object? value) {
  final b = richMap(value);
  if (b['format'] != 'zy-rich-app-backup/1') throw const FormatException('invalid rich backup');
  final catalog = richJson(b['catalog']);
  final records = richJson(b['canonicalRecords']);
  if (catalog is! Map || records is! Map) throw const FormatException('invalid backup records');
  final versions = <Map<String, Object?>>[];
  for (final raw in _list(b['codeVersions'], 7)) {
    final v = richMap(raw),
        source = _str(richMap(raw)['source'], max: 256 * 1024),
        hash = _str(richMap(raw)['sourceHash'], max: 128);
    if (utf8.encode(source).length > 128 * 1024 || sha256.convert(utf8.encode(source)).toString() != hash)
      throw const FormatException('backup source mismatch');
    versions.add({
      'appRevision': _rev(v['appRevision']),
      'schemaRevision': _rev(v['schemaRevision']),
      'source': source,
      'sourceHash': hash,
      'schema': richJson(v['schema']),
      'createdAt': v['createdAt'],
    });
  }
  return {'format': b['format'], 'catalog': catalog, 'canonicalRecords': records, 'codeVersions': versions};
}
