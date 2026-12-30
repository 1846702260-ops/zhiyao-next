// Real private rich app page. Native chrome owns all permissions, revisions,
// rollback and the only Host connection. The generated presentation is
// optional and never receives credentials or native UI authority.
import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../state/hosts_state.dart';
import '../chat/dsh_ui/dsh_ui_app_session.dart' show dshAppWebViewSupported;
import 'rich_space_api.dart';
import 'rich_space_renderer.dart';
import 'space_api.dart';
import 'space_strings.dart';

Future<void> openRichSpace(BuildContext context, String id) => Navigator.of(
  context,
  rootNavigator: true,
).push(MaterialPageRoute<void>(builder: (_) => RichSpacePage(spaceId: id)));

class RichSpacePage extends ConsumerStatefulWidget {
  const RichSpacePage({super.key, required this.spaceId});
  final String spaceId;
  @override
  ConsumerState<RichSpacePage> createState() => _RichSpacePageState();
}

class _RichSpacePageState extends ConsumerState<RichSpacePage> {
  late final HostRef _host;
  @override
  void initState() {
    super.initState();
    _host = ref.read(activeHostProvider);
  }

  @override
  Widget build(BuildContext context) {
    final current = ref.watch(activeHostProvider), api = ref.watch(spacesApiProvider);
    if (current != _host) {
      return Scaffold(
        appBar: AppBar(title: Text(spText(context, '小应用', 'Mini app'))),
        body: Center(child: Text(spText(context, '宿主已切换，请返回重新打开。', 'Host changed. Reopen this Space.'))),
      );
    }
    return _RichSurface(key: ObjectKey(api), api: api, spaceId: widget.spaceId, boundHost: _host);
  }
}

class _RichSurface extends StatefulWidget {
  const _RichSurface({super.key, required this.api, required this.spaceId, required this.boundHost});
  final HostRef boundHost;
  final SpacesApi api;
  final String spaceId;
  @override
  State<_RichSurface> createState() => _RichSurfaceState();
}

class _RichSurfaceState extends State<_RichSurface> {
  RichSpaceApp? _app;
  Object? _error, _lastWriteError;
  Map<String, Object?>? _uncertain;
  late final AppLifecycleListener _lifecycle;
  Timer? _timer;
  bool _foreground = true, _loading = false, _saving = false, _records = false, _renderError = false, _missing = false;
  int _generation = 0, _renderGeneration = 0;
  final Set<String> _runtimeReports = {};
  final ScrollController _permissionsScroll = ScrollController();
  bool get _visible => mounted && _foreground && (ModalRoute.of(context)?.isCurrent ?? true);
  String tr(String zh, String en) => spText(context, zh, en);
  @override
  void initState() {
    super.initState();
    _foreground =
        WidgetsBinding.instance.lifecycleState == null ||
        WidgetsBinding.instance.lifecycleState == AppLifecycleState.resumed;
    _lifecycle = AppLifecycleListener(
      onStateChange: (s) {
        if (!mounted) return;
        setState(() => _foreground = s == AppLifecycleState.resumed);
        if (_foreground) unawaited(_load());
      },
    );
    WidgetsBinding.instance.addPostFrameCallback((_) => unawaited(_load()));
    _timer = Timer.periodic(const Duration(seconds: 8), (_) {
      if (_visible && !_saving) unawaited(_load());
    });
  }

  bool _same(int gen) => mounted && gen == _generation;
  Future<void> _load() async {
    if (!_visible || _loading || _saving) return;
    _loading = true;
    final gen = _generation;
    try {
      final raw = await widget.api.readRich(widget.spaceId);
      if (!_same(gen)) return;
      if (raw['app'] == null) {
        setState(() {
          _app = null;
          _missing = true;
          _error = null;
        });
        return;
      }
      final result = RichSpaceApp.decode(raw);
      _install(result);
    } catch (e) {
      if (_same(gen)) setState(() => _error = e);
    } finally {
      _loading = false;
    }
  }

  void _install(RichSpaceApp app) {
    if (!mounted) return;
    final old = _app;
    setState(() {
      if (old == null ||
          old.appRevision != app.appRevision ||
          old.sourceHash != app.sourceHash ||
          old.runScripts != app.runScripts) {
        _renderGeneration++;
        _renderError = false;
      }
      _app = app;
      _missing = false;
      _error = null;
    });
  }

