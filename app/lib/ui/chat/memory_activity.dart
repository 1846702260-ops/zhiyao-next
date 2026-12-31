// Tool-call detection for the Work page's brief memory hint. MemOS/memory
// plugins report their recall / write / update actions as ordinary tools; the
// page never keeps a permanent status strip for them, only a short hint when a
// real call settles.

import 'package:dsh_client/dsh_client.dart';

enum MemoryToolKind { recall, write, update }

class MemoryToolEvent {
  const MemoryToolEvent(this.id, this.kind, this.failed);

  final String id;
  final MemoryToolKind kind;
  final bool failed;

  @override
  bool operator ==(Object other) =>
      other is MemoryToolEvent && other.id == id && other.kind == kind && other.failed == failed;

  @override
  int get hashCode => Object.hash(id, kind, failed);
}

/// Recognizes the memory tools a Work conversation may call, by tool name.
/// Returns null for every other tool.
MemoryToolKind? memoryToolKindOf(String name) {
  final n = name.toLowerCase();
  final tokens = n.split(RegExp(r'[^a-z0-9]+'));
  final memory =
      n.contains('memory') ||
      n.contains('记忆') ||
      n.startsWith('mem0') ||
      n.contains('mem0_') ||
      tokens.any((t) => t == 'remember' || t == 'recall' || t == 'forget' || t == 'memo' || t == 'memos');
  if (!memory) return null;
  if (RegExp(r'recall|search|query|read|get|list|find|retriev|context|browse|lookup').hasMatch(n)) {
    return MemoryToolKind.recall;
  }
  if (RegExp(r'update|edit|patch|modify|upsert|merge|revise|delete|forget|remove').hasMatch(n)) {
    return MemoryToolKind.update;
  }
  return MemoryToolKind.write;
}

/// Value-comparable signature of settled memory tool calls in the transcript.
/// Using a String lets a Riverpod select avoid firing on unrelated stream chunks.
String memoryToolSignature(List<ChatItem> items) {
  final parts = <String>[];
  for (final item in items) {
    if (item is! ToolChatItem) continue;
    final kind = memoryToolKindOf(item.name);
    if (kind == null) continue;
    final failed = switch (item.status) {
      ToolStatus.succeeded => false,
      ToolStatus.failed || ToolStatus.denied => true,
      _ => null,
    };
    if (failed == null) continue;
    parts.add('${item.callId}\t${kind.name}\t${failed ? 1 : 0}');
  }
  return parts.join('\n');
}

/// Parses [memoryToolSignature] back into events.
List<MemoryToolEvent> memoryToolEvents(String signature) {
  if (signature.isEmpty) return const [];
  final out = <MemoryToolEvent>[];
  for (final line in signature.split('\n')) {
    final fields = line.split('\t');
    if (fields.length != 3) continue;
    final kind = switch (fields[1]) {
      'recall' => MemoryToolKind.recall,
      'write' => MemoryToolKind.write,
      'update' => MemoryToolKind.update,
      _ => null,
    };
    if (kind == null) continue;
    out.add(MemoryToolEvent(fields[0], kind, fields[2] == '1'));
  }
  return out;
}
