import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';

import '../../state/artifacts.dart';
import '../../state/surface_snapshot.dart';
import '../chat/artifact_preview.dart';
import 'muse_tasks.dart';

// Never turn a model-supplied filename, URL or Markdown fragment into a read.
Map<String, MuseTask> surfaceReplies(String? chat, Iterable<MuseTask> tasks, Iterable<ChatItem> items) {
  final replies = <String, MuseTask>{};
  final bySeq = <int, MuseTask>{};
  for (final task in tasks) {
    if (task.chatSessionId != chat ||
        task.workSessionId == null ||
        task.surfaces.isEmpty ||
        task.reviewState != 'delivered' ||
        task.status != MuseTaskStatus.completed) {
      continue;
    }
    if (task.surfaceReplySeq case final seq?) {
      bySeq[seq] = task;
    } else if (task.receiptEventSeq != null) {
      replies['receipt:${task.taskId}'] = task;
    }
  }
  if (bySeq.isNotEmpty) {
    for (final item in items.whereType<AssistantChatItem>()) {
      if (bySeq[item.seq] case final task?) replies['a:${item.rowKey ?? item.id}'] = task;
    }
  }
  return replies;
}

class SurfaceLink extends StatelessWidget {
  const SurfaceLink({required this.task, required this.proof, required this.hostKey, super.key});
  final MuseTask task;
  final SurfaceProof proof;
  final String hostKey;
  @override
  Widget build(BuildContext context) => Align(
    alignment: Alignment.centerLeft,
    child: TextButton(
      onPressed: () => Navigator.of(context).push(
        MaterialPageRoute<void>(
          builder: (_) => ArtifactPreviewPage(
            sessionId: task.workSessionId!,
            surfaceHost: hostKey,
            proof: proof,
            task: task.taskId,
            artifact: Artifact(path: proof.path, origin: ArtifactOrigin.written, turn: task.nativeTurn ?? 0),
          ),
        ),
      ),
      child: Text(proof.path),
    ),
  );
}