  Future<RichSpaceApp> _submit(Map<String, Object?> fields, {bool retry = false}) async {
    final app = _app;
    if (app == null || _saving || !_visible || app.space.archived || (_uncertain != null && !retry))
      throw StateError('write blocked');
    final payload = retry
        ? _uncertain!
        : {
            'requestId': newSpaceRequestId(),
            'expectedRevision': app.space.revision,
            'expectedAppRevision': app.appRevision,
            ...fields,
          };
    final gen = ++_generation;
    setState(() => _saving = true);
    try {
      final result = RichSpaceApp.decode(await widget.api.actionRich(widget.spaceId, payload));
      if (!_same(gen)) throw StateError('retired page');
      _uncertain = null;
      _lastWriteError = null;
      _install(result);
      return result;
    } catch (e) {
      if (_same(gen)) {
        // Only explicit HTTP rejection proves no ambiguous response.
        setState(() {
          _error = e;
          _lastWriteError = e;
          _uncertain = e is SpaceException && e.status != null && e.status! < 500 ? null : payload;
        });
      }
      rethrow;
    } finally {
      if (_same(gen)) {
        setState(() => _saving = false);
        if (_uncertain == null && _error != null) unawaited(_load());
      }
    }
  }

  Future<RichSpaceApp> _interactive(RichSpaceApp expected, List<Map<String, Object?>> ops) async {
    final a = _app;
    if (a == null ||
        a.appRevision != expected.appRevision ||
        a.dataRevision != expected.dataRevision ||
        a.sourceHash != expected.sourceHash ||
        a.space.revision != expected.space.revision ||
        !a.runScripts ||
        !a.interactiveWrite ||
        _records ||
        !_visible)
      throw StateError('renderer no longer authorized');
    // interactive is set by trusted native chrome and cannot be supplied by JS.
    return _submit({'action': 'mutate', 'interactive': true, 'operations': a.operations(ops)});
  }

  Future<void> _ownerAction(Map<String, Object?> fields) async {
    try {
      await _submit(fields);
    } catch (_) {}
  }

  Widget _guardDialog(BuildContext ctx, WidgetRef ref, WidgetBuilder builder) {
    if (ref.watch(activeHostProvider) != widget.boundHost || !identical(ref.watch(spacesApiProvider), widget.api)) {
      return AlertDialog(
        title: Text(spText(ctx, '连接已切换', 'Connection changed')),
        content: Text(spText(ctx, '旧操作已取消，请关闭后重新打开。', 'Old operation retired. Reopen the Space.')),
        actions: [TextButton(onPressed: () => Navigator.pop(ctx), child: Text(spText(ctx, '关闭', 'Close')))],
      );
    }
    return builder(ctx);
  }

  Future<T?> _ownedDialog<T>({required WidgetBuilder builder}) => showDialog<T>(
    context: context,
    builder: (ctx) => Consumer(builder: (ctx, ref, _) => _guardDialog(ctx, ref, builder)),
  );
  Future<T?> _ownedSheet<T>({required WidgetBuilder builder}) => showModalBottomSheet<T>(
    context: context,
    builder: (ctx) => Consumer(builder: (ctx, ref, _) => _guardDialog(ctx, ref, builder)),
  );
  // This is a native client's rendering observation, not an assertion that
  // generated code is correct. It is never accepted as authorization.
  void _reportRuntime(RichSpaceApp expected, String state) {
    final app = _app;
    if (app == null ||
        !mounted ||
        !_visible ||
        app.space.archived ||
        app.appRevision != expected.appRevision ||
        app.sourceHash != expected.sourceHash)
      return;
    final key = '${app.appRevision}:${app.sourceHash}:$state';
    if (!_runtimeReports.add(key)) return;
    unawaited(
      widget.api
          .actionRich(widget.spaceId, {
            'action': 'runtime-state',
            'requestId': newSpaceRequestId(),
            'expectedRevision': app.space.revision,
            'expectedAppRevision': app.appRevision,
            'sourceHash': app.sourceHash,
            'runtimeStatus': state,
          })
          .then<void>((_) {})
          .catchError((_) {}),
    );
  }

