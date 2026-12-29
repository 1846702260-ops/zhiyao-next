import 'dart:convert';

import 'package:dsh_client/dsh_client.dart';

import 'browser_viewer.dart';

const _path = '/dsh-go/v1/browser/tasks';

/// An actual Host task, never a client-created stand-in for host state.
class BrowserTaskItem {
  const BrowserTaskItem({
    required this.taskId,
    required this.goal,
    required this.browser,
    required this.source,
    required this.updatedAt,
  });
  final String taskId, goal, source;
  final BrowserState browser;
  final DateTime updatedAt;

  static BrowserTaskItem parse(Object? raw) {
    if (raw is! Map) throw const FormatException('invalid browser item');
    final id = raw['taskId'], goal = raw['goal'], source = raw['source'];
    final time = raw['updatedAt'];
    final updated = time is String
        ? DateTime.tryParse(time)
        : time is int && time > 0 && time <= 8640000000000000
        ? DateTime.fromMillisecondsSinceEpoch(time, isUtc: true)
        : null;
    if (id is! String ||
        !_validId(id) ||
        goal is! String ||
        goal.trim().isEmpty ||
        goal.length > 1000 ||
        !const {'manual', 'work'}.contains(source) ||
        updated == null) {
      throw const FormatException('invalid browser item');
    }
    final browser = BrowserState.parse(raw['browser'], id);
    if (browser == null ||
        !_validId(browser.id) ||
        browser.epoch < 0 ||
        browser.seq < 0 ||
        (source == 'manual') != browser.manual) {
      throw const FormatException('invalid browser identity');
    }
    return BrowserTaskItem(taskId: id, goal: goal, browser: browser, source: source as String, updatedAt: updated);
  }
}

class BrowserTaskList {
  const BrowserTaskList(this.items, {required this.active, required this.max, this.enabled = true});
  final List<BrowserTaskItem> items;
  final int active, max;
  final bool enabled;
  bool get canCreate => enabled && active < max;
}

/// Reasons are deliberately bounded and user-facing copy comes from the
/// client. Arbitrary server messages may contain URLs or credentials.
class BrowserTasksError implements Exception {
  const BrowserTasksError(this.status, this.code);
  final int status;
  final String code;
  bool get unsupported =>
      status == 404 &&
      (code == '' || code == 'route-not-found' || code == 'browser-route-not-found' || code == 'zy/route-not-found');
  bool get busy => status == 409;
}

bool _validId(String id) => RegExp(r'^[A-Za-z0-9._:-]{1,180}$').hasMatch(id);

bool browserTrustedConnection(DshConnection c) =>
    c.hasCookie && (c.baseUri.scheme == 'https' || const ['127.0.0.1', '::1'].contains(c.baseUri.host));

/// Syntactical gate for a public URL; the Host still owns DNS/IP/redirect and
/// login/privacy validation. Never fetch or resolve this URI on the client.
Uri? manualBrowserUrl(String input) {
  if (input.length > 2048 || RegExp(r'[\x00-\x20\x7f\\]').hasMatch(input)) return null;
  final uri = Uri.tryParse(input);
  if (uri == null ||
      uri.scheme != 'https' ||
      uri.userInfo.isNotEmpty ||
      uri.hasPort ||
      uri.hasQuery ||
      uri.hasFragment ||
      !uri.host.contains('.') ||
      !RegExp(r'^[A-Za-z0-9.-]+$').hasMatch(uri.host) ||
      RegExp(
        r'^[0-9.]+$|(^|\.)localhost$|\.(local|internal|lan|home|test|invalid)$',
        caseSensitive: false,
      ).hasMatch(uri.host) ||
      uri.host.endsWith('.') ||
      uri.host.contains('..')) {
    return null;
  }
  return uri;
}

class BrowserTasksApi {
  const BrowserTasksApi(this.connection);
  final DshConnection connection;
  void _trusted() {
    if (!browserTrustedConnection(connection)) throw const BrowserTasksError(403, 'connection-untrusted');
  }

  Map<String, Object?> _decode(DshHttpResponse response, Set<int> allowed) {
    Map<String, Object?>? body;
    try {
      final value = jsonDecode(utf8.decode(response.body));
      if (value is Map) body = Map<String, Object?>.from(value);
    } catch (_) {}
    if (!allowed.contains(response.statusCode)) {
      final error = body?['error'];
      final c = error is Map
          ? error['code']
          : error is String
          ? error
          : body?['code'];
      throw BrowserTasksError(
        response.statusCode,
        c is String && c.length <= 100 && RegExp(r'^[A-Za-z0-9_./:-]+$').hasMatch(c) ? c : '',
      );
    }
    if (response.contentType != 'application/json' ||
        body == null ||
        body['ok'] == false ||
        (body.containsKey('v') && body['v'] != 1)) {
      throw const FormatException('invalid browser response');
    }
    return body;
  }

  Future<BrowserTaskList> list() async {
    _trusted();
    final body = _decode(
      await connection.getBounded(
        _path,
        maxBytes: 1024 * 1024,
        autoUncompress: true,
        timeout: const Duration(seconds: 12),
      ),
      {200},
    );
    final items = body['items'], capacity = body['capacity'];
    if (items is! List ||
        items.length > 400 ||
        capacity is! Map ||
        capacity['active'] is! int ||
        capacity['max'] is! int ||
        capacity['active'] < 0 ||
        capacity['max'] < 1 ||
        capacity['max'] > 100 ||
        (capacity.containsKey('enabled') && capacity['enabled'] is! bool)) {
      throw const FormatException('invalid browser directory');
    }
    final parsed = items.map(BrowserTaskItem.parse).toList();
    if (parsed.map((t) => t.taskId).toSet().length != parsed.length) {
      throw const FormatException('duplicate browser task identity');
    }
    return BrowserTaskList(
      List.unmodifiable(parsed),
      active: capacity['active'] as int,
      max: capacity['max'] as int,
      enabled: capacity['enabled'] != false,
    );
  }

  Future<BrowserTaskItem> get(String taskId) async {
    _trusted();
    if (!_validId(taskId)) throw const FormatException('invalid task id');
    final body = _decode(
      await connection.getBounded(
        '$_path/$taskId',
        maxBytes: 256 * 1024,
        autoUncompress: true,
        timeout: const Duration(seconds: 12),
      ),
      {200},
    );
    final item = BrowserTaskItem.parse(body['item'] ?? body);
    if (item.taskId != taskId) throw const FormatException('browser task changed');
    return item;
  }

  Future<BrowserTaskItem> create({
    required String requestId,
    required String title,
    required String url,
    required String mode,
  }) async {
    _trusted();
    final uri = manualBrowserUrl(url.trim());
    if (!_validId(requestId) ||
        title.trim().isEmpty ||
        title.trim().length > 100 ||
        RegExp(r'[\x00-\x1f\x7f]').hasMatch(title) ||
        uri == null ||
        !const {'auto', 'mobile', 'desktop'}.contains(mode)) {
      throw const FormatException('invalid manual browser request');
    }
    final body = _decode(
      await connection.postOwnerBrowserTask({
        'requestId': requestId,
        'title': title.trim(),
        'url': uri.toString(),
        'mode': mode,
      }),
      {200, 201, 202},
    );
    final item = BrowserTaskItem.parse(body['item'] ?? body);
    if (item.source != 'manual' || !item.browser.manual) throw const FormatException('not an owner browser');
    return item;
  }
}
