// References are not authority. A chat message can name a Space but only
// the authenticated Host can establish its existence, title and current data.
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../state/hosts_state.dart';
import 'space_api.dart';
import 'spaces_page.dart';
import 'rich_space_page.dart';

class SpaceChatReferences {
  const SpaceChatReferences(this.text, this.ids);
  final String text;
  final List<String> ids;

  factory SpaceChatReferences.parse(String text) {
    // Strict closed blocks only. Do not parse nested arbitrary HTML or
    // source/URLs, and cap UI fanout from one assistant message.
    final pattern = RegExp(r'(^|\n)```dsh-space[\t ]*\r?\n([^\n]{1,512})\r?\n```[\t ]*(?=\r?\n|$)', multiLine: true);
    final ids = <String>[];
    final rest = text.replaceAllMapped(pattern, (match) {
      try {
        final raw = jsonDecode(match.group(2)!);
        if (raw is! Map ||
            !validSpaceId(raw['spaceId']) ||
            raw.keys.any((key) => key != 'spaceId' && key != 'label') ||
            (raw.containsKey('label') && raw['label'] is! String)) {
          return match.group(0)!;
        }
        final id = raw['spaceId'] as String;
        if (!ids.contains(id)) {
          if (ids.length >= 4) return match.group(0)!;
          ids.add(id);
        }
        return match.group(1)!;
      } catch (_) {
        return match.group(0)!;
      }
    });
    return SpaceChatReferences(ids.isEmpty ? text : rest.trim(), List.unmodifiable(ids));
  }
}

class SpaceChatCard extends ConsumerStatefulWidget {
  const SpaceChatCard({super.key, required this.spaceId});
  final String spaceId;
  @override
  ConsumerState<SpaceChatCard> createState() => _SpaceChatCardState();
}

class _SpaceChatCardState extends ConsumerState<SpaceChatCard> {
  late final HostRef _host;
  SpacesApi? _api;
  Future<OwnerSpace>? _reading;

  @override
  void initState() {
    super.initState();
    _host = ref.read(activeHostProvider);
  }

  @override
  Widget build(BuildContext context) {
    final host = ref.watch(activeHostProvider);
    final api = ref.watch(spacesApiProvider);
    if (host != _host) return const SizedBox.shrink();
    if (!identical(api, _api)) {
      _api = api;
      _reading = api.read(widget.spaceId);
    }
    final colors = Theme.of(context).colorScheme;
    return FutureBuilder<OwnerSpace>(
      key: ObjectKey(api),
      future: _reading,
      builder: (context, snap) {
        final space = snap.data;
        final verifying = snap.connectionState != ConnectionState.done;
        final confirmed = !verifying && space != null && !snap.hasError;
        return Card(
          color: colors.primaryContainer.withValues(alpha: .5),
          margin: const EdgeInsets.only(top: 8),
          child: ListTile(
            key: ValueKey('chat-space-${widget.spaceId}'),
            leading: const Icon(Icons.dashboard_customize_outlined),
            title: Text(
              confirmed ? space.title : spText(context, '空间引用', 'Space reference'),
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
            ),
            subtitle: Text(
              verifying
                  ? spText(context, '正在向宿主确认', 'Verifying with Host')
                  : confirmed
                  ? space.app != null
                        ? spText(context, '小应用 · 已确认', 'Mini app · Verified')
                        : spText(
                            context,
                            '已确认 · 数据版本 ${space.dataRevision}',
                            'Verified · Data rev ${space.dataRevision}',
                          )
                  : spaceError(context, snap.error ?? const SpaceException('unknown')),
            ),
            trailing: confirmed
                ? const Icon(Icons.chevron_right)
                : IconButton(
                    icon: const Icon(Icons.refresh),
                    onPressed: verifying
                        ? null
                        : () {
                            if (mounted) setState(() => _reading = api.read(widget.spaceId));
                          },
                    tooltip: spText(context, '重试验证', 'Verify again'),
                  ),
            // Never auto-open from model text or trust a model-supplied label.
            onTap: confirmed
                ? () => space.app != null && !space.archived
                      ? openRichSpace(context, space.id)
                      : openOwnerSpaces(context, spaceId: space.id)
                : null,
          ),
        );
      },
    );
  }
}
