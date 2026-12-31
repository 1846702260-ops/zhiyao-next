import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../../../state/artifact_files.dart';
import '../../../state/hosts_state.dart';
import '../../../state/surface_snapshot.dart';
import 'surface_document.dart';
import 'interactive_deliverable.dart';

const _enabled = 'preview.localSurface';

class SurfaceToggle extends StatefulWidget {
  const SurfaceToggle({super.key});
  @override
  State<SurfaceToggle> createState() => _SurfaceToggleState();
}

class _SurfaceToggleState extends State<SurfaceToggle> {
  final store = SharedPreferences.getInstance();
  @override
  Widget build(BuildContext context) => FutureBuilder(
    future: store,
    builder: (context, s) {
      final prefs = s.data;
      return SwitchListTile(
        title: const Text('原生交互成果预览'),
        subtitle: const Text('关闭后仅显示摘要，保留原件与本机草稿'),
        value: prefs?.getBool(_enabled) ?? true,
        onChanged: prefs == null
            ? null
            : (value) {
                prefs.setBool(_enabled, value);
                setState(() {});
              },
      );
    },
  );
}

class SurfacePreview extends ConsumerStatefulWidget {
  const SurfacePreview({
    required this.session,
    required this.path,
    required this.task,
    required this.host,
    required this.proof,
    this.cacheOnly = false,
    super.key,
  });
  final String session, path, task;
  final String? host;
  final SurfaceProof? proof;
  final bool cacheOnly;
  @override
  ConsumerState<SurfacePreview> createState() => _SurfacePreviewState();
}

class _SurfacePreviewState extends ConsumerState<SurfacePreview> {
  late final String host = widget.host ?? active();
  String active() {
    final current = ref.read(activeHostProvider);
    return jsonEncode([current.kind.name, current.id]);
  }

  late final load = read();
  Future<(SurfaceSnapshot, SharedPreferences)> read() async {
    if (widget.cacheOnly) {
      final bytes = await ref
          .read(artifactFilesProvider)
          .surfaceCache
          .load(
            host: host,
            session: widget.session,
            task: widget.task,
            path: widget.path,
            proof: widget.proof,
            read: null,
          );
      return (bytes, await SharedPreferences.getInstance());
    }
    final snapshot = await ref
        .read(artifactFilesProvider)
        .surfaceSnapshot(host, widget.session, widget.task, widget.path, widget.proof);
    return (snapshot, await SharedPreferences.getInstance());
  }

  @override
  Widget build(BuildContext context) {
    ref.watch(activeHostProvider);
    if (host != active()) return const Center(child: Text('请切回原宿主'));
    return FutureBuilder(
      future: load,
      builder: (context, s) {
        if (s.hasError) {
          return Center(
            child: Text(s.error is FormatException ? (s.error as FormatException).message : '无法读取原件，请检查连接和工作区授权'),
          );
        }
        if (!s.hasData) return const Center(child: CircularProgressIndicator());
        final (snapshot, prefs) = s.data!;
        Widget content;
        try {
          final doc = SurfaceDocument.parse(snapshot.bytes);
          content = prefs.getBool(_enabled) == false
              ? ListView(
                  padding: const EdgeInsets.all(20),
                  children: [const Text('交互预览已关闭'), Text(doc.title), SelectableText(doc.summary)],
                )
              : InteractiveDeliverable(document: doc, revision: snapshot.revision, store: prefs);
        } on FormatException catch (e) {
          String summary = widget.path;
          try {
            if (jsonDecode(utf8.decode(snapshot.bytes)) case {'summary': String text} when text.length <= 1024) {
              summary = text;
            }
          } on FormatException {
            /* File name remains available. */
          }
          content = ListView(
            padding: const EdgeInsets.all(20),
            children: [Text('无法预览 · ${e.message}'), SelectableText(summary)],
          );
        }
        return Column(
          children: [
            if (snapshot.cached) const Text('离线 · 已缓存版本'),
            Expanded(child: content),
            TextButton(
              onPressed: () => showDialog<void>(
                context: context,
                builder: (context) => AlertDialog(
                  title: Text(widget.path),
                  content: SingleChildScrollView(
                    child: SelectableText(utf8.decode(snapshot.bytes, allowMalformed: true)),
                  ),
                ),
              ),
              child: const Text('查看原件'),
            ),
          ],
        );
      },
    );
  }
}
