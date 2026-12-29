import 'dart:convert';
import '../../../state/surface_snapshot.dart';

const surfaceCatalog = 'urn:zhiyao:local:1';

typedef _Json = Map<String, dynamic>;

void _check(bool valid, [String reason = '格式或数据超出支持范围']) {
  if (!valid) throw FormatException(reason);
}

_Json _object(Object? value, String keys) {
  final names = keys.split(' ');
  if (value is! _Json || value.length != names.length || !names.every(value.containsKey)) {
    throw const FormatException('字段缺失或包含未知操作');
  }
  return value;
}

String _text(Object? value, int limit) {
  if (value is String && value.trim().isNotEmpty && value.length <= limit) return value;
  throw const FormatException('文字为空或过长');
}

List _list(Object? value, int min, int max) {
  if (value is List && value.length >= min && value.length <= max) return value;
  throw const FormatException('条目数量不符合要求');
}

int _integer(Object? value, int max) {
  if (value is int && value >= 0 && value <= max) return value;
  throw const FormatException('金额或数量无效');
}

// This catalog has only two leaf types. A single root makes references,
// dynamic children, actions and recursive trees unrepresentable.
class SurfaceDocument {
  SurfaceDocument._(this.title, this.summary, this.messages, this.columns, this.rows);
  final String title, summary;
  final List<Map<String, dynamic>> messages;
  final List<String> columns;
  final List<({String name, int cents, int count, List<String> values})> rows;
  bool get calculator => columns.isEmpty;

  static SurfaceDocument parse(List<int> bytes) {
    _check(bytes.length <= surfaceLimit, '文件超过 128 KiB');
    final doc = _object(jsonDecode(utf8.decode(bytes)), 'format title summary messages');
    _check(doc['format'] == 'zy/1', '不支持的文件版本');
    final input = _list(doc['messages'], 3, 3);
    final messages = <_Json>[];
    _Json read(int index, String kind, String fields) {
      final message = _object(input[index], 'version $kind');
      _check(message['version'] == 'v0.9', '不支持的协议版本');
      final body = _object(message[kind], 'surfaceId $fields');
      _check(body['surfaceId'] == 'main');
      messages.add(message);
      return body;
    }

    _check(read(0, 'createSurface', 'catalogId')['catalogId'] == surfaceCatalog, '不支持的组件目录');
    final root = _object(
      _list(read(1, 'updateComponents', 'components')['components'], 1, 1).single,
      'id component source',
    );
    final calc = root['component'] == 'Calculator';
    _check(root['id'] == 'root' && (calc || root['component'] == 'Comparison'), '不支持的组件');
    _check(_object(root['source'], 'path')['path'] == '/source', '无效的数据绑定');
    final update = read(2, 'updateDataModel', 'path value');
    _check(update['path'] == '/');
    final data = _object(update['value'], calc ? 'source rows' : 'source rows columns');
    _text(data['source'], 512);
    final columns = <String>[
      if (!calc)
        for (final col in _list(data['columns'], 1, 12)) _text(col, 48),
    ];
    final names = <String>{};
    final rows = _list(data['rows'], calc ? 1 : 2, 50).map((item) {
      final row = _object(item, calc ? 'name cents count' : 'name values');
      final name = _text(row['name'], 80);
      _check(names.add(name), '名称重复');
      return (
        name: name,
        cents: calc ? _integer(row['cents'], 1000000000) : 0,
        count: calc ? _integer(row['count'], 99999) : 1,
        values: <String>[
          if (!calc)
            for (final v in _list(row['values'], columns.length, columns.length)) _text(v, 256),
        ],
      );
    }).toList();
    return SurfaceDocument._(_text(doc['title'], 100), _text(doc['summary'], 1024), messages, columns, rows);
  }
}