  Future<void> _configure(RichSpaceApp app, String flag, bool enabled) async {
    // Owner may choose once per space. No script-driven permission dialogs.
    if (enabled) {
      final confirmed = await _ownedDialog<bool>(
        builder: (ctx) => AlertDialog(
          scrollable: true,
          title: Text(
            flag == 'interactiveWrite'
                ? tr('允许小应用修改记录？', 'Allow app to edit records?')
                : flag == 'workPublish'
                ? tr('允许指定Work发布代码？', 'Allow authorized Work to publish code?')
                : tr('运行小应用脚本？', 'Run mini-app scripts?'),
          ),
          content: Text(
            flag == 'interactiveWrite'
                ? tr(
                    '仅此空间。应用中的脚本可在此空间新增、修改或删除记录（包括自动操作）。不会获得网络、账号、文件或其他空间权限。你可以随时关闭。',
                    'Only this Space. Its scripts may add, edit or delete records, including automatically. No network, account, file or other Space access. Revoke at any time.',
                  )
                : flag == 'workPublish'
                ? tr(
                    '还需要空间的Work更新权限，以及主Chat实际派发的指定Work单次授权。只允许该任务提交这个小应用的代码版本。随时可以撤销。',
                    'Requires Space Work-edit permission and a single-use grant for a specific actual Work task dispatched by main Chat. Only that task may publish this app version. Revoke at any time.',
                  )
                : tr(
                    '脚本将在独立隔离页面中运行，仅能查看本空间数据；不会获得其他功能权限。',
                    'Scripts run in an isolated view of this Space only. Other permissions are not granted.',
                  ),
          ),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text(tr('取消', 'Cancel'))),
            FilledButton(onPressed: () => Navigator.pop(ctx, true), child: Text(tr('允许', 'Allow'))),
          ],
        ),
      );
      if (confirmed != true || !mounted || _app?.space.revision != app.space.revision) return;
    }
    await _ownerAction({
      'action': 'configure',
      'permissions': {flag: enabled},
    });
  }

  Future<void> _export(RichSpaceApp app) async {
    final yes = await _ownedDialog<bool>(
      builder: (ctx) => AlertDialog(
        title: Text(tr('导出当前小应用？', 'Export current mini app?')),
        content: Text(
          tr(
            '将应用代码和历史版本、数据结构及保留的记录备份复制到系统剪贴板（含隐藏和已删除记录）。数据可能包含私人内容，不会自动外发。',
            'Copy app source and code history, schema and retained records, including hidden and deleted records, to the system clipboard. It may contain private content; not sent externally.',
          ),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text(tr('取消', 'Cancel'))),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: Text(tr('复制', 'Copy'))),
        ],
      ),
    );
    if (yes != true || !mounted || !_visible) return;
    final gen = _generation;
    try {
      final raw = await widget.api.exportRich(widget.spaceId);
      final actual = RichSpaceApp.decode(raw);
      if (!_same(gen) || !_visible || actual.space.id != app.space.id) return;
      final clean = {
        'format': 'zy-rich-space-export/1',
        'space': {'id': actual.space.id, 'title': actual.space.title},
        'appRevision': actual.appRevision,
        'sourceHash': actual.sourceHash,
        'source': actual.source,
        'schema': {'collections': actual.collections.map((c) => c.toJson()).toList()},
        'records': actual.records.map((k, rs) => MapEntry(k, rs.map((r) => r.toJson()).toList())),
        'deletedIds': actual.deletedIds,
        'backup': ownerRichBackup(raw['backup']),
      };
      await Clipboard.setData(ClipboardData(text: const JsonEncoder.withIndent('  ').convert(clean)));
      if (mounted)
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(tr('已复制应用和完整记录备份', 'App and retained record backup copied'))));
    } catch (e) {
      if (_same(gen)) setState(() => _error = e);
    }
  }

  Future<void> _versions(RichSpaceApp app) async {
    final chosen = await _ownedSheet<RichSpaceVersion>(
      builder: (ctx) => SafeArea(
        child: ListView(
          shrinkWrap: true,
          padding: const EdgeInsets.all(16),
          children: [
            Text(
              tr('应用代码版本（回滚不删除记录）', 'App versions (rollback preserves records)'),
              style: Theme.of(ctx).textTheme.titleLarge,
            ),
            for (final v in app.versions)
              ListTile(
                title: Text('V${v.revision} · ${v.hash.substring(0, v.hash.length.clamp(0, 8))}'),
                subtitle: Text(v.createdAt?.toString() ?? ''),
                trailing: v.revision == app.appRevision ? const Icon(Icons.check) : const Icon(Icons.undo),
                onTap: v.revision == app.appRevision ? null : () => Navigator.pop(ctx, v),
              ),
          ],
        ),
      ),
    );
    if (chosen == null || !mounted || _app?.appRevision != app.appRevision) return;
    final yes = await _ownedDialog<bool>(
      builder: (ctx) => AlertDialog(
        title: Text(tr('回滚到代码 V${chosen.revision}？', 'Restore app code V${chosen.revision}?')),
        content: Text(
          tr(
            '宿主会保留业务记录并校验结构。若版本不兼容，操作将被拒绝。',
            'The Host preserves records and validates schema. Incompatible rollback is refused.',
          ),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text(tr('取消', 'Cancel'))),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: Text(tr('回滚', 'Restore'))),
        ],
      ),
    );
    if (yes == true && mounted && _app?.space.revision == app.space.revision)
      await _ownerAction({'action': 'rollback', 'versionRevision': chosen.revision});
  }

  Future<void> _edit(RichSpaceApp app, RichSpaceCollection collection, RichSpaceRecord? row) async {
    final values = await _ownedDialog<Map<String, Object?>>(
      builder: (_) => _RecordDialog(collection: collection, row: row),
    );
    if (values == null || !mounted || _app?.space.revision != app.space.revision) return;
    await _ownerAction({
      'action': 'mutate',
      'interactive': false,
      'operations': [
        {
          'op': row == null ? 'insert' : 'update',
          'collectionId': collection.id,
          if (row != null) 'recordId': row.id,
          'values': values,
        },
      ],
    });
  }

  Future<void> _delete(RichSpaceApp app, RichSpaceCollection c, RichSpaceRecord record) async {
    final yes = await _ownedDialog<bool>(
      builder: (ctx) => AlertDialog(
        title: Text(tr('删除这条记录？', 'Delete this record?')),
        content: Text(tr('仅影响此空间中的选定记录。', 'Only the selected record in this Space is affected.')),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text(tr('取消', 'Cancel'))),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: Text(tr('删除', 'Delete'))),
        ],
      ),
    );
    if (yes == true && mounted && _app?.space.revision == app.space.revision)
      await _ownerAction({
        'action': 'mutate',
        'interactive': false,
        'operations': [
          {'op': 'delete', 'collectionId': c.id, 'recordId': record.id},
        ],
      });
  }

  String _failure(Object e) {
    if (e is SpaceException) {
      if (e.conflict)
        return tr('宿主版本已更新，已重新读取；请核对后重试。', 'The Host revision changed. Review current data before retrying.');
      if (e.status == 403) return tr('主人授权已关闭，未写入。', 'Owner permission denied; not saved.');
      if (e.status == 404) return tr('此宿主或版本未提供小应用。', 'Rich apps are unavailable on this Host/version.');
      if (e.status == 400) return tr('操作与数据结构不兼容，未写入。', 'Operation does not match schema; not saved.');
    }
    return tr('请求结果尚未确认。', 'Request result is not confirmed.');
  }

  Widget _nativeRecords(RichSpaceApp app) {
    final locked = _saving || _uncertain != null || app.space.archived;
    return ListView(
      padding: const EdgeInsets.fromLTRB(14, 8, 14, 24),
      children: [
        Text(tr('原生数据 · 不执行脚本', 'Native records · no scripts'), style: Theme.of(context).textTheme.titleMedium),
        if (app.collections.isEmpty) Text(tr('此应用尚无数据集合。', 'This app has no data collections yet.')),
        for (final c in app.collections)
          Card(
            child: Padding(
              padding: const EdgeInsets.all(12),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      Expanded(child: Text(c.label, style: Theme.of(context).textTheme.titleMedium)),
                      IconButton(
                        key: ValueKey('rich-add-${c.id}'),
                        tooltip: tr('新增记录', 'Add record'),
                        onPressed: locked ? null : () => _edit(app, c, null),
                        icon: const Icon(Icons.add_circle_outline),
                      ),
                    ],
                  ),
                  for (final r in app.records[c.id] ?? <RichSpaceRecord>[])
                    ListTile(
                      key: ValueKey('rich-row-${r.id}'),
                      contentPadding: EdgeInsets.zero,
                      title: Text(
                        c.fields.map((f) => '${f.label}: ${_display(r.values[f.id])}').join('\n'),
                        maxLines: 6,
                        overflow: TextOverflow.ellipsis,
                      ),
                      onTap: locked ? null : () => _edit(app, c, r),
                      trailing: IconButton(
                        tooltip: tr('删除', 'Delete'),
                        onPressed: locked ? null : () => _delete(app, c, r),
                        icon: const Icon(Icons.delete_outline),
                      ),
                    ),
                  if ((app.records[c.id] ?? []).isEmpty) Text(tr('暂无记录', 'No records')),
                  if ((app.deletedIds[c.id] ?? []).isNotEmpty)
                    ExpansionTile(
                      title: Text(tr('已删除记录', 'Deleted records')),
                      children: [
                        for (final id in app.deletedIds[c.id]!)
                          ListTile(
                            title: Text(id),
                            trailing: TextButton(
                              key: ValueKey('rich-restore-$id'),
                              onPressed: locked
                                  ? null
                                  : () => _ownerAction({
                                      'action': 'mutate',
                                      'interactive': false,
                                      'operations': [
                                        {'op': 'restore', 'collectionId': c.id, 'recordId': id},
                                      ],
                                    }),
                              child: Text(tr('恢复', 'Restore')),
                            ),
                          ),
                      ],
                    ),
                ],
              ),
            ),
          ),
      ],
    );
  }

  @override
  Widget build(BuildContext context) {
    final app = _app;
    final supported = dshAppWebViewSupported;
    final showingRecords = _records || !supported || app?.runScripts != true || app?.space.archived == true;
    return Scaffold(
      appBar: AppBar(
        title: Text(app?.space.title ?? tr('小应用', 'Mini app'), overflow: TextOverflow.ellipsis),
        actions: [
          IconButton(
            tooltip: tr('从宿主刷新', 'Read from Host'),
            onPressed: _saving ? null : () => unawaited(_load()),
            icon: const Icon(Icons.refresh),
          ),
          if (app != null)
            PopupMenuButton<String>(
              onSelected: (v) {
                if (v == 'versions') unawaited(_versions(app));
                if (v == 'export') unawaited(_export(app));
                if (v == 'retry') {
                  setState(() {
                    _renderGeneration++;
                    _renderError = false;
                  });
                }
              },
              itemBuilder: (_) => [
                PopupMenuItem(
                  value: 'versions',
                  enabled: !_saving && _uncertain == null,
                  child: Text(tr('应用版本与回滚', 'App versions & rollback')),
                ),
                PopupMenuItem(
                  value: 'export',
                  enabled: !_saving && _uncertain == null,
                  child: Text(tr('导出当前应用', 'Export current app')),
                ),
                PopupMenuItem(value: 'retry', child: Text(tr('重新运行应用', 'Restart renderer'))),
              ],
            ),
        ],
      ),
      body: app == null
          ? Center(
              child: _missing
                  ? Text(tr('这个空间尚未发布小应用。', 'No mini app published in this Space.'))
                  : _error != null
                  ? Text(_failure(_error!))
                  : const CircularProgressIndicator(),
            )
          : SafeArea(
              top: false,
              child: LayoutBuilder(
                builder: (context, viewport) => Column(
                  children: [
                    Padding(
                      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 3),
                      child: Row(
                        children: [
                          Expanded(
                            child: Text(
                              'V${app.appRevision} · ${tr('数据', 'Data')} ${app.dataRevision}',
                              style: Theme.of(context).textTheme.labelMedium,
                            ),
                          ),
                          TextButton.icon(
                            key: const ValueKey('rich-toggle-records'),
                            onPressed: supported && app.runScripts && !app.space.archived
                                ? () => setState(() => _records = !_records)
                                : null,
                            icon: Icon(showingRecords ? Icons.web_asset : Icons.table_rows_outlined),
                            label: Text(showingRecords ? tr('打开小应用', 'Open app') : tr('查看数据', 'Records')),
                          ),
                        ],
                      ),
                    ),
                    // Large text and short screens must not let expanded permissions
                    // consume the whole viewport or displace the app's data/render surface.
                    ConstrainedBox(
                      constraints: BoxConstraints(maxHeight: (viewport.maxHeight * 0.55).clamp(0.0, 360.0).toDouble()),
                      child: Scrollbar(
                        controller: _permissionsScroll,
                        child: SingleChildScrollView(
                          controller: _permissionsScroll,
                          primary: false,
                          child: ExpansionTile(
                            key: const PageStorageKey('rich-space-permissions'),
                            dense: true,
                            tilePadding: const EdgeInsets.symmetric(horizontal: 12),
                            title: Text(tr('小应用权限', 'Mini app permissions')),
                            subtitle: Text(
                              '${app.runScripts ? tr('脚本已启用', 'Scripts on') : tr('脚本已关闭', 'Scripts off')} · ${app.interactiveWrite ? tr('可写入记录', 'Writes allowed') : tr('仅查看', 'Read only')}',
                            ),
                            children: [
                              SwitchListTile(
                                key: const ValueKey('rich-script-switch'),
                                title: Text(tr('运行隔离脚本', 'Run isolated scripts')),
                                value: app.runScripts,
                                onChanged: _saving || app.space.archived || _uncertain != null
                                    ? null
                                    : (v) => unawaited(_configure(app, 'runScripts', v)),
                              ),
                              SwitchListTile(
                                key: const ValueKey('rich-write-switch'),
                                title: Text(tr('允许应用修改此空间记录', 'Allow app to edit this Space')),
                                value: app.interactiveWrite,
                                onChanged: _saving || app.space.archived || _uncertain != null || !app.runScripts
                                    ? null
                                    : (v) => unawaited(_configure(app, 'interactiveWrite', v)),
                              ),
                              SwitchListTile(
                                key: const ValueKey('rich-work-publish-switch'),
                                title: Text(tr('允许指定Work发布小应用代码', 'Allow authorized Work to publish app code')),
                                subtitle: Text(
                                  tr('另需空间Work权限与单次任务授权', 'Also requires Work-edit and a single-use task grant'),
                                ),
                                value: app.workPublish,
                                onChanged: _saving || app.space.archived || _uncertain != null
                                    ? null
                                    : (v) => unawaited(_configure(app, 'workPublish', v)),
                              ),
                              Text(
                                tr(
                                  '仅当前空间；禁止网络、文件及其他原生能力。',
                                  'This Space only; no network, files or native capabilities.',
                                ),
                              ),
                            ],
                          ),
                        ),
                      ),
                    ),
                    if (_saving) const LinearProgressIndicator(),
                    if (_error != null || _lastWriteError != null || _uncertain != null || _renderError || !supported)
                      Padding(
                        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 4),
                        child: Row(
                          children: [
                            Expanded(
                              child: Text(
                                _uncertain != null
                                    ? tr('写入结果未知，已暂停后续写入。', 'Unknown write outcome. Further writes paused.')
                                    : _lastWriteError != null || _error != null
                                    ? _failure(_lastWriteError ?? _error!)
                                    : _renderError
                                    ? tr('应用渲染异常，可查看原生数据或重新运行。', 'Renderer error. Open native records or restart.')
                                    : tr(
                                        '当前设备没有安全WebView，改用原生数据。',
                                        'No secure WebView on this device; using native records.',
                                      ),
                                style: Theme.of(context).textTheme.labelMedium,
                              ),
                            ),
                            if (_uncertain != null)
                              TextButton(
                                key: const ValueKey('rich-retry-write'),
                                onPressed: _saving
                                    ? null
                                    : () async {
                                        try {
                                          await _submit({}, retry: true);
                                        } catch (_) {}
                                      },
                                child: Text(tr('同请求重试', 'Retry same request')),
                              ),
                          ],
                        ),
                      ),
                    Expanded(
                      child: showingRecords
                          ? _nativeRecords(app)
                          : RichSpaceRenderer(
                              key: ValueKey('${app.space.id}:${app.appRevision}:${app.sourceHash}:$_renderGeneration'),
                              app: app,
                              active: _visible && !_records,
                              onMutate: _interactive,
                              onRuntimeError: () {
                                if (mounted) setState(() => _renderError = true);
                                _reportRuntime(app, 'failed');
                              },
                              onRuntimeReady: () => _reportRuntime(app, 'ready'),
                            ),
                    ),
                  ],
                ),
              ),
            ),
    );
  }

  @override
  void dispose() {
    _generation++;
    _timer?.cancel();
    _lifecycle.dispose();
    _permissionsScroll.dispose();
    super.dispose();
  }
}

