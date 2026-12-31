import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../l10n/l10n.dart';
import '../../state/hosts_state.dart';
import '../../state/private_memory.dart';
import '../../state/read_list_identity.dart';
import '../shell/page_frame.dart';

class PrivateMemoryPage extends ConsumerStatefulWidget {
  const PrivateMemoryPage({super.key, this.draft});
  final String? draft;

  @override
  ConsumerState<PrivateMemoryPage> createState() => _PrivateMemoryPageState();
}

class _PrivateMemoryPageState extends ConsumerState<PrivateMemoryPage> {
  final server = TextEditingController();
  final user = TextEditingController();
  final password = TextEditingController();
  final device = TextEditingController();
  MemoryMap? session;
  MemoryMap? snapshot;
  bool busy = false;
  bool copied = false;
  String? error;

  @override
  void initState() {
    super.initState();
    _run(() async {
      session = await PrivateMemory.session();
      if (session != null) await _update({'action': 'sync'});
    });
  }

  @override
  void dispose() {
    for (final field in [server, user, password, device]) {
      field.dispose();
    }
    super.dispose();
  }

  Future<void> _run(Future<void> Function() operation) async {
    if (busy) return;
    setState(() {
      busy = true;
      error = null;
    });
    try {
      await operation();
    } catch (e) {
      if (!mounted) return;
      final l = context.l10n;
      error = switch (e) {
        MemoryFailure(status: 409) => l.privateCloudConflict,
        MemoryFailure(status: 401) => session == null ? l.privateCloudInvalid : l.privateCloudExpired,
        MemoryFailure(status: 400 || 422) => l.privateCloudInvalid,
        _ => l.privateCloudError,
      };
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> _clear() async {
    await PrivateMemory.forget();
    session = null;
    snapshot = null;
  }

  Future<void> _update(MemoryMap request) async {
    final data = await PrivateMemory.send(session!, request);
    if (data['logout'] == true) {
      await _clear();
    } else {
      snapshot = data;
    }
  }

  Future<void> _login() async {
    await PrivateMemory.login(server.text.trim(), user.text.trim(), password.text, device.text.trim());
    if (mounted) password.clear();
    session = await PrivateMemory.session();
    await _update({'action': 'sync'});
  }

  Future<void> _confirm(MemoryMap? request, String title) async {
    final l = context.l10n;
    final yes = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(title),
        content: Text(l.privateCloudConfirm),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: Text(l.privateCloudCancel)),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: Text(title)),
        ],
      ),
    );
    if (yes == true && mounted) await _run(() => request == null ? _clear() : _update(request));
  }

  Map<String, String> get kinds => {
    'memory': context.l10n.privateCloudMemory,
    'preference': context.l10n.privateCloudPreference,
    'task': context.l10n.privateCloudTask,
  };

  Future<void> _edit({MemoryMap? row, String? draft}) async {
    final l = context.l10n;
    var kind = row?['kind'] as String? ?? 'memory';
    var body = draft ?? row?['body'] as String? ?? '';
    final result = await showDialog<bool>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, change) => AlertDialog(
          scrollable: true,
          title: Text(l.privateCloudSave),
          content: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              if (draft != null) Text(l.privateCloudCopyHint),
              DropdownButton<String>(
                isExpanded: true,
                value: kind,
                items: [for (final k in kinds.entries) DropdownMenuItem(value: k.key, child: Text(k.value))],
                onChanged: (v) => change(() => kind = v!),
              ),
              TextFormField(
                initialValue: body,
                minLines: 3,
                maxLines: 8,
                maxLength: 2000,
                onChanged: (v) => change(() => body = v),
              ),
            ],
          ),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx), child: Text(l.privateCloudCancel)),
            FilledButton(
              onPressed: body.trim().isEmpty || body.runes.length > 2000 ? null : () => Navigator.pop(ctx, true),
              child: Text(l.privateCloudSave),
            ),
          ],
        ),
      ),
    );
    if (result != true || !mounted) return;
    await _run(() async {
      await _update({
        'action': 'save',
        'kind': kind,
        'body': body,
        if (row != null) ...{'id': row['id'], 'revision': row['revision']},
      });
      if (draft != null) copied = true;
    });
  }

  List<Widget> _account(MemoryMap data) {
    final l = context.l10n;
    final active = ref.watch(activeHostProvider);
    final hash = ref.watch(readListLiveConnectionProvider) == null ? null : ref.watch(readListIdentityProvider)?.digest;
    final hosts = (data['hosts'] as List).cast<MemoryMap>();
    final label = active.name ?? active.id;
    final enabled = hosts.any((h) => h['host'] == hash);
    return [
      ListTile(
        title: Text(data['name'] as String),
        subtitle: Text(session!['origin'] as String),
        trailing: TextButton(
          onPressed: () => _confirm({'action': 'revoke', 'device': data['current']}, l.privateCloudLogout),
          child: Text(l.privateCloudLogout),
        ),
      ),
      SwitchListTile(
        value: enabled,
        title: Text(l.privateCloudEnable),
        subtitle: Text(hash == null ? l.privateCloudWait : label),
        onChanged: hash == null
            ? null
            : (value) => _run(
                () => _update({
                  'action': value ? 'allow' : 'deny',
                  'host': hash,
                  'label': String.fromCharCodes(label.runes.take(80)),
                }),
              ),
      ),
      Padding(padding: const EdgeInsets.all(16), child: Text(l.privateCloudHint)),
      if (widget.draft != null && !copied)
        FilledButton(
          onPressed: () => _edit(draft: widget.draft),
          child: Text(l.privateCloudCopy),
        ),
      OutlinedButton.icon(onPressed: () => _edit(), icon: const Icon(Icons.add), label: Text(l.privateCloudNew)),
      for (final row in (data['records'] as List).cast<MemoryMap>())
        ListTile(
          title: Text(row['body'] as String),
          subtitle: Text("${kinds[row['kind']]} · ${row['source']}"),
          onTap: () => _edit(row: row),
          trailing: IconButton(
            tooltip: l.privateCloudRemove,
            icon: const Icon(Icons.delete_outline),
            onPressed: () =>
                _confirm({'action': 'delete', 'id': row['id'], 'revision': row['revision']}, l.privateCloudRemove),
          ),
        ),
      if (hosts.isNotEmpty) ListTile(title: Text(l.privateCloudHosts)),
      for (final h in hosts)
        ListTile(
          title: Text(h['label'] as String),
          trailing: TextButton(
            onPressed: () => _confirm({'action': 'deny', 'host': h['host']}, l.privateCloudRevoke),
            child: Text(l.privateCloudRevoke),
          ),
        ),
      ListTile(title: Text(l.privateCloudDevices)),
      for (final d in (data['devices'] as List).cast<MemoryMap>())
        ListTile(
          title: Text(d['label'] as String),
          trailing: d['id'] == data['current']
              ? Text(l.privateCloudCurrent)
              : TextButton(
                  onPressed: () => _confirm({'action': 'revoke', 'device': d['id']}, l.privateCloudRevoke),
                  child: Text(l.privateCloudRevoke),
                ),
        ),
    ];
  }

  @override
  Widget build(BuildContext context) {
    final l = context.l10n;
    return AppPage(
      title: l.privateCloudTitle,
      actions: [
        if (session != null)
          IconButton(
            tooltip: l.privateCloudSync,
            icon: const Icon(Icons.refresh),
            onPressed: busy ? null : () => _run(() => _update({'action': 'sync'})),
          ),
      ],
      slivers: [
        SliverToBoxAdapter(
          child: Material(
            color: Colors.transparent,
            child: AbsorbPointer(
              absorbing: busy,
              child: Padding(
                padding: const EdgeInsets.all(16),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    if (busy) const LinearProgressIndicator(),
                    if (error != null) Text(error!, style: TextStyle(color: Theme.of(context).colorScheme.error)),
                    if (session == null && !busy) ...[
                      for (final field in {
                        server: l.privateCloudServer,
                        user: l.privateCloudUser,
                        password: l.privateCloudPassword,
                        device: l.privateCloudDevice,
                      }.entries)
                        TextField(
                          controller: field.key,
                          decoration: InputDecoration(labelText: field.value),
                          obscureText: field.key == password,
                          autocorrect: false,
                          enableSuggestions: false,
                        ),
                      const SizedBox(height: 20),
                      FilledButton(onPressed: () => _run(_login), child: Text(l.privateCloudLogin)),
                    ],
                    if (snapshot != null) ..._account(snapshot!),
                    if (session != null && error != null)
                      TextButton(
                        onPressed: () => _confirm(null, l.privateCloudLocal),
                        child: Text(l.privateCloudLocal),
                      ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ],
    );
  }
}
