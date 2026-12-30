import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';

import 'browser_preview.dart';
import 'browser_viewer.dart';

/// Attach only to the original native owner message or its first natural
/// assistant reply, never to a later unrelated user turn or a technical receipt.
/// Rows and native display IDs are chronological; the list renders reversed.
int? browserConversationAnchor(List<String> ids, List<(bool, String)> rows, String? originMessageId) {
  if (originMessageId == null || originMessageId.isEmpty || ids.length != rows.length) return null;
  final origin = ids.indexWhere(
    (id) => id == 'u:$originMessageId' || (originMessageId.startsWith('u:') && id == originMessageId),
  );
  if (origin < 0 || !rows[origin].$1) return null;
  for (var i = origin + 1; i < rows.length && !rows[i].$1; i++) {
    if (ids[i].startsWith('a:') && rows[i].$2.trim().isNotEmpty) return i;
  }
  return origin;
}

/// A browser is an observable live artifact beneath the natural conversation,
/// not a technical task receipt. An absent/private/retired frame is labeled
/// truthfully; the shared preview never opens or controls another browser.
class MuseBrowserInline extends StatelessWidget {
  const MuseBrowserInline({
    super.key,
    required this.connection,
    required this.browser,
    required this.current,
    required this.onOpen,
  });

  final DshConnection connection;
  final BrowserState browser;
  final bool current;
  final VoidCallback onOpen;

  @override
  Widget build(BuildContext context) {
    final c = Theme.of(context).colorScheme;
    String tr(String zh, String en) => Localizations.localeOf(context).languageCode == 'zh' ? zh : en;
    final active = current && browser.active;
    const aspect = 16 / 10;
    final mode = browser.mode == 'mobile'
        ? tr('手机', 'Mobile')
        : browser.mode == 'desktop'
        ? tr('电脑', 'Desktop')
        : null;
    final domain = browser.domain ?? (browser.supportsModes ? tr('域名待确认', 'Unverified domain') : browser.host);
    return Padding(
      padding: const EdgeInsets.fromLTRB(2, 4, 2, 12),
      child: Align(
        alignment: AlignmentDirectional.centerStart,
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 322),
          child: OutlinedButton(
            key: const ValueKey('chat-live-browser'),
            onPressed: active ? onOpen : null,
            style: OutlinedButton.styleFrom(
              padding: EdgeInsets.zero,
              minimumSize: Size.zero,
              tapTargetSize: MaterialTapTargetSize.shrinkWrap,
              backgroundColor: c.surfaceContainerLow,
              shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
              side: BorderSide(color: c.outlineVariant.withValues(alpha: .75)),
            ),
            child: ClipRRect(
              borderRadius: BorderRadius.circular(15),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  if (browser.supportsModes)
                    BrowserPreview(
                      key: ValueKey((browser.id, browser.epoch)),
                      connection: connection,
                      browser: browser,
                      current: active,
                      aspectRatio: aspect,
                    ),
                  Padding(
                    padding: const EdgeInsets.fromLTRB(12, 9, 10, 10),
                    child: Row(
                      crossAxisAlignment: CrossAxisAlignment.center,
                      children: [
                        Icon(Icons.public, size: 21, color: c.primary),
                        const SizedBox(width: 9),
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(
                                browser.retainedLabel(Localizations.localeOf(context).languageCode == 'zh') ?? browser.actionLabel ?? browser.label,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: Theme.of(context).textTheme.bodyMedium
                                    ?.copyWith(color: c.onSurface, fontWeight: FontWeight.w600),
                              ),
                              const SizedBox(height: 2),
                              Text(
                                '$domain${mode == null ? '' : ' · $mode'}',
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: Theme.of(context).textTheme.bodySmall?.copyWith(color: c.onSurfaceVariant),
                              ),
                            ],
                          ),
                        ),
                        if (active) Icon(Icons.open_in_full, size: 19, color: c.primary),
                        if (browser.opening)
                          const SizedBox.square(dimension: 16, child: CircularProgressIndicator(strokeWidth: 2)),
                      ],
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}
