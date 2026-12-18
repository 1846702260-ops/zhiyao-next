import 'dart:async';
import 'dart:convert';

import 'package:http/http.dart' as http;

enum HermesFailure { config, auth, protocol, offline, storage, modelUnavailable }

class HermesEndpoint {
  HermesEndpoint(String address, String key) : _key = key.trim() {
    final uri = Uri.tryParse(address.trim());
    if (!RegExp(r'^https://(?:[a-zA-Z0-9._-]+|\[[0-9a-fA-F:.]+\])(?::\d+)?/?$').hasMatch(address.trim()) ||
        uri == null ||
        uri.host.isEmpty ||
        uri.port < 1 ||
        uri.port > 65535 ||
        !RegExp(r'^[!-~]+$').hasMatch(_key)) {
      throw HermesFailure.config;
    }
    origin = uri.origin;
  }

  late final String origin;
  final String _key;
  String encode() => jsonEncode({'origin': origin, 'key': _key});

  static HermesEndpoint decode(String raw) {
    final map = jsonDecode(raw) as Map<String, dynamic>;
    return HermesEndpoint(map['origin'] as String, map['key'] as String);
  }

  static final _routeId = RegExp(r'^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$');

  /// Hermes advertises the default virtual model as a root entry and only
  /// explicitly configured model_routes as its children. Bare IDs are not
  /// selectable: a generic provider catalogue is not an allowlist.
  Future<List<String>> modelRoutes(http.Client client) async {
    try {
      final request = http.Request('GET', Uri.parse('$origin/v1/models'))
        ..followRedirects = false
        ..headers.addAll({'Authorization': 'Bearer $_key', 'Accept': 'application/json'});
      final response = await client.send(request).timeout(const Duration(seconds: 10));
      if (response.statusCode == 401 || response.statusCode == 403) throw HermesFailure.auth;
      if (response.statusCode == 404 || response.statusCode == 405) return const [];
      if (response.statusCode != 200 ||
          response.headers['content-type']?.split(';').first.trim().toLowerCase() != 'application/json') {
        throw HermesFailure.protocol;
      }
      final bytes = <int>[];
      await (() async {
        await for (final chunk in response.stream) {
          if (bytes.length + chunk.length > 65536) throw HermesFailure.protocol;
          bytes.addAll(chunk);
        }
      })().timeout(const Duration(seconds: 10));
      final body = jsonDecode(utf8.decode(bytes));
      if (body is! Map || body['object'] != 'list' || body['data'] is! List) throw HermesFailure.protocol;
      final rows = (body['data'] as List).whereType<Map>().where(
        (row) => row['object'] == 'model' && row['owned_by'] == 'hermes',
      );
      final roots = rows.where((row) => row['parent'] == null && row['id'] == row['root']).toList();
      if (roots.length != 1) return const [];
      final root = roots.single['id'];
      if (root is! String || !_routeId.hasMatch(root)) return const [];
      final routes = <String>{};
      for (final row in rows) {
        final id = row['id'];
        final name = row['root'];
        if (row['parent'] == root &&
            id is String &&
            id != root &&
            _routeId.hasMatch(id) &&
            name is String &&
            name.isNotEmpty)
          routes.add(id);
      }
      return routes.toList()..sort();
    } on HermesFailure {
      rethrow;
    } on FormatException {
      throw HermesFailure.protocol;
    } on Object {
      throw HermesFailure.offline;
    } finally {
      client.close();
    }
  }

  // Only the newly submitted line leaves this chat. A failed stream must
  // never advance the chain or trigger an automatic second POST.
  Future<String> send(
    http.Client client,
    String line,
    String? previous,
    void Function(String) preview, {
    String? route,
  }) async {
    final request = http.Request('POST', Uri.parse('$origin/v1/responses'))
      ..followRedirects = false
      ..headers.addAll({
        'Authorization': 'Bearer $_key',
        'Content-Type': 'application/json',
        'Accept': 'text/event-stream',
      })
      ..bodyBytes = utf8.encode(
        jsonEncode({'input': line, 'stream': true, 'store': true, 'previous_response_id': ?previous, 'model': ?route}),
      );
    try {
      if (route != null && !_routeId.hasMatch(route)) throw HermesFailure.modelUnavailable;
      final response = await client.send(request).timeout(const Duration(seconds: 20));
      if (response.statusCode == 401 || response.statusCode == 403) throw HermesFailure.auth;
      if (response.statusCode != 200 ||
          response.headers['content-type']?.split(';').first.trim().toLowerCase() != 'text/event-stream') {
        throw HermesFailure.protocol;
      }
      final text = StringBuffer();
      final data = <String>[];
      final lines = response.stream
          .timeout(const Duration(seconds: 60))
          .transform(utf8.decoder)
          .transform(const LineSplitter());
      await for (final row in lines) {
        if (row.startsWith('data:')) data.add(row.substring(5).trimLeft());
        if (row.isNotEmpty || data.isEmpty) continue;
        final event = jsonDecode(data.join('\n')) as Map<String, dynamic>;
        data.clear();
        switch (event['type']) {
          case 'response.output_text.delta':
            text.write(event['delta'] as String);
            preview(text.toString());
          case 'response.completed':
            final answer = event['response'] as Map<String, dynamic>;
            final id = answer['id'];
            if (answer['status'] != 'completed' || id is! String || id.trim().isEmpty) throw HermesFailure.protocol;
            // Use the terminal message when the server coalesces deltas.
            final finalText = [
              for (final item in answer['output'] as List? ?? const [])
                if (item['type'] == 'message' && item['role'] == 'assistant' && item['phase'] != 'commentary')
                  for (final part in item['content'] as List)
                    if (part['type'] == 'output_text') part['text'] as String,
            ].join('\n');
            final result = finalText.isEmpty ? text.toString() : finalText;
            if (result.trim().isEmpty) throw HermesFailure.protocol;
            preview(result);
            return id;
          case 'response.failed':
          case 'response.incomplete':
          case 'error':
            throw HermesFailure.protocol;
        }
      }
      throw HermesFailure.offline;
    } on HermesFailure {
      rethrow;
    } on FormatException {
      throw HermesFailure.protocol;
    } on TypeError {
      throw HermesFailure.protocol;
    } on Object {
      throw HermesFailure.offline;
    } finally {
      client.close();
    }
  }
}
