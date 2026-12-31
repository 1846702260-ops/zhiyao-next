import "package:shared_preferences/shared_preferences.dart";
import "package:dsh_app/ui/pets/pet_inbox_page.dart";
import "package:flutter/material.dart";

import "../chat/support/harness.dart";

import 'package:dsh_app/state/hosts_state.dart';
import 'package:dsh_app/state/notify_state.dart';
import 'package:dsh_app/state/pet_inbox.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  setUp(() => SharedPreferences.setMockInitialValues({}));
  test('host isolation, duplicate delivery, read state, withdrawal and retention', () {
    final c = ProviderContainer();
    addTearDown(c.dispose);
    final box = c.read(petInboxProvider.notifier);
    const local = HostRef.local;
    final other = HostRef.cloud('other');
    void add(HostRef host, String key) => box.receive(
      ChatAlert(host: host, sessionId: 's', kind: AlertKind.done, key: key, title: 'subject', text: 'preview'),
      viewed: false,
    );
    add(local, '1');
    add(other, '1');
    box.read(local);
    add(local, '1');
    final items = c.read(petInboxProvider);
    expect(items.length, 2);
    expect(items.first.unread, true);
    expect(items.last.unread, false);
    box.remove(other, session: 's', key: '1');
    expect(c.read(petInboxProvider).single.id.host, local);
    for (int i = 2; i < 120; i++) {
      add(local, '$i');
    }
    expect(c.read(petInboxProvider).length, 100);
    box.remove(local, session: 's');
    expect(c.read(petInboxProvider), isEmpty);
  });
  testWidgets('打开单条只读当前消息，跨主机隔离，允许清空未读和侧滑删除', (tester) async {
    await tester.pumpWidget(testApp(const Scaffold(body: PetInboxPage())));
    final ctx = tester.element(find.byType(PetInboxPage));
    final c = ProviderScope.containerOf(ctx, listen: false);
    final host = c.read(activeHostProvider);
    final box = c.read(petInboxProvider.notifier);
    for (final id in ['A', 'B', 'C']) {
      box.receive(
        ChatAlert(
          host: id == 'C' ? const HostRef.cloud('other') : host,
          sessionId: 'thread',
          kind: AlertKind.done,
          key: id,
          title: 'title$id',
          text: 'body$id',
        ),
        viewed: false,
      );
    }
    await tester.pumpAndSettle();
    expect(find.text('titleC'), findsNothing);
    expect(find.text('未读 (2)'), findsOneWidget);
    await tester.tap(find.text('未读 (2)'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('titleA'));
    await tester.pumpAndSettle();
    expect(find.text('打开会话'), findsOneWidget);
    Navigator.of(ctx).pop();
    await tester.pumpAndSettle();
    expect(find.text('titleA'), findsNothing);
    expect(find.text('未读 (1)'), findsOneWidget);
    await tester.tap(find.text('全部已读'));
    await tester.pumpAndSettle();
    expect(find.text('没有未读消息'), findsOneWidget);
    await tester.tap(find.text('全部'));
    await tester.pumpAndSettle();
    await tester.drag(find.text('titleB'), const Offset(-650, 0));
    await tester.pumpAndSettle();
    expect(find.text('titleB'), findsNothing);
    expect(c.read(hostInboxProvider).single.id.key, 'A');
  });
  test('cold restore omits private text and approvals and merges early actions', () async {
    final c = ProviderContainer();
    final box = c.read(petInboxProvider.notifier);
    const host = HostRef.local;
    for (final kind in [AlertKind.done, AlertKind.failed, AlertKind.approval]) {
      box.receive(
        ChatAlert(host: host, sessionId: 's', kind: kind, key: kind.name, title: 'secret title', text: 'secret text'),
        viewed: false,
      );
    }
    await Future<void>.delayed(const Duration(milliseconds: 10));
    final prefs = await SharedPreferences.getInstance();
    final disk = prefs.getStringList(PetInboxController.storageKey)!;
    expect(disk.length, 2);
    expect(disk.join(), isNot(contains('secret')));
    c.dispose();
    final restored = ProviderContainer();
    addTearDown(restored.dispose);
    final next = restored.read(petInboxProvider.notifier);
    next.remove(host, session: 's', key: 'failed');
    next.read(host);
    await Future<void>.delayed(const Duration(milliseconds: 10));
    final row = restored.read(petInboxProvider).single;
    expect(row.kind, AlertKind.done);
    expect(row.unread, false);
    expect(row.text, isEmpty);
  });
}
