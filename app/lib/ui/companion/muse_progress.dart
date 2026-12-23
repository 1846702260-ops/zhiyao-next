import 'dart:convert';

import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../state/connection_state.dart';
import '../../l10n/l10n.dart';

const _path = '/dsh-go/v1/muse/progress';
final _id = RegExp(r'^[A-Za-z0-9_-]{1,96}$');
final _grant = RegExp(r'^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$');

Future<Map<String, dynamic>> _post(DshClient client, List<String> args) async {
  final connection = client.connection;
  if (!['127.0.0.1', '::1'].contains(connection.baseUri.host) || connection.hostHeader != null) {
    throw StateError('scope');
  }
  final abort = DshHttpAbort();
  try {
    final response = await connection.postJsonStream(
      _path,
      args,
      abort: abort,
      headerTimeout: const Duration(seconds: 5),
      idleTimeout: const Duration(seconds: 5),
    );
    if (response.statusCode != 200) throw StateError('unavailable');
    final bytes = <int>[];
    await for (final chunk in response.body) {
      if (bytes.length + chunk.length > 2048) throw StateError('size');
      bytes.addAll(chunk);
    }
    final data = jsonDecode(utf8.decode(bytes)) as Map<String, dynamic>;
    if (data['session'] != args.first) throw StateError('session');
    return data;
  } finally {
    abort.abort();
  }
}

Future<String?> progressOffer(DshClient client, String session) async {
  try {
    final data = await _post(client, [session]);
    final project = data['project'] as String, grant = data['grant'] as String;
    if (_id.hasMatch(project) && _grant.hasMatch(grant)) return '$project:$grant';
  } on Object {
    return null;
  }
  return null;
}

class MuseProgressReceipt {
  const MuseProgressReceipt({
    required this.project,
    required this.revision,
    required this.status,
    required this.session,
    required this.jobId,
  });

  final String project;
  final String revision;
  final String status;
  final String session;
  final String jobId;
}

Future<MuseProgressReceipt> progressReceipt(DshClient client, String session, String link, {bool start = false}) async {
  final parts = link.split(':');
  if (parts.length != 2 || !_id.hasMatch(parts.first) || !_grant.hasMatch(parts.last)) throw StateError('link');
  final data = await _post(client, [session, ...parts, start ? 'start' : 'read']);
  final source = data['source'] as Map;
  final id = data['jobId'] as String;
  if (data['project'] != parts.first ||
      data['grant'] != parts.last ||
      source['project'] != parts.first ||
      !RegExp(r'^muse-progress-[a-f0-9]{16}$').hasMatch(id) ||
      !_id.hasMatch(source['revision'] as String) ||
      !['planned', 'active', 'blocked', 'done'].contains(source['status'])) {
    throw StateError('receipt');
  }
  return MuseProgressReceipt(
    project: parts.first,
    revision: source['revision'] as String,
    status: source['status'] as String,
    session: session,
    jobId: id,
  );
}

final _receipt = FutureProvider.autoDispose.family<MuseProgressReceipt, (String, String)>((ref, key) {
  final client = ref.watch(activeConnectionProvider).asData?.value?.client;
  if (client == null) throw StateError('offline');
  return progressReceipt(client, key.$1, key.$2);
});

class MuseProgressCard extends ConsumerWidget {
  const MuseProgressCard({super.key, required this.session, required this.link});
  final String session, link;

  String _status(String value, L10n l) => switch (value) {
    'planned' => l.musePending,
    'active' => l.museRunning,
    'blocked' => l.museFailed,
    'done' => l.museCompleted,
    _ => l.museUnknown,
  };

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = context.l10n;
    final receipt = ref.watch(_receipt((session, link)));
    final value = receipt.asData?.value;
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(14),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            SelectableText(
              value == null
                  ? (receipt.isLoading ? l.musePending : l.museUnknown)
                  : _status(value.status, l),
            ),
            if (value != null) ...[
              const SizedBox(height: 6),
              TextButton(
                key: const ValueKey('muse-progress-details'),
                onPressed: () => showDialog<void>(
                  context: context,
                  builder: (ctx) => AlertDialog(
                    title: Text(l.commonDetails),
                    content: SingleChildScrollView(
                      child: SelectableText(
                        [
                          'project · ${value.project}',
                          'revision · ${value.revision}',
                          'status · ${value.status}',
                          '${l.museSession} · ${value.session}',
                          'job · ${value.jobId}',
                        ].join('\n'),
                      ),
                    ),
                    actions: [
                      TextButton(
                        onPressed: () => Navigator.pop(ctx),
                        child: Text(MaterialLocalizations.of(ctx).okButtonLabel),
                      ),
                    ],
                  ),
                ),
                child: Text(l.commonDetails),
              ),
            ],
          ],
        ),
      ),
    );
  }
}
