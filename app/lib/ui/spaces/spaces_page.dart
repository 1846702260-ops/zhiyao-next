// A single owner-authoritative Spaces view. It contains no WebView or
// arbitrary model script; typed data becomes existing native dsh-ui widgets.
import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../state/hosts_state.dart';
import '../chat/dsh_ui/dsh_ui_block.dart';
import '../companion/muse_main_chat_api.dart';
import '../features/schedules_page.dart';
import 'space_api.dart';
import 'rich_space_page.dart';
import 'space_record_editor.dart';
import 'space_strings.dart';
export 'space_strings.dart' show spText;

String _time(BuildContext context, DateTime? value) {
  if (value == null) return spText(context, '暂无', 'Not yet');
  final local = MaterialLocalizations.of(context);
  return '${local.formatShortDate(value)} ${local.formatTimeOfDay(TimeOfDay.fromDateTime(value))}';
}

String spaceError(BuildContext context, Object error) {
  if (error is SpaceException) {
    if (error.code == 'zy/space-capacity') return spText(context, '空间数量或数据容量已达上限。', 'Space capacity reached.');
    if (error.code == 'zy/space-schedule-required')
      return spText(context, '须先绑定真实原生日程。', 'Bind an existing native schedule first.');
    if (error.code == 'zy/space-schedule-conflict')
      return spText(context, '此日程已绑定另一个空间。', 'This schedule is already bound to another Space.');
    if (error.code == 'zy/space-invalid')
      return spText(context, '空间内容不符合数据格式或大小限制。', 'Space data format or size limit exceeded.');
    if (error.code == 'zy/space-forbidden')
      return spText(context, '此空间操作未获得主人授权。', 'This Space action is not authorized.');
    if (error.conflict) {
      return spText(
        context,
        '空间已在其他设备更新，请查看最新内容后再操作。',
        'Space changed on another device. Review the latest version first.',
      );
    }
    if (error.unsupported) return spText(context, '此版本的宿主暂不支持空间。', 'Spaces are not supported on this Host version.');
    if (error.missing) return spText(context, '找不到该空间，可能已被移除。', 'This space is no longer available.');
    if (error.code == 'owner-required' || error.status == 401 || error.status == 403) {
      return spText(context, '需要此宿主的主人认证。', 'Owner authentication is required.');
    }
    if (error.code == 'not-connected') return spText(context, '宿主未连接。', 'Host disconnected.');
  }
  return spText(context, '暂时无法确认空间状态，请重试。', 'Unable to verify Space state. Try again.');
}

String _refreshLabel(BuildContext context, Object? status) => switch (status) {
  'disabled' => spText(context, '已关闭', 'Off'),
  'configured' => spText(context, '已配置', 'Configured'),
  'paused' => spText(context, '已暂停', 'Paused'),
  'updated' => spText(context, '已刷新', 'Updated'),
  'failed' => spText(context, '刷新失败', 'Failed'),
  _ => spText(context, '未确认', 'Unverified'),
};
String _refreshFailure(BuildContext context, Object? code) => switch (code) {
  'zy/space-invalid' => spText(context, '内容不符合格式或大小限制', 'Invalid component or limit'),
  'zy/space-not-found' => spText(context, '空间内容已不存在', 'Space content unavailable'),
  'zy/space-capacity' => spText(context, '容量限制', 'Capacity reached'),
  'zy/space-forbidden' => spText(context, '当前授权不允许操作', 'Authorization does not permit this action'),
  _ => spText(context, '未确认具体原因', 'Reason unverified'),
};
Future<void> openOwnerSpaces(BuildContext context, {String? spaceId}) => Navigator.of(
  context,
  rootNavigator: true,
).push(MaterialPageRoute<void>(builder: (_) => OwnerSpacesPage(initialSpaceId: spaceId)));

class OwnerSpacesPage extends ConsumerStatefulWidget {
  const OwnerSpacesPage({super.key, this.initialSpaceId});
  final String? initialSpaceId;
  @override
  ConsumerState<OwnerSpacesPage> createState() => _OwnerSpacesPageState();
}

class _OwnerSpacesPageState extends ConsumerState<OwnerSpacesPage> {
  late final HostRef _host;
  @override
  void initState() {
    super.initState();
    _host = ref.read(activeHostProvider);
  }

  @override
  Widget build(BuildContext context) {
    final current = ref.watch(activeHostProvider);
    final api = ref.watch(spacesApiProvider);
    // Do not carry a private space id, data or pending mutation to a different
    // selected Host. A new visit is needed to see that Host's directory.
    if (current != _host) {
      return Scaffold(
        appBar: AppBar(title: Text(spText(context, '空间', 'Spaces'))),
        body: Center(child: Text(spText(context, '宿主已切换，请返回重新打开空间。', 'Host changed. Go back and reopen Spaces.'))),
      );
    }
    return _SpaceSurface(key: ObjectKey(api), api: api, initialSpaceId: widget.initialSpaceId, boundHost: _host);
  }
}

class _SpaceSurface extends StatefulWidget {
  const _SpaceSurface({super.key, required this.api, this.initialSpaceId, required this.boundHost});
  final HostRef boundHost;
  final SpacesApi api;
  final String? initialSpaceId;
  @override
  State<_SpaceSurface> createState() => _SpaceSurfaceState();
}

class _SpaceSurfaceState extends State<_SpaceSurface> {
  final _pollInterval = const Duration(seconds: 8);
  late final AppLifecycleListener _life;
  bool _foreground = true, _busy = false, _reading = false, _loaded = false;
  bool _showArchived = false;
  int _generation = 0;
  String? _selectedId;
  List<OwnerSpace> _rows = const [];
  OwnerSpace? _detail;
  Object? _error;
  String? _notice;
  Timer? _timer;
  Map<String, Object?>? _uncertain;

