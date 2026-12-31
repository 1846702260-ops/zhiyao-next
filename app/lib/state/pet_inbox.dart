import 'dart:async';
import 'dart:convert';

import 'package:shared_preferences/shared_preferences.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../notify/chat_alerts.dart';
import 'hosts_state.dart';

// Keep only the visible preview. Never retain approval tokens or reply callbacks.
typedef InboxId = ({HostRef host, String session, String key});
typedef InboxEntry = ({InboxId id, String title, String text, DateTime at, AlertKind kind, bool unread});

class PetInboxController extends Notifier<List<InboxEntry>> {
  static const storageKey = 'pet.inbox.index.v1';
  SharedPreferences? _prefs;
  final _pending = <List<InboxEntry> Function(List<InboxEntry>)>[];
  bool _loading = true;
  bool _scheduled = false;
  @override
  List<InboxEntry> build() {
    unawaited(_restore());
    return const [];
  }

  Future<void> _restore() async {
    final saved = <InboxEntry>[];
    try {
      _prefs = await SharedPreferences.getInstance();
      if (!ref.mounted) return;
      final now = DateTime.now();
      for (final raw in (_prefs!.getStringList(storageKey) ?? const <String>[]).take(100)) {
        try {
          final data = jsonDecode(raw) as Map;
          final host = HostRef.decode(data['host'] as String);
          if (host.encode() != data['host']) continue;
          final kind = AlertKind.values.byName(data['kind'] as String);
          final at = DateTime.fromMillisecondsSinceEpoch(data['at'] as int);
          if (kind.attention || now.difference(at).inDays >= 7) continue;
          saved.add((
            id: (host: host, session: data['session'] as String, key: data['key'] as String),
            title: '',
            text: '',
            kind: kind,
            at: at,
            unread: data['unread'] == true,
          ));
        } catch (_) {
          continue;
        }
      }
    } catch (_) {
      /* Notifications must still work if local storage is unavailable. */
    }
    if (!ref.mounted) return;
    _loading = false;
    var rows = saved;
    for (final change in _pending) {
      rows = change(rows);
    }
    _pending.clear();
    state = rows;
    _save();
  }

  void _change(List<InboxEntry> Function(List<InboxEntry>) apply) {
    if (_loading) _pending.add(apply);
    final next = apply(state);
    if (identical(state, next)) return;
    state = next;
    _save();
  }

  // Signed actions and message text are never persisted. Pending approvals
  // must be revalidated by the live Host after reconnect.
  void _save() {
    if (_prefs == null || _scheduled) return;
    _scheduled = true;
    scheduleMicrotask(() async {
      _scheduled = false;
      if (!ref.mounted) return;
      final index = [
        for (final e in state)
          if (!e.kind.attention)
            jsonEncode({
              'host': e.id.host.encode(),
              'session': e.id.session,
              'key': e.id.key,
              'kind': e.kind.name,
              'at': e.at.millisecondsSinceEpoch,
              'unread': e.unread,
            }),
      ];
      try {
        await _prefs!.setStringList(storageKey, index);
      } catch (_) {}
    });
  }

  void receive(ChatAlert alert, {required bool viewed}) {
    final id = (host: alert.host, session: alert.sessionId, key: alert.key);
    final now = DateTime.now();
    _change(
      (items) => items.any((e) => e.id == id)
          ? items
          : [
              (id: id, title: alert.title, text: alert.text, at: now, kind: alert.kind, unread: !viewed),
              ...items.take(99),
            ],
    );
  }

  void read(HostRef host, {String? session, String? key}) {
    bool match(InboxEntry e) =>
        e.id.host == host &&
        (session == null || e.id.session == session) &&
        (key == null || e.id.key == key) &&
        e.unread;
    _change(
      (items) => !items.any(match)
          ? items
          : [
              for (final e in items)
                if (match(e)) (id: e.id, title: e.title, text: e.text, at: e.at, kind: e.kind, unread: false) else e,
            ],
    );
  }

  void remove(HostRef host, {String? session, String? key}) {
    _change(
      (items) => items
          .where(
            (e) =>
                e.id.host != host || (session != null && session != e.id.session) || (key != null && key != e.id.key),
          )
          .toList(),
    );
  }
}

final petInboxProvider = NotifierProvider<PetInboxController, List<InboxEntry>>(PetInboxController.new);
final hostInboxProvider = Provider<List<InboxEntry>>((ref) {
  final host = ref.watch(activeHostProvider);
  return ref.watch(petInboxProvider).where((e) => e.id.host == host).toList();
});
