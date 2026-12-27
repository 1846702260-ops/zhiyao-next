import 'dart:io';

import 'package:dsh_app/zy_life/zy_life_api.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  final env = Platform.environment;
  test('Flutter reads native Work changes and binds Feed discussion over TLS', () async {
    final base = Uri.parse(env['ZY_TEST_TLS']!);
    SecurityContext.defaultContext.setTrustedCertificatesBytes(File(env['ZY_TEST_CERT']!).readAsBytesSync());
    final context = SecurityContext()..setTrustedCertificatesBytes(File(env['ZY_TEST_CERT']!).readAsBytesSync());
    final conn = DshConnection(
      base,
      httpClient: HttpClient(context: context),
      hostHeader: env['ZY_TEST_HOST'],
    );
    await conn.login(env['ZY_TEST_LOGIN']!);
    final client = DshClient(conn);
    try {
      final life = ZyLifeApi(client);
      final goal = (await life.listGoals()).items.first;
      final item = (await life.listFeed()).items.singleWhere((row) => row.linkedGoalIds.contains(goal.id));
      expect(goal.workTaskId, isNotEmpty);
      expect(item.eventVersion, greaterThanOrEqualTo(2));
      expect((await life.schedule())['mode'], 'off');
      expect((await life.feedFeedback(item.id, 'read', eventVersion: item.eventVersion)).unreadUpdate, isFalse);
      expect(await life.discuss(item.id, env['ZY_TEST_CHAT']!, eventVersion: item.eventVersion), hasLength(36));
      expect((await life.listFeed()).items.singleWhere((row) => row.id == item.id).eventVersion, item.eventVersion);
    } finally {
      await client.close();
    }
  }, skip: env['ZY_FEED_CLIENT'] != '1' ? 'isolated Feed Host only' : false);
}
