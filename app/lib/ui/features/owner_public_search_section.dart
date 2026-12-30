import 'package:flutter/material.dart';

import '../../l10n/l10n.dart';

String _s(String zh, String en) => AppLocale.isEnglish ? en : zh;

String _label(String id) => switch (id) {
  'exa-mcp' => 'Exa',
  'tavily-keyless' => 'Tavily',
  'searxng' => 'SearXNG',
  'bing-rss' => 'Bing RSS',
  _ => _s('其他宿主来源', 'Other host source'),
};

String _description(String id) => switch (id) {
  'exa-mcp' || 'tavily-keyless' => _s('官方免密钥 · 免费但限量', 'Official keyless · free, limited'),
  'searxng' => _s('已配置的自托管检索服务', 'Configured self-hosted search'),
  'bing-rss' => _s('旧版公开 RSS · 结果质量不稳定', 'Legacy public RSS · variable quality'),
  _ => _s('以宿主授权及实际结果为准', 'Subject to host authorization and results'),
};

List<String> _ids(Object? value) => value is List
    ? value.whereType<String>().where((v) => RegExp(r'^[a-z0-9-]{1,48}$').hasMatch(v)).toSet().toList()
    : <String>[];
DateTime? _date(Object? value) {
  if (value is! int || value <= 0 || value > 8640000000000000) return null;
  return DateTime.fromMillisecondsSinceEpoch(value).toLocal();
}

String _time(BuildContext context, DateTime value) {
  final localizations = MaterialLocalizations.of(context);
  return '${localizations.formatShortDate(value)} ${localizations.formatTimeOfDay(TimeOfDay.fromDateTime(value))}';
}

class OwnerPublicSearchDraft {
  OwnerPublicSearchDraft._(
    this.allowed,
    this.defaults,
    this.hostSelected,
    this.configuration,
    this.states,
    this.remaining,
    this.nextAllowedAt,
    this.stopped,
    this.available,
  );

  static OwnerPublicSearchDraft? parse(Map<String, dynamic> snapshot) {
    final raw = snapshot['searchRoutes'];
    final selection = snapshot['searchProviders'];
    if (raw is! Map ||
        !snapshot.containsKey('searchProviders') ||
        (selection != null && selection is! List) ||
        raw['allowedProviders'] is! List ||
        raw['selectedProviders'] is! List ||
        raw['defaultProviders'] is! List)
      return null;
    final states = <String, Map>{};
    if (raw['states'] is List) {
      for (final item in raw['states'] as List) {
        if (item is Map && item['provider'] is String) states[item['provider'] as String] = item;
      }
    }
    final allowed = _ids(raw['allowedProviders']);
    return OwnerPublicSearchDraft._(
      allowed,
      _ids(raw['defaultProviders']),
      _ids(raw['selectedProviders']),
      selection == null ? null : _ids(selection),
      states,
      raw['remainingInWindow'] is int && (raw['remainingInWindow'] as int) >= 0
          ? raw['remainingInWindow'] as int
          : null,
      _date(raw['nextAllowedAt']),
      raw['stopped'] == true,
      raw['available'] == true,
    );
  }

  final List<String> allowed, defaults, hostSelected;
  List<String>? configuration;
  final Map<String, Map> states;
  final int? remaining;
  final DateTime? nextAllowedAt;
  final bool stopped, available;
  bool _defaultEdited = false;
  bool get followsDefault => configuration == null;
  List<String> get selected =>
      (configuration ?? (_defaultEdited ? defaults : hostSelected)).where(allowed.contains).toList();
  bool get hasUnavailableSelection => (configuration ?? defaults).any((id) => !allowed.contains(id));

  void follow(bool value) {
    _defaultEdited = true;
    configuration = value ? null : List.of(defaults.where(allowed.contains));
  }

  void enable(String id, bool value) {
    if (!allowed.contains(id) || followsDefault) return;
    final next = selected;
    if (value && !next.contains(id)) next.add(id);
    if (!value) next.remove(id);
    configuration = next;
  }

  void move(String id, int delta) {
    if (followsDefault) return;
    final next = selected;
    final index = next.indexOf(id), target = index + delta;
    if (index < 0 || target < 0 || target >= next.length) return;
    next.insert(target, next.removeAt(index));
    configuration = next;
  }
}

class OwnerPublicSearchSection extends StatelessWidget {
  const OwnerPublicSearchSection({super.key, required this.draft, required this.enabled, required this.changed});
  final OwnerPublicSearchDraft draft;
  final bool enabled;
  final VoidCallback changed;

