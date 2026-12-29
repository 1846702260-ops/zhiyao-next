import 'dart:typed_data';

import 'package:dsh_app/state/attachments.dart';
import 'package:dsh_app/ui/companion/muse_send_journal.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  test('journal persists only explicit IDs/digests and isolates host owner scope session', () async {
    SharedPreferences.setMockInitialValues({});
    final a = DraftAttachment.sniff('same.txt', Uint8List.fromList([1, 2, 3]));
    final b = DraftAttachment.sniff('same.txt', Uint8List.fromList([1, 2, 4]));
    final id = newMuseSendId();
    final digest = museSendDigest('synthetic message secret', [a]);
    expect(digest, isNot(museSendDigest('synthetic message secret', [b])));
    expect(newMuseSendId(), isNot(id));
    final journal = MuseSendJournal('h1', 'scope1', 's1');
    await journal.record(MuseUnconfirmedSend(id: id, digest: digest, hasAttachments: true));
    expect((await MuseSendJournal('h1', 'scope1', 's1').read()).single.id, id);
    expect((await MuseSendJournal('h2', 'scope1', 's1').read()).single.id, id);
    final legacy = MuseSendJournal('h1', '', 's1');
    final legacyId = newMuseSendId();
    await legacy.record(MuseUnconfirmedSend(id: legacyId, digest: digest, hasAttachments: true));
    expect(await MuseSendJournal('h2', '', 's1').read(), isEmpty);
    expect((await legacy.read()).single.id, legacyId);
    expect(await MuseSendJournal('h1', 'scope2', 's1').read(), isEmpty);
    expect(await MuseSendJournal('h1', 'scope1', 's2').read(), isEmpty);
    final prefs = await SharedPreferences.getInstance();
    final values = prefs.getKeys().map(prefs.getString).join();
    expect(values, isNot(contains('synthetic message secret')));
    expect(values, isNot(contains('same.txt')));
    await journal.settle(id);
    expect(await journal.read(), isEmpty);
  });
}
