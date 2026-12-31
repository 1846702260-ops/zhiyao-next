import 'package:dsh_app/state/chat_state.dart';
import 'package:dsh_app/ui/companion/muse_read_receipt.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';

SessionLogEvent human(int seq, String id, {String kind = 'user'}) => SessionLogEvent.fromJson({
  'seq': seq,
  'time': 1000 + seq,
  'type': 'user/message',
  'data': {
    'id': id,
    'role': 'user',
    'source': {'kind': kind},
    'content': [
      {'type': 'text', 'text': 'synthetic'},
    ],
  },
});

SessionLogEvent read(int seq, List<Object> ids, {String session = 's1', Object version = 1, int turn = 1}) =>
    UnknownEvent(seq, DateTime.utc(2026), museReadReceiptType, {
      'v': version,
      'sessionId': session,
      'messageIds': ids,
      'turn': turn,
      'step': 1,
    });

UserChatItem item(int seq, String? id) => UserChatItem(
  seq: seq,
  time: DateTime.utc(2026),
  text: 'synthetic',
  images: [],
  files: [],
  messageId: id,
  requestId: 'optimistic',
);

SessionSnapshotEvent snapshot(List<SessionLogEvent> events) => SessionSnapshotEvent(
  sessionId: 's1',
  header: SessionHeader.fromJson({'id': 's1', 'version': 4, 'createdAt': 1000}),
  cursor: events.lastOrNull?.seq ?? -1,
  events: events,
  hasMore: false,
  projections: SessionProjections.empty,
  assistantRevision: 0,
);

void main() {
  test('native append, duplicate, replacement, prepend and restart index exact message IDs', () {
    final log = ChatTranscript()..apply(snapshot([human(10, 'a'), human(11, 'b')]));
    final index = MuseReadReceiptIndex();
    void update() => index.update(sessionId: 's1', events: log.events);
    update();
    expect(index.statusFor(item(10, 'a')), MuseReadStatus.received);
    log.apply(read(12, ['a', 'b']));
    update();
    expect(index.statusFor(item(10, 'a')), MuseReadStatus.read);
    expect(index.statusFor(item(11, 'b')), MuseReadStatus.read);
    for (var i = 0; i < 100; i++) {
      update();
    }
    log.apply(read(13, ['a']));
    update();
    expect(index.statusFor(item(10, 'a')), MuseReadStatus.read);
    // A correction replacing the receipt must invalidate the cached result.
    log.apply(read(12, ['b'], session: 'other'));
    log.apply(read(13, ['a'], session: 'other'));
    update();
    expect(index.statusFor(item(10, 'a')), MuseReadStatus.received);
    final log2 = ChatTranscript()
      ..apply(
        snapshot([
          human(1, 'old'),
          read(2, ['old']),
        ]),
      );
    index.update(sessionId: 's1', events: log2.events);
    expect(index.statusFor(item(1, 'old')), MuseReadStatus.read);
    expect(index.statusFor(item(10, 'a')), MuseReadStatus.received);
    index.update(sessionId: 's2', events: log2.events);
    expect(index.statusFor(item(1, 'old')), MuseReadStatus.received);
  });

  test('malformed, cross-session, request id, stale or nonhuman records do not claim read', () {
    final index = MuseReadReceiptIndex();
    final events = <SessionLogEvent>[
      read(1, ['a']),
      human(2, 'a'),
      human(3, 'injected', kind: 'runtime-context'),
      read(4, ['a'], session: 'other'),
      read(5, ['a'], version: '1'),
      read(6, ['a', 42]),
      read(7, ['a'], turn: -1),
      read(8, ['optimistic', 'injected']),
    ];
    index.update(sessionId: 's1', events: events.reversed);
    expect(index.statusFor(item(2, 'a')), MuseReadStatus.received);
    expect(index.statusFor(item(3, 'injected')), MuseReadStatus.received);
    expect(index.statusFor(item(2, null)), MuseReadStatus.received);
    events.add(read(9, ['a']));
    index.update(sessionId: 's1', events: events);
    expect(index.statusFor(item(2, 'a')), MuseReadStatus.read);
    expect(index.statusFor(item(99, 'a')), MuseReadStatus.received);
    events.removeLast();
    index.update(sessionId: 's1', events: events);
    expect(index.statusFor(item(2, 'a')), MuseReadStatus.received);
  });

  test('queued and locally failed are not model-consumed', () {
    final now = DateTime.utc(2026);
    PendingPrompt p({SendMode mode = SendMode.now, int? failure, String? inbox}) =>
        PendingPrompt(requestId: 'r', text: 'synthetic', time: now, mode: mode, failureSeq: failure, inboxId: inbox);
    expect(MuseReadReceiptIndex.pendingStatus(p()), MuseReadStatus.sending);
    expect(MuseReadReceiptIndex.pendingStatus(p(mode: SendMode.queue)), MuseReadStatus.queued);
    expect(MuseReadReceiptIndex.pendingStatus(p(mode: SendMode.queue, failure: 1)), MuseReadStatus.failed);
    expect(MuseReadReceiptIndex.pendingStatus(p(inbox: 'native')), MuseReadStatus.received);
  });

  testWidgets('small fixed receipt row for both locales, themes and scaled text', (t) async {
    for (final locale in [const Locale('zh', 'CN'), const Locale('en')]) {
      for (final dark in [false, true]) {
        Future<void> draw(MuseReadStatus status) => t.pumpWidget(
          MaterialApp(
            locale: locale,
            supportedLocales: const [Locale('zh', 'CN'), Locale('en')],
            localizationsDelegates: GlobalMaterialLocalizations.delegates,
            theme: ThemeData(brightness: dark ? Brightness.dark : Brightness.light),
            home: MediaQuery(
              data: const MediaQueryData(textScaler: TextScaler.linear(1.5)),
              child: Scaffold(
                body: Align(
                  alignment: Alignment.topRight,
                  child: SizedBox(
                    width: 160,
                    child: Column(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        const SizedBox(height: 40, key: ValueKey('bubble')),
                        MuseReadReceiptLabel(key: const ValueKey('label'), status: status, showUnconfirmed: false),
                      ],
                    ),
                  ),
                ),
              ),
            ),
          ),
        );
        await draw(MuseReadStatus.received);
        final before = t.getRect(find.byKey(const ValueKey('label')));
        final bubble = t.getRect(find.byKey(const ValueKey('bubble')));
        expect(find.text(locale.languageCode == 'en' ? 'Read' : '已读'), findsNothing);
        await draw(MuseReadStatus.read);
        expect(t.getRect(find.byKey(const ValueKey('label'))), before);
        expect(t.getRect(find.byKey(const ValueKey('bubble'))), bubble);
        expect(find.text(locale.languageCode == 'en' ? 'Read' : '已读'), findsOneWidget);
      }
    }
  });
}
