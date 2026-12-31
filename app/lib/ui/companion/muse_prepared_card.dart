import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../state/artifact_files.dart';
import '../../state/connection_state.dart';
import '../chat/artifact_preview.dart';
import '../chat/widgets/chat_card.dart';
import '../files/file_glyph.dart';
import '../session/workspace_files.dart' show formatBytes;
import '../theme/app_icons.dart';
import 'muse_deliverables.dart';
import 'muse_tasks.dart';

/// Distinct, current owner-verified preparation files. This is deliberately
/// not a native present card or a Markdown path interpreted as a download.
class MusePreparedCard extends ConsumerStatefulWidget {
  const MusePreparedCard({super.key, required this.task});
  final MuseTask task;
  @override
  ConsumerState<MusePreparedCard> createState() => _MusePreparedCardState();
}

class _MusePreparedCardState extends ConsumerState<MusePreparedCard> {
  String? _opening;
  bool _expanded = false;
  String _label(String zh, String en) => Localizations.localeOf(context).languageCode.startsWith('zh') ? zh : en;

  Future<void> _open(MusePreparedFile file) async {
    if (_opening != null) return;
    final task = widget.task, session = task.workSessionId;
    final files = ref.read(artifactFilesProvider), connection = files.connection;
    if (connection == null || session == null) return;
    final generation = connection.client.mux.generation;
    bool current() =>
        mounted &&
        identical(ref.read(artifactFilesProvider).connection, connection) &&
        identical(connection.client.mux.generation, generation) &&
        samePreparedFile(task, widget.task, file);
    Future<bool> authorized() async {
      if (!current()) return false;
      final latest = await readMuseTask(
        connection.client,
        task.taskId,
        chatSessionId: task.chatSessionId,
        scope: task.chatScope,
      );
      return current() && samePreparedFile(task, latest, file);
    }

    setState(() => _opening = file.path);
    try {
      if (!await authorized()) throw StateError('changed');
      final artifact = file.artifact(task.nativeTurn ?? 0);
      await files.materialize(session, artifact, maxBytes: 262144);
      // A revocation or replacement occurring while retrieving the verified
      // bytes must not open the earlier projection.
      if (!await authorized()) throw StateError('changed');
      if (!mounted || !current()) return;
      if (artifactPreviewable(artifact, officeToPdf: files.canConvertOffice)) {
        await openPreview(
          context,
          _PreparedPreview(task: task, file: file, connection: connection, generation: generation),
        );
      } else {
        // Native opening is the explicit owner click; the proof is checked
        // again by ArtifactFiles on the exact scoped file.
        await files.open(session, artifact);
      }
    } on Object {
      if (mounted)
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(
              _label('暂时无法打开：请确认当前授权与成果文件是否仍一致。', 'Cannot open: verify the current file and authorization.'),
            ),
          ),
        );
    } finally {
      if (mounted) setState(() => _opening = null);
    }
  }

  @override
  Widget build(BuildContext context) {
    final proof = widget.task.preparation;
    if (proof == null) return const SizedBox.shrink();
    final shown = _expanded ? proof.files : proof.files.take(4);
    return ChatCard(
      icon: AppIcons.artifacts,
      title: _label('主动准备成果 · 已核实', 'Verified preparation'),
      children: [
        for (final file in shown)
          ListTile(
            key: ValueKey(('prepared', file.path, file.sha)),
            leading: FileGlyph(name: file.path.split('/').last, size: 38),
            contentPadding: const EdgeInsets.symmetric(horizontal: 16),
            title: Text(file.path.split('/').last, maxLines: 2, overflow: TextOverflow.ellipsis),
            subtitle: Text(formatBytes(file.bytes)),
            trailing: _opening == file.path
                ? const SizedBox.square(dimension: 18, child: CircularProgressIndicator(strokeWidth: 2))
                : const Icon(Icons.chevron_right_rounded),
            onTap: _opening == null ? () => unawaited(_open(file)) : null,
          ),
        if (proof.files.length > 4)
          TextButton(
            onPressed: () => setState(() => _expanded = !_expanded),
            child: Text(
              _expanded
                  ? _label('收起', 'Show less')
                  : _label('全部 ${proof.files.length} 个文件', 'All ${proof.files.length} files'),
            ),
          ),
      ],
    );
  }
}

/// This private preview is retired on lost authority or changed host. It
/// cannot be revived from the prior task snapshot. Every file read remains
/// hash-bound through the shared ArtifactFiles implementation.
class _PreparedPreview extends ConsumerStatefulWidget {
  const _PreparedPreview({required this.task, required this.file, required this.connection, required this.generation});
  final MuseTask task;
  final MusePreparedFile file;
  final HostConnection connection;
  final Object? generation;
  @override
  ConsumerState<_PreparedPreview> createState() => _PreparedPreviewState();
}

class _PreparedPreviewState extends ConsumerState<_PreparedPreview> {
  Timer? _timer;
  bool _retired = false, _checking = false;
  @override
  void initState() {
    super.initState();
    _timer = Timer.periodic(const Duration(seconds: 12), (_) => unawaited(_check()));
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  bool get _sameHost =>
      identical(ref.read(artifactFilesProvider).connection, widget.connection) &&
      identical(widget.connection.client.mux.generation, widget.generation);
  Future<void> _check() async {
    if (!mounted || _retired || _checking) return;
    _checking = true;
    var allowed = false;
    try {
      if (_sameHost) {
        final latest = await readMuseTask(
          widget.connection.client,
          widget.task.taskId,
          chatSessionId: widget.task.chatSessionId,
          scope: widget.task.chatScope,
        );
        allowed = mounted && _sameHost && samePreparedFile(widget.task, latest, widget.file);
      }
    } on Object {
      /* Unverified authority cannot retain this preview. */
    }
    if (mounted && !allowed) setState(() => _retired = true);
    _checking = false;
  }

  @override
  Widget build(BuildContext context) {
    final connection = ref.watch(artifactFilesProvider).connection;
    if (_retired ||
        !identical(connection, widget.connection) ||
        !identical(widget.connection.client.mux.generation, widget.generation)) {
      return Scaffold(
        appBar: AppBar(),
        body: Center(
          child: Padding(
            padding: const EdgeInsets.all(24),
            child: Text(
              Localizations.localeOf(context).languageCode.startsWith('zh')
                  ? '准备成果的连接、授权或文件状态已变化，请返回重新确认。'
                  : 'Connection, authorization or file changed. Return to confirm it again.',
            ),
          ),
        ),
      );
    }
    return ArtifactPreviewPage(
      sessionId: widget.task.workSessionId!,
      artifact: widget.file.artifact(widget.task.nativeTurn ?? 0),
    );
  }
}