  (String, Color) _state(BuildContext context, Map? source) {
    final colors = Theme.of(context).colorScheme;
    final state = source?['state'];
    return switch (state) {
      'candidates-returned' => (_s('曾返回相关候选，正文未核', 'Relevant candidates returned; page unverified'), colors.primary),
      'poor-results' => (_s('最近结果不足', 'Recent results insufficient'), colors.tertiary),
      'rate-limited' => (_s('限流冷却中', 'Rate limited'), colors.tertiary),
      'unavailable' => (_s('最近连接失败', 'Recent connection failed'), colors.error),
      'unauthorized' => (_s('未获服务授权', 'Provider access denied'), colors.error),
      'invalid_response' => (_s('最近响应异常', 'Invalid response'), colors.error),
      'timeout' => (_s('最近查询超时', 'Recent search timed out'), colors.error),
      _ => (_s('尚未实测 · 未知', 'Not yet verified'), colors.onSurfaceVariant),
    };
  }

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme, text = Theme.of(context).textTheme;
    final selected = draft.selected;
    final rows = [...selected, ...draft.allowed.where((v) => !selected.contains(v))];
    return Card(
      key: const ValueKey('owner-search-routes'),
      margin: const EdgeInsets.only(top: 4, bottom: 16),
      elevation: 0,
      color: colors.surfaceContainerLow,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(16),
        side: BorderSide(color: colors.outlineVariant),
      ),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(12, 14, 12, 10),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(_s('公开搜索来源', 'Public search sources'), style: text.titleMedium),
            const SizedBox(height: 5),
            Text(
              _s(
                '只向所选第三方发送获准的必要公开关键词。按顺序使用来源；免费源也可能限流。不会自动开通收费。',
                'Only authorized, necessary public queries reach selected services. Sources run in order; even free services may rate-limit. Paid access is not enabled automatically.',
              ),
              style: text.bodySmall,
            ),
            const SizedBox(height: 4),
            if (!enabled || draft.stopped || !draft.available)
              Text(
                !enabled
                    ? _s('联网搜索总开关已关闭；本处仅编辑来源。', 'Global search is off; these controls edit sources only.')
                    : draft.stopped
                    ? _s('宿主已暂停搜索。', 'Search is paused by host.')
                    : _s('宿主搜索当前不可用。', 'Host search is not available.'),
                style: text.bodySmall?.copyWith(color: colors.error),
              ),
            SwitchListTile.adaptive(
              key: const ValueKey('owner-search-defaults'),
              contentPadding: EdgeInsets.zero,
              title: Text(_s('跟随宿主默认顺序', 'Follow host default order')),
              value: draft.followsDefault,
              onChanged: (value) {
                draft.follow(value);
                changed();
              },
            ),
            if (draft.remaining != null)
              Text(
                _s(
                  '宿主当前窗口剩余 ${draft.remaining} 次；供应商限额另计。',
                  'Host window: ${draft.remaining} left; provider limits are separate.',
                ),
                style: text.bodySmall,
              )
            else
              Text(_s('搜索余额未核实。', 'Remaining searches unverified.'), style: text.bodySmall),
            if (draft.nextAllowedAt case final date?)
              Text(
                _s('下一次宿主准入：${_time(context, date)}', 'Next host admission: ${_time(context, date)}'),
                style: text.bodySmall,
              ),
            if (draft.hasUnavailableSelection)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 6),
                child: Text(
                  _s(
                    '已有来源当前不被宿主允许，不会自动替换为其他来源。',
                    'A configured source is not currently allowed by the host. No replacement is assumed.',
                  ),
                  style: text.bodySmall?.copyWith(color: colors.tertiary),
                ),
              ),
            if (selected.isEmpty)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 8),
                child: Text(_s('未选任何来源 · 搜索不会外发', 'No source selected · no external search'), style: text.bodyMedium),
              ),
            if (!draft.followsDefault && draft.allowed.isNotEmpty)
              Text(
                _s('勾选来源，使用上下箭头调整优先级。', 'Select sources and use the arrows to change priority.'),
                style: text.bodySmall,
              ),
            for (final id in rows) ...[
              const Divider(height: 16),
              _row(context, id, selected.indexOf(id), selected.length),
            ],
          ],
        ),
      ),
    );
  }

  Widget _row(BuildContext context, String id, int index, int count) {
    final s = draft.states[id];
    final (status, color) = _state(context, s);
    final theme = Theme.of(context), text = theme.textTheme;
    final observed = _date(s?['observedAt']), retry = _date(s?['retryAt']);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          children: [
            if (!draft.followsDefault)
              Checkbox(
                key: ValueKey('owner-search-check-$id'),
                value: index >= 0,
                onChanged: (value) {
                  draft.enable(id, value == true);
                  changed();
                },
              )
            else
              Padding(
                padding: const EdgeInsets.only(right: 10),
                child: Icon(index >= 0 ? Icons.check_circle_outline : Icons.radio_button_unchecked, size: 20),
              ),
            Expanded(child: Text(index >= 0 ? '${index + 1}. ${_label(id)}' : _label(id), style: text.titleSmall)),
            if (!draft.followsDefault && index >= 0) ...[
              IconButton(
                key: ValueKey('owner-search-up-$id'),
                tooltip: _s('上移', 'Move up'),
                onPressed: index > 0
                    ? () {
                        draft.move(id, -1);
                        changed();
                      }
                    : null,
                icon: const Icon(Icons.keyboard_arrow_up),
              ),
              IconButton(
                key: ValueKey('owner-search-down-$id'),
                tooltip: _s('下移', 'Move down'),
                onPressed: index < count - 1
                    ? () {
                        draft.move(id, 1);
                        changed();
                      }
                    : null,
                icon: const Icon(Icons.keyboard_arrow_down),
              ),
            ],
          ],
        ),
        Text(_description(id), style: text.bodySmall),
        const SizedBox(height: 3),
        Text(
          status,
          key: ValueKey('owner-search-state-$id'),
          style: text.bodySmall?.copyWith(color: color),
        ),
        if (observed != null)
          Text(
            _s('最近核验 ${_time(context, observed)}', 'Last checked ${_time(context, observed)}'),
            style: text.bodySmall,
          ),
        if (retry != null)
          Text(_s('冷却至 ${_time(context, retry)}', 'Retry after ${_time(context, retry)}'), style: text.bodySmall),
      ],
    );
  }
}