String _display(Object? value) => value == null
    ? '—'
    : value is Map || value is List
    ? jsonEncode(value)
    : value.toString();

class _RecordDialog extends StatefulWidget {
  const _RecordDialog({required this.collection, this.row});
  final RichSpaceCollection collection;
  final RichSpaceRecord? row;
  @override
  State<_RecordDialog> createState() => _RecordDialogState();
}

class _RecordDialogState extends State<_RecordDialog> {
  final _controllers = <String, TextEditingController>{};
  final _flags = <String, bool>{};
  String? _error;
  @override
  void initState() {
    super.initState();
    for (final f in widget.collection.fields) {
      final value = widget.row?.values[f.id] ?? f.initial;
      if (f.type == 'boolean') {
        _flags[f.id] = value == true;
      } else {
        _controllers[f.id] = TextEditingController(
          text: value == null
              ? ''
              : f.type == 'json'
              ? jsonEncode(value)
              : value.toString(),
        );
      }
    }
  }

  void _save() {
    try {
      final values = <String, Object?>{};
      for (final f in widget.collection.fields) {
        Object? v;
        if (f.type == 'boolean') {
          v = _flags[f.id];
        } else {
          final raw = _controllers[f.id]!.text;
          if (raw.isEmpty) {
            v = f.type == 'string' ? (f.required ? throw const FormatException('required') : null) : null;
          } else {
            v = switch (f.type) {
              'number' => num.parse(raw),
              'json' => jsonDecode(raw),
              _ => raw,
            };
          }
        }
        values[f.id] = f.checked(v);
      }
      Navigator.pop(context, values);
    } catch (_) {
      setState(() => _error = spText(context, '请检查必填字段及数据类型。', 'Check required fields and data types.'));
    }
  }