  bool get _visible => mounted && _foreground && (ModalRoute.of(context)?.isCurrent ?? true);

  @override
  void initState() {
    super.initState();
    _selectedId = widget.initialSpaceId;
    _foreground =
        WidgetsBinding.instance.lifecycleState == null ||
        WidgetsBinding.instance.lifecycleState == AppLifecycleState.resumed;
    _life = AppLifecycleListener(
      onStateChange: (state) {
        _foreground = state == AppLifecycleState.resumed;
        if (_foreground && _visible) unawaited(_load());
      },
    );
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) unawaited(_load());
    });
    _timer = Timer.periodic(_pollInterval, (_) {
      if (_visible && _uncertain == null) unawaited(_load());
    });
  }

  @override
  void dispose() {
    ++_generation;
    _timer?.cancel();
    _life.dispose();
    super.dispose();
  }

  bool _same(int generation) => mounted && generation == _generation;

  Future<void> _load({bool manual = false}) async {
    if (!_visible || _reading || _busy) return;
    final generation = _generation;
    final selected = _selectedId;
    _reading = true;
    if (manual) setState(() => _notice = null);
    try {
      // A detail visit reads only its own Space, not every private board.
      final rows = selected == null ? await widget.api.list() : null;
      final detail = selected == null ? null : await widget.api.read(selected);
      if (!_same(generation) || selected != _selectedId) return;
      setState(() {
        if (rows != null) _rows = rows;
        _detail = detail;
        _loaded = true;
        _error = null;
      });
    } catch (error) {
      if (!_same(generation) || selected != _selectedId) return;
      // No stale private content when we cannot prove owner connection.
      setState(() {
        _error = error;
        _detail = null;
        _rows = const [];
        _loaded = false;
      });
    } finally {
      _reading = false;
      // Selection can change during a slow list read; load the new selection
      // once rather than allowing a response from the old one to win.
      if (mounted && generation != _generation && !_busy) unawaited(_load());
    }
  }

  void _select(String? id) {
    if (_busy || _uncertain != null) return;
    setState(() {
      ++_generation;
      _selectedId = id;
      _detail = null;
      _error = null;
      _notice = null;
      if (id == null && _loaded) return;
    });
    unawaited(_load());
  }

  // Never imply an unknown mutation succeeded. A retry reuses exactly the old
  // request ID and payload, never silently resubmits against a fresh version.
  Future<void> _action(Map<String, Object?> action, {bool retry = false}) async {
    if (!_visible || _busy || (!retry && _uncertain != null)) return;
    final generation = ++_generation;
    final payload = retry ? action : {'requestId': newSpaceRequestId(), ...action};
    setState(() {
      _busy = true;
      _notice = null;
      _uncertain = null;
    });
    try {
      final result = await widget.api.action(payload);
      if (!_same(generation)) return;
      // A mutation response is not sufficient if its persistence hasn't been
      // read back; verify authoritatively before showing the changed state.
      final readback = await widget.api.read(result.id);
      if (!_same(generation)) return;
      if (readback.revision < result.revision) throw const FormatException('unverified Space write');
      setState(() {
        _detail = readback;
        _rows = [..._rows.where((r) => r.id != readback.id), readback];
        _selectedId = readback.id;
        _loaded = true;
        _error = null;
        _notice = spText(context, '已保存并从宿主确认', 'Saved and verified by Host');
      });
    } catch (error) {
      if (!_same(generation)) return;
      setState(() {
        if (error is SpaceException && error.status != null && error.status! >= 400 && error.status! < 500) {
          _notice = spaceError(context, error);
        } else {
          _uncertain = Map.unmodifiable(payload);
          _notice = spText(
            context,
            '未能确认写入结果。可查看最新状态或重试同一请求，不会新建一份。',
            'Write outcome unknown. Review current state or retry the same request; no duplicate creation.',
          );
        }
      });
    } finally {
      if (_same(generation)) {
        setState(() => _busy = false);
        // Latest state replaces optimistic or stale state, including conflict.
        unawaited(_load());
      }
    }
  }

  Future<void> _mutate(String name, OwnerSpace space, Map<String, Object?> data) =>
      _action({'action': name, 'spaceId': space.id, 'expectedRevision': space.revision, ...data});

  // Dialogs are routes above the Space page. On a host/auth generation
  // change, retire their old controllers and never display or submit the
  // previous owner's contents through a surviving modal.
  Future<T?> _ownedDialog<T>({required BuildContext context, required WidgetBuilder builder}) {
    final boundHost = widget.boundHost, boundApi = widget.api;
    return showDialog<T>(
      context: context,
      builder: (_) => Consumer(
        builder: (ctx, ref, _) {
          if (ref.watch(activeHostProvider) != boundHost || !identical(ref.watch(spacesApiProvider), boundApi)) {
            return AlertDialog(
              title: Text(spText(ctx, '连接已切换', 'Connection changed')),
              content: Text(
                spText(ctx, '旧空间操作已取消，请关闭后重新读取。', 'The old Space operation is retired. Close and read again.'),
              ),
              actions: [TextButton(onPressed: () => Navigator.pop(ctx), child: Text(spText(ctx, '关闭', 'Close')))],
            );
          }
          return builder(ctx);
        },
      ),
    );
  }

  Future<void> _titleDialog([OwnerSpace? space]) async {
    final value = await _ownedDialog<Map<String, Object?>>(
      context: context,
      builder: (_) => _SpaceTitleEditor(original: space),
    );
    if (value == null || !mounted || !_visible) return;
    if (space == null) {
      await _action({'action': 'create', ...value, 'blocks': <Object>[]});
    } else {
      await _mutate('update', space, value);
    }
  }

  Future<void> _archive(OwnerSpace space) async {
    if (!space.archived) {
      final confirmed = await _ownedDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: Text(spText(ctx, '归档空间？', 'Archive Space?')),
          content: Text(
            spText(ctx, '数据会保留，可随后恢复；归档期间不再自动刷新。', 'Data remains recoverable. Automatic refresh stops while archived.'),
          ),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text(spText(ctx, '取消', 'Cancel'))),
            FilledButton(onPressed: () => Navigator.pop(ctx, true), child: Text(spText(ctx, '归档', 'Archive'))),
          ],
        ),
      );
      if (confirmed != true || !mounted || !_visible) return;
    }
    await _mutate(space.archived ? 'restore' : 'archive', space, {});
  }

  Future<void> _configure(OwnerSpace space) async {
    if (_busy || !_visible) return;
    var chat = space.permissions.chatEdit,
        work = space.permissions.workEdit,
        refresh = space.permissions.refreshEnabled;
    String? mainId;
    var tasks = <ScheduleTask>[];
    var available = true;
    setState(() => _busy = true);
    try {
      final client = widget.api.client;
      if (client == null) throw const SpaceException('not-connected');
      mainId = (await MuseMainChatApi(client).read())?.sessionId;
      if (mainId != null) {
        tasks = (await client.scheduleCatalog())
            .where(
              (task) =>
                  task.active &&
                  task.sessionId == mainId &&
                  task.prompt.contains(space.id) &&
                  RegExp(r'刷新|refresh', caseSensitive: false).hasMatch(task.prompt),
            )
            .toList(growable: false);
      }
    } catch (_) {
      available = false;
    }
    if (!mounted) return;
    setState(() => _busy = false);
    if (!_visible) return;
    final previous = space.refresh?['scheduleId'];
    var schedule = previous is String ? previous : null;
    if (schedule != null && !tasks.any((t) => t.id == schedule)) schedule = null;
    final selected = await _ownedDialog<Object>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, set) => AlertDialog(
          title: Text(spText(ctx, '主人控制 · 空间权限', 'Owner controls · Space permissions')),
          content: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  spText(
                    ctx,
                    '仅限此私有空间。这里不会授予网页、文件或其他外部权限。',
                    'Only this private Space. No web, file or other external authority is granted here.',
                  ),
                ),
                SwitchListTile(
                  contentPadding: EdgeInsets.zero,
                  title: Text(spText(ctx, '允许主Chat更新', 'Allow Main Chat updates')),
                  value: chat,
                  onChanged: (v) => set(() => chat = v),
                ),
                SwitchListTile(
                  contentPadding: EdgeInsets.zero,
                  title: Text(spText(ctx, '允许Work更新', 'Allow Work updates')),
                  value: work,
                  onChanged: (v) => set(() => work = v),
                ),
                SwitchListTile(
                  contentPadding: EdgeInsets.zero,
                  title: Text(spText(ctx, '允许定时刷新', 'Allow scheduled refresh')),
                  subtitle: Text(
                    spText(
                      ctx,
                      '仅可绑定主人主Chat中已有、明确指向此空间的任务。',
                      'Requires an existing Main Chat schedule explicitly targeting this Space.',
                    ),
                  ),
                  value: refresh,
                  onChanged: (v) => set(() => refresh = v),
                ),
                if (refresh) ...[
                  if (tasks.isNotEmpty)
                    DropdownButtonFormField<String>(
                      key: const ValueKey('space-refresh-schedule'),
                      initialValue: schedule,
                      isExpanded: true,
                      decoration: InputDecoration(labelText: spText(ctx, '已有定时任务', 'Existing schedule')),
                      items: [
                        for (final task in tasks)
                          DropdownMenuItem(
                            value: task.id,
                            child: Text(task.title, maxLines: 1, overflow: TextOverflow.ellipsis),
                          ),
                      ],
                      onChanged: (v) => set(() => schedule = v),
                    )
                  else
                    Text(
                      spText(
                        ctx,
                        available ? '尚无可绑定的定时任务。可复制刷新指令，前往主Chat的原生日程创建。' : '无法读取定时任务，不能开启新的刷新授权。',
                        available
                            ? 'No matching schedule yet. Copy the refresh instruction and create a native Main Chat schedule.'
                            : 'Unable to read schedules; new refresh authorization is unavailable.',
                      ),
                    ),
                  TextButton.icon(
                    onPressed: () async {
                      final prompt = spText(
                        ctx,
                        '刷新空间 ${space.id}。仅更新该空间的已授权内容，记录实际结果；若无法取得真实来源，保持数据并报告原因。',
                        'Refresh Space ${space.id}. Update only the authorized contents of that Space and report the actual result. If sources cannot be verified, keep the data and explain why.',
                      );
                      await Clipboard.setData(ClipboardData(text: prompt));
                      if (ctx.mounted)
                        ScaffoldMessenger.maybeOf(ctx)?.showSnackBar(
                          SnackBar(content: Text(spText(ctx, '已复制空间刷新指令', 'Space refresh instruction copied'))),
                        );
                    },
                    icon: const Icon(Icons.copy_outlined),
                    label: Text(spText(ctx, '复制刷新指令', 'Copy refresh instruction')),
                  ),
                  if (mainId != null)
                    TextButton(
                      onPressed: () => Navigator.pop(ctx, 'schedules'),
                      child: Text(spText(ctx, '打开原生日程', 'Open native schedules')),
                    ),
                ],
              ],
            ),
          ),
          actions: [
            if (previous is String)
              TextButton(
                onPressed: () => Navigator.pop(ctx, 'detach'),
                child: Text(spText(ctx, '解除日程绑定', 'Unbind schedule')),
              ),
            TextButton(onPressed: () => Navigator.pop(ctx), child: Text(spText(ctx, '取消', 'Cancel'))),
            FilledButton(
              key: const ValueKey('space-permission-save'),
              onPressed: refresh && schedule == null
                  ? null
                  : () => Navigator.pop(ctx, <String, Object?>{
                      'permissions': SpacePermissions(chatEdit: chat, workEdit: work, refreshEnabled: refresh).toJson(),
                      if (refresh) 'refresh': {'mode': 'scheduled', 'scheduleId': schedule},
                    }),
              child: Text(spText(ctx, '保存权限', 'Save permissions')),
            ),
          ],
        ),
      ),
    );
    if (selected == null || !mounted || !_visible) return;
    if (selected == 'schedules' && mainId != null) {
      // Existing native scheduler UI; no extra scheduler/model invocation
      // until the owner explicitly creates a schedule there.
      await Navigator.of(context).push(
        MaterialPageRoute<void>(
          builder: (_) => SchedulesPage(
            boundHost: widget.boundHost,
            chatSessionId: mainId,
            resolveCreateSession: () async {
              final client = widget.api.client;
              if (client == null) return null;
              final pointer = await MuseMainChatApi(client).read(previouslySupported: true);
              return pointer?.sessionId == mainId ? mainId : null;
            },
          ),
        ),
      );
      if (mounted && _visible) await _load(manual: true);
      return;
    }
    if (selected == 'detach') {
      final confirmed = await _ownedDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: Text(spText(ctx, '解除日程绑定？', 'Unbind schedule?')),
          content: Text(
            spText(
              ctx,
              '停止此空间的刷新授权，不删除原生日程或空间数据。',
              'Stops this Space refresh authorization without deleting the native schedule or Space data.',
            ),
          ),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text(spText(ctx, '取消', 'Cancel'))),
            FilledButton(onPressed: () => Navigator.pop(ctx, true), child: Text(spText(ctx, '解除绑定', 'Unbind'))),
          ],
        ),
      );
      if (confirmed == true && mounted && _visible)
        await _mutate('configure', space, {
          'permissions': {'refreshEnabled': false},
          'refresh': {'mode': 'off'},
        });
      return;
    }
    if (selected is Map<String, Object?>) await _mutate('configure', space, selected);
  }

  Future<void> _blockDialog(OwnerSpace space, {SpaceBlock? original, bool checklist = false}) async {
    final result = await _ownedDialog<SpaceBlock>(
      context: context,
      builder: (_) => SpaceRecordEditor(
        original: original,
        type: original?.type ?? (checklist ? SpaceBlockType.checklist : SpaceBlockType.text),
      ),
    );
    if (result == null || !mounted || !_visible) return;
    final blocks = [for (final b in space.blocks) b.id == result.id ? result : b, if (original == null) result];
    await _mutate('update', space, {'blocks': blocks.map((e) => e.toJson()).toList()});
  }

  Future<void> _versions(OwnerSpace space) async {
    if (_busy || !_visible) return;
    setState(() => _busy = true);
    List<SpaceVersion> versions;
    try {
      versions = await widget.api.versions(space.id);
    } catch (error) {
      if (mounted)
        setState(() {
          _busy = false;
          _notice = spaceError(context, error);
        });
      return;
    }
    if (!mounted) return;
    setState(() => _busy = false);
    if (!_visible) return;
    final selected = await _ownedDialog<SpaceVersion>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(spText(ctx, '空间版本记录', 'Space versions')),
        content: SizedBox(
          width: 460,
          child: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(
                  spText(
                    ctx,
                    '恢复历史内容会生成一个新的版本，不会修改空间ID或抹去当前记录。',
                    'Restoring content creates a new revision without changing the Space ID or removing current history.',
                  ),
                ),
                if (versions.isEmpty)
                  Padding(padding: const EdgeInsets.all(16), child: Text(spText(ctx, '暂无历史版本', 'No history yet'))),
                for (final version in versions)
                  ListTile(
                    title: Text('v${version.revision} · ${version.title}'),
                    subtitle: Text(
                      '${_time(ctx, version.updatedAt)} · ${version.summary ?? spText(ctx, '数据 ${version.dataRevision}', 'Data ${version.dataRevision}')}',
                    ),
                    trailing: version.revision == space.revision
                        ? Text(spText(ctx, '当前', 'Current'))
                        : const Icon(Icons.history),
                    enabled: version.revision != space.revision && !space.archived,
                    onTap: () => Navigator.pop(ctx, version),
                  ),
              ],
            ),
          ),
        ),
        actions: [TextButton(onPressed: () => Navigator.pop(ctx), child: Text(spText(ctx, '关闭', 'Close')))],
      ),
    );
    if (selected == null || !mounted || !_visible) return;
    final confirm = await _ownedDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(spText(ctx, '恢复历史内容？', 'Restore previous content?')),
        content: Text(
          spText(
            ctx,
            '将此空间恢复到 v${selected.revision} 的内容。当前权限、导航与调度不变，恢复后生成新版本。',
            'Restore content from v${selected.revision}. Current permissions, navigation and scheduling remain unchanged and a new revision will be created.',
          ),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text(spText(ctx, '取消', 'Cancel'))),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: Text(spText(ctx, '确认恢复', 'Confirm restore'))),
        ],
      ),
    );
    if (confirm != true || !mounted || !_visible) return;
    await _mutate('restore-version', space, {'versionRevision': selected.revision});
  }

  Future<void> _export(OwnerSpace space) async {
    final confirm = await _ownedDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(spText(ctx, '复制空间数据？', 'Copy Space data?')),
        content: Text(
          spText(
            ctx,
            '将标题、简介、组件与版本号复制到系统剪贴板（不包含认证、调度提示或内部授权）。请自行决定是否转发其中的私有内容。',
            'Copy title, description, blocks and versions to the clipboard (no credentials, schedule prompt or internal grants). Only share the private contents if you choose.',
          ),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text(spText(ctx, '取消', 'Cancel'))),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: Text(spText(ctx, '复制', 'Copy'))),
        ],
      ),
    );
    if (confirm != true || !mounted || !_visible) return;
    setState(() => _busy = true);
    try {
      final current = await widget.api.export(space.id);
      if (!mounted || !_visible) return;
      final data = const JsonEncoder.withIndent('  ').convert({
        'v': 1,
        'format': 'zy-space-export/1',
        'id': current.id,
        'title': current.title,
        'description': current.description,
        'revision': current.revision,
        'dataRevision': current.dataRevision,
        'viewVersion': current.viewVersion,
        'blocks': current.blocks.map((e) => e.toJson()).toList(),
        'links': [
          for (final l in current.links) {'kind': l.kind, 'id': l.id, 'title': l.title, 'resolved': l.resolved},
        ],
      });
      await Clipboard.setData(ClipboardData(text: data));
      if (mounted) setState(() => _notice = spText(context, '已复制宿主最新空间数据', 'Latest Host data copied'));
    } catch (error) {
      if (mounted) setState(() => _notice = spaceError(context, error));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _reorder(OwnerSpace space, int delta) async {
    final order = (space.order + delta).clamp(0, 100000);
    if (order != space.order) await _mutate('reorder', space, {'order': order});
  }

  Widget _stateNotice(BuildContext context) => Column(
    children: [
      if (_notice != null)
        Container(
          width: double.infinity,
          color: Theme.of(context).colorScheme.surfaceContainerHigh,
          padding: const EdgeInsets.fromLTRB(16, 8, 16, 8),
          child: Text(_notice!),
        ),
      if (_uncertain != null)
        Wrap(
          spacing: 8,
          children: [
            TextButton(
              onPressed: _busy ? null : () => _action(_uncertain!, retry: true),
              child: Text(spText(context, '重试同一请求', 'Retry same request')),
            ),
            TextButton(
              onPressed: _busy
                  ? null
                  : () {
                      setState(() => _uncertain = null);
                      unawaited(_load(manual: true));
                    },
              child: Text(spText(context, '仅查看宿主现状', 'Review Host state')),
            ),
          ],
        ),
      if (_busy) const LinearProgressIndicator(minHeight: 2),
    ],
  );

  @override
  Widget build(BuildContext context) {
    final space = _detail;
    final locked = _busy || _uncertain != null;
    final title = _selectedId == null
        ? spText(context, '我的空间', 'My Spaces')
        : space?.title ?? spText(context, '空间', 'Space');
    return Scaffold(
      appBar: AppBar(
        leading: _selectedId == null
            ? null
            : IconButton(
                key: const ValueKey('space-back-list'),
                onPressed: locked ? null : () => _select(null),
                tooltip: spText(context, '返回空间列表', 'Back to Spaces'),
                icon: const Icon(Icons.arrow_back),
              ),
        title: Text(title, maxLines: 1, overflow: TextOverflow.ellipsis),
        actions: [
          IconButton(
            key: const ValueKey('space-refresh'),
            onPressed: _busy ? null : () => _load(manual: true),
            tooltip: spText(context, '读取宿主最新数据', 'Refresh Host data'),
            icon: const Icon(Icons.refresh),
          ),
          if (_selectedId == null)
            IconButton(
              key: const ValueKey('space-add'),
              onPressed: locked || !_loaded ? null : _titleDialog,
              tooltip: spText(context, '新建空间', 'New Space'),
              icon: const Icon(Icons.add),
            ),
          if (space != null)
            PopupMenuButton<String>(
              key: const ValueKey('space-menu'),
              enabled: !locked,
              onSelected: (value) {
                switch (value) {
                  case 'edit':
                    unawaited(_titleDialog(space));
                  case 'configure':
                    unawaited(_configure(space));
                  case 'archive':
                    unawaited(_archive(space));
                  case 'versions':
                    unawaited(_versions(space));
                  case 'export':
                    unawaited(_export(space));
                  case 'pin':
                    unawaited(_mutate('reorder', space, {'pinned': !space.pinned}));
                  case 'up':
                    unawaited(_reorder(space, -10));
                  case 'down':
                    unawaited(_reorder(space, 10));
                }
              },
              itemBuilder: (_) => [
                if (!space.archived) ...[
                  PopupMenuItem(value: 'edit', child: Text(spText(context, '编辑名称与简介', 'Edit name and description'))),
                  PopupMenuItem(value: 'configure', child: Text(spText(context, '主人权限', 'Owner permissions'))),
                  PopupMenuItem(
                    value: 'pin',
                    child: Text(space.pinned ? spText(context, '取消置顶', 'Unpin') : spText(context, '置顶空间', 'Pin Space')),
                  ),
                  PopupMenuItem(value: 'up', child: Text(spText(context, '前移', 'Move earlier'))),
                  PopupMenuItem(value: 'down', child: Text(spText(context, '后移', 'Move later'))),
                ],
                PopupMenuItem(value: 'versions', child: Text(spText(context, '版本记录', 'Version history'))),
                PopupMenuItem(value: 'export', child: Text(spText(context, '复制空间数据', 'Copy Space data'))),
                PopupMenuItem(
                  value: 'archive',
                  child: Text(
                    space.archived
                        ? spText(context, '恢复空间', 'Restore Space')
                        : spText(context, '归档空间', 'Archive Space'),
                  ),
                ),
              ],
            ),
        ],
      ),
      body: SafeArea(
        top: false,
        child: Column(
          children: [
            _stateNotice(context),
            Expanded(
              child: _error != null
                  ? Center(
                      child: Padding(
                        padding: const EdgeInsets.all(22),
                        child: Column(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            const Icon(Icons.cloud_off_outlined, size: 38),
                            const SizedBox(height: 12),
                            Text(spaceError(context, _error!), textAlign: TextAlign.center),
                            TextButton(
                              onPressed: () => _load(manual: true),
                              child: Text(spText(context, '重新读取', 'Try again')),
                            ),
                          ],
                        ),
                      ),
                    )
                  : !_loaded || (_selectedId != null && space == null)
                  ? const Center(child: CircularProgressIndicator())
                  : space == null
                  ? _list(context, locked)
                  : _detailView(context, space, locked),
            ),
          ],
        ),
      ),
    );
  }

  Widget _list(BuildContext context, bool locked) {
    final rows = _rows.where((r) => _showArchived || !r.archived).toList()
      ..sort((a, b) {
        if (a.archived != b.archived) return a.archived ? 1 : -1;
        if (a.pinned != b.pinned) return a.pinned ? -1 : 1;
        final result = a.order.compareTo(b.order);
        return result == 0 ? a.id.compareTo(b.id) : result;
      });
    return RefreshIndicator(
      onRefresh: () => _load(manual: true),
      child: ListView(
        padding: const EdgeInsets.all(16),
        physics: const AlwaysScrollableScrollPhysics(),
        children: [
          _IntroCard(
            title: spText(context, '把想法变成自己的小工作台', 'Turn ideas into personal workspaces'),
            detail: spText(
              context,
              '向知遥说出你的需求，或现在创建一个空间。内容长期保存在此宿主，可在另一台设备继续。',
              'Ask ZhiYao for a Space or create one here. Your content lives on this Host and can resume on another device.',
            ),
          ),
          const SizedBox(height: 14),
          Row(
            children: [
              Expanded(
                child: Text(
                  spText(context, '${rows.length} 个空间', '${rows.length} Spaces'),
                  style: Theme.of(context).textTheme.titleMedium,
                ),
              ),
              FilterChip(
                label: Text(spText(context, '包括归档', 'Archived too')),
                selected: _showArchived,
                onSelected: (v) => setState(() => _showArchived = v),
              ),
            ],
          ),
          const SizedBox(height: 8),
          if (rows.isEmpty)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 34),
              child: Center(child: Text(spText(context, '还没有空间', 'No Spaces yet'))),
            ),
          for (final r in rows)
            Card(
              margin: const EdgeInsets.only(bottom: 10),
              child: ListTile(
                key: ValueKey('space-row-${r.id}'),
                enabled: !locked,
                leading: CircleAvatar(
                  child: Icon(
                    r.archived
                        ? Icons.archive_outlined
                        : r.pinned
                        ? Icons.push_pin_outlined
                        : Icons.dashboard_customize_outlined,
                  ),
                ),
                title: Text(r.title, maxLines: 2, overflow: TextOverflow.ellipsis),
                subtitle: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    if (r.description.isNotEmpty) Text(r.description, maxLines: 2, overflow: TextOverflow.ellipsis),
                    Text('${r.blocks.length} ${spText(context, '组件', 'blocks')} · ${_time(context, r.updatedAt)}'),
                  ],
                ),
                trailing: Icon(r.archived ? Icons.inventory_2_outlined : Icons.chevron_right),
                onTap: () => _select(r.id),
              ),
            ),
        ],
      ),
    );
  }

  Widget _detailView(BuildContext context, OwnerSpace space, bool locked) {
    final colors = Theme.of(context).colorScheme;
    final readonly = locked || space.archived;
    return RefreshIndicator(
      onRefresh: () => _load(manual: true),
      child: ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.all(16),
        children: [
          _IntroCard(
            title: space.title,
            compact: true,
            detail: space.description.isEmpty ? spText(context, '主人私有空间', 'Private owner Space') : space.description,
          ),
          if (space.app != null)
            Card(
              child: ListTile(
                key: const ValueKey('open-rich-space'),
                leading: const Icon(Icons.web_asset_rounded),
                title: Text(spText(context, '打开小应用', 'Open mini app')),
                subtitle: Text(
                  'V${space.app?['appRevision'] ?? '—'} · ${spText(context, '私人交互空间', 'Private interactive Space')}',
                ),
                trailing: const Icon(Icons.chevron_right),
                onTap: locked
                    ? null
                    : () async {
                        await openRichSpace(context, space.id);
                        if (mounted) await _load(manual: true);
                      },
              ),
            ),
          const SizedBox(height: 12),
          Wrap(
            spacing: 8,
            runSpacing: 4,
            children: [
              Chip(avatar: const Icon(Icons.lock_outline, size: 17), label: Text(spText(context, '仅主人', 'Owner only'))),
              Chip(label: Text(spText(context, '数据版本 ${space.dataRevision}', 'Data rev ${space.dataRevision}'))),
              if (space.archived) Chip(label: Text(spText(context, '已归档', 'Archived'))),
              if (space.pinned) Chip(label: Text(spText(context, '置顶', 'Pinned'))),
            ],
          ),
          Text(
            spText(
              context,
              '同步时间：${_time(context, space.updatedAt)} · 界面版本 ${space.viewVersion}',
              'Updated: ${_time(context, space.updatedAt)} · View rev ${space.viewVersion}',
            ),
            style: Theme.of(context).textTheme.bodySmall,
          ),
          if (space.lastUpdate case final updated?)
            Text(
              spText(
                context,
                '最近更新来源：${updated['actor'] ?? '—'} · ${updated['action'] ?? '—'}',
                'Last update: ${updated['actor'] ?? '—'} · ${updated['action'] ?? '—'}',
              ),
              style: Theme.of(context).textTheme.bodySmall,
            ),
          const SizedBox(height: 10),
          Card(
            child: ExpansionTile(
              key: ValueKey('space-admin-${space.id}'),
              initiallyExpanded: space.refresh?['status'] == 'failed',
              tilePadding: const EdgeInsets.symmetric(horizontal: 12),
              childrenPadding: const EdgeInsets.fromLTRB(14, 0, 14, 12),
              title: Row(
                children: [
                  const Icon(Icons.admin_panel_settings_outlined, size: 18),
                  const SizedBox(width: 6),
                  Expanded(
                    child: Text(
                      spText(context, '权限与刷新', 'Permissions & refresh'),
                      style: Theme.of(context).textTheme.titleSmall,
                    ),
                  ),
                  TextButton(
                    onPressed: readonly ? null : () => _configure(space),
                    child: Text(spText(context, '设置', 'Settings')),
                  ),
                ],
              ),
              subtitle: Text(
                'Chat ${space.permissions.chatEdit ? spText(context, '可写', 'write') : spText(context, '只读', 'read')} · Work ${space.permissions.workEdit ? spText(context, '可写', 'write') : spText(context, '只读', 'read')} · ${spText(context, '刷新', 'Refresh')} ${_refreshLabel(context, space.refresh?['status'])}',
                style: Theme.of(context).textTheme.bodySmall
                    ?.copyWith(color: space.refresh?['status'] == 'failed' ? colors.error : null),
              ),
              expandedCrossAxisAlignment: CrossAxisAlignment.start,
              children: [
                SizedBox(
                  width: double.infinity,
                  child: Text(
                    spText(
                      context,
                      '当前有效Work更新授权：${space.activeWorkGrants}',
                      'Active Work update grants: ${space.activeWorkGrants}',
                    ),
                  ),
                ),
                Text(
                  spText(
                    context,
                    space.permissions.refreshEnabled ? '已允许定时刷新' : '定时刷新未授权',
                    space.permissions.refreshEnabled ? 'Refresh authorized' : 'Refresh not authorized',
                  ),
                ),
                if (space.refresh case final refresh?) ...[
                  if (spaceTime(refresh['nextRunAt']) case final next?)
                    Text('${spText(context, '上次确认的计划时间', 'Last verified schedule')}: ${_time(context, next)}'),
                  if (spaceTime(refresh['lastAttemptAt'] ?? refresh['lastRunAt']) case final last?)
                    Text('${spText(context, '最近尝试', 'Last attempt')}: ${_time(context, last)}'),
                  if (spaceTime(refresh['lastSuccessAt']) case final last?)
                    Text('${spText(context, '最近成功刷新', 'Last successful refresh')}: ${_time(context, last)}'),
                  if (refresh['status'] == 'failed')
                    Text(
                      spText(context, '刷新失败，保留原数据：', 'Refresh failed; existing data kept: ') +
                          _refreshFailure(context, refresh['lastError']),
                      style: TextStyle(color: colors.error),
                    ),
                ],
              ],
            ),
          ),
          const SizedBox(height: 14),
          if (space.blocks.isEmpty)
            Padding(
              padding: const EdgeInsets.all(18),
              child: Text(
                spText(
                  context,
                  '空间尚无内容。可让知遥添加内容，或自己添加笔记与清单。',
                  'No contents yet. Ask ZhiYao to add contents, or add a note or checklist.',
                ),
              ),
            ),
          for (final block in space.blocks)
            Padding(
              padding: const EdgeInsets.only(bottom: 12),
              child: SpaceBlockCard(
                key: ValueKey('space-block-${block.id}'),
                block: block,
                onToggle: readonly
                    ? null
                    : (item, checked) =>
                          _mutate('toggle', space, {'blockId': block.id, 'itemId': item.id, 'checked': checked}),
                onEdit:
                    readonly ||
                        !(block.type == SpaceBlockType.text ||
                            block.type == SpaceBlockType.checklist ||
                            block.type == SpaceBlockType.table)
                    ? null
                    : () => _blockDialog(space, original: block, checklist: block.type == SpaceBlockType.checklist),
              ),
            ),
          if (!space.archived)
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                OutlinedButton.icon(
                  onPressed: readonly ? null : () => _blockDialog(space),
                  icon: const Icon(Icons.note_add_outlined),
                  label: Text(spText(context, '添加笔记', 'Add note')),
                ),
                OutlinedButton.icon(
                  onPressed: readonly ? null : () => _blockDialog(space, checklist: true),
                  icon: const Icon(Icons.playlist_add),
                  label: Text(spText(context, '添加清单', 'Add checklist')),
                ),
              ],
            ),
          if (space.links.isNotEmpty)
            Card(
              child: Padding(
                padding: const EdgeInsets.all(14),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      spText(context, '原生动态、点子与目标引用', 'Native Feed, Idea and Goal references'),
                      style: Theme.of(context).textTheme.titleSmall,
                    ),
                    for (final l in space.links)
                      ListTile(
                        contentPadding: EdgeInsets.zero,
                        leading: Icon(l.resolved ? Icons.link : Icons.link_off),
                        title: Text(l.title ?? l.id),
                        subtitle: Text(
                          '${l.kind} · ${l.resolved ? spText(context, '原生引用', 'Native reference') : spText(context, '失效', 'Unavailable')}',
                        ),
                      ),
                  ],
                ),
              ),
            ),
          const SizedBox(height: 24),
          Text(
            spText(
              context,
              '本页只显示宿主已确认的数据，不会自动运行网页或调用模型。',
              'Only Host-verified data is shown. No web scripts or models are automatically executed.',
            ),
            style: Theme.of(context).textTheme.bodySmall?.copyWith(color: colors.onSurfaceVariant),
          ),
        ],
      ),
    );
  }
}