  @override
  Widget build(BuildContext context) => AlertDialog(
    title: Text(widget.row == null ? spText(context, '新增记录', 'Add record') : spText(context, '编辑记录', 'Edit record')),
    content: SizedBox(
      width: 420,
      child: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            for (final f in widget.collection.fields)
              if (f.type == 'boolean')
                SwitchListTile(
                  title: Text(f.label),
                  value: _flags[f.id]!,
                  onChanged: (v) => setState(() => _flags[f.id] = v),
                )
              else
                Padding(
                  padding: const EdgeInsets.only(bottom: 8),
                  child: TextField(
                    key: ValueKey('rich-field-${f.id}'),
                    controller: _controllers[f.id],
                    decoration: InputDecoration(
                      labelText: '${f.label}${f.required ? ' *' : ''}',
                      helperText: f.type == 'date'
                          ? 'YYYY-MM-DD'
                          : f.type == 'json'
                          ? 'JSON'
                          : null,
                    ),
                    maxLines: f.type == 'json' ? 3 : 1,
                    keyboardType: f.type == 'number'
                        ? const TextInputType.numberWithOptions(decimal: true, signed: true)
                        : TextInputType.text,
                  ),
                ),
            if (_error != null) Text(_error!, style: TextStyle(color: Theme.of(context).colorScheme.error)),
          ],
        ),
      ),
    ),
    actions: [
      TextButton(onPressed: () => Navigator.pop(context), child: Text(spText(context, '取消', 'Cancel'))),
      FilledButton(
        key: const ValueKey('rich-native-save'),
        onPressed: _save,
        child: Text(spText(context, '保存', 'Save')),
      ),
    ],
  );
  @override
  void dispose() {
    for (final c in _controllers.values) {
      c.dispose();
    }
    super.dispose();
  }
}