class _SpaceTitleEditor extends StatefulWidget {
  const _SpaceTitleEditor({this.original});
  final OwnerSpace? original;
  @override
  State<_SpaceTitleEditor> createState() => _SpaceTitleEditorState();
}

class _SpaceTitleEditorState extends State<_SpaceTitleEditor> {
  late final _name = TextEditingController(text: widget.original?.title ?? '');
  late final _description = TextEditingController(text: widget.original?.description ?? '');
  final _form = GlobalKey<FormState>();
  @override
  void dispose() {
    _name.dispose();
    _description.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => AlertDialog(
    title: Text(widget.original == null ? spText(context, '新建空间', 'New Space') : spText(context, '编辑空间', 'Edit Space')),
    content: Form(
      key: _form,
      child: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            TextFormField(
              key: const ValueKey('space-title-input'),
              controller: _name,
              maxLength: 140,
              decoration: InputDecoration(labelText: spText(context, '名称', 'Name')),
              autofocus: true,
              validator: (v) => v == null || v.trim().isEmpty ? spText(context, '请输入名称', 'Enter a name') : null,
            ),
            TextField(
              controller: _description,
              maxLength: 2000,
              minLines: 2,
              maxLines: 4,
              decoration: InputDecoration(labelText: spText(context, '简介', 'Description')),
            ),
          ],
        ),
      ),
    ),
    actions: [
      TextButton(onPressed: () => Navigator.pop(context), child: Text(spText(context, '取消', 'Cancel'))),
      FilledButton(
        key: const ValueKey('space-title-save'),
        onPressed: () {
          if (_form.currentState?.validate() == true) {
            Navigator.pop(context, <String, Object?>{
              'title': _name.text.trim(),
              'description': _description.text.trim(),
            });
          }
        },
        child: Text(spText(context, '保存', 'Save')),
      ),
    ],
  );
}

class _IntroCard extends StatelessWidget {
  const _IntroCard({required this.title, required this.detail, this.compact = false});
  final String title, detail;
  final bool compact;
  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Container(
      decoration: BoxDecoration(
        color: theme.colorScheme.primaryContainer.withValues(alpha: .55),
        borderRadius: BorderRadius.circular(24),
        border: Border.all(color: theme.colorScheme.primary.withValues(alpha: .12)),
      ),
      padding: EdgeInsets.all(compact ? 16 : 20),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (compact)
            Row(
              children: [
                Icon(Icons.dashboard_customize_outlined, color: theme.colorScheme.primary, size: 25),
                const SizedBox(width: 10),
                Expanded(child: Text(title, style: theme.textTheme.titleLarge)),
              ],
            )
          else ...[
            Icon(Icons.dashboard_customize_outlined, color: theme.colorScheme.primary, size: 32),
            const SizedBox(height: 12),
            Text(title, style: theme.textTheme.titleLarge),
          ],
          const SizedBox(height: 8),
          Text(detail),
        ],
      ),
    );
  }
}

/// Render bounded data using the native dsh-ui chart, metric and table
/// components. Text/checklist are explicitly plain (no Markdown images, links,
/// embedded HTML, or tool calls); checkbox mutations go solely to this Host.
class SpaceBlockCard extends StatelessWidget {
  const SpaceBlockCard({super.key, required this.block, this.onToggle, this.onEdit});
  final SpaceBlock block;
  final Future<void> Function(SpaceItem item, bool checked)? onToggle;
  final VoidCallback? onEdit;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final title = block.title.isEmpty ? spText(context, '内容', 'Content') : block.title;
    Widget content;
    switch (block.type) {
      case SpaceBlockType.text:
        content = SelectableText(block.text ?? '');
      case SpaceBlockType.checklist:
        content = Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              '${block.items.where((e) => e.checked).length} / ${block.items.length}',
              style: theme.textTheme.bodySmall,
            ),
            for (final item in block.items)
              CheckboxListTile(
                contentPadding: EdgeInsets.zero,
                controlAffinity: ListTileControlAffinity.leading,
                key: ValueKey('space-check-${item.id}'),
                title: Text(item.text),
                value: item.checked,
                onChanged: onToggle == null ? null : (value) => unawaited(onToggle!(item, value!)),
              ),
          ],
        );
      case SpaceBlockType.metric:
        content = DshUiBlock(
          source: jsonEncode({
            'type': 'metric',
            'label': title,
            'value': '${block.value}${block.unit == null ? '' : ' ${block.unit}'}',
          }),
        );
      case SpaceBlockType.chart:
        content = block.points.isEmpty
            ? Text(spText(context, '暂无数据', 'No data'))
            : DshUiBlock(
                source: jsonEncode({
                  'type': 'chart',
                  'kind': 'line',
                  'categories': block.points.map((e) => e.label).toList(),
                  'series': [
                    {'name': title, 'values': block.points.map((e) => e.value).toList()},
                  ],
                  'unit': ?block.unit,
                }),
              );
      case SpaceBlockType.table:
        content = DshUiBlock(
          source: jsonEncode({
            'type': 'table',
            'columns': block.columns.map((e) => e.label).toList(),
            'rows': block.rows.map((r) => block.columns.map((c) => r.values[c.id] ?? '').toList()).toList(),
          }),
        );
    }
    if (block.type == SpaceBlockType.table || block.type == SpaceBlockType.chart) {
      // Native dsh-ui deliberately limits chart/table projections for phone
      // readability. The full authoritative data remains available here.
      final fullRows = block.type == SpaceBlockType.table
          ? [
              for (final row in block.rows)
                [for (final col in block.columns) '${col.label}：${row.values[col.id] ?? ''}'].join(' · '),
            ]
          : [for (final point in block.points) '${point.label}：${point.value}'];
      content = Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          content,
          ExpansionTile(
            key: ValueKey('space-raw-${block.id}'),
            tilePadding: EdgeInsets.zero,
            title: Text(spText(context, '完整数据（${fullRows.length} 项）', 'Complete data (${fullRows.length})')),
            children: [
              for (final row in fullRows)
                Padding(padding: const EdgeInsets.symmetric(vertical: 5), child: SelectableText(row)),
            ],
          ),
        ],
      );
    }
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(14),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                Expanded(child: Text(title, style: theme.textTheme.titleMedium)),
                if (onEdit != null)
                  IconButton(
                    icon: const Icon(Icons.edit_outlined),
                    tooltip: spText(context, '编辑内容', 'Edit content'),
                    onPressed: onEdit,
                  ),
              ],
            ),
            const SizedBox(height: 8),
            content,
          ],
        ),
      ),
    );
  }
}
