// Anonymous usage statistics end to end on the phone's side, the network
// faked: on by default; each past day once, the day after; back 7 days at
// most; off leaves only Android's daily-activity base row, with its other
// counts and their local data gone; a new install id every 90 days; 3 quiet
// tries a day; a body with exactly the contract's fields; and the counts
// coming from where they happen.

import 'dart:async';
import 'dart:convert';

import 'package:dsh_app/phone/phone_channel.dart';
import 'package:dsh_app/runtime/runtime_bridge.dart';
import 'package:dsh_app/runtime/runtime_state.dart';
import 'package:dsh_app/state/android_features.dart';
import 'package:dsh_app/state/connection_state.dart';
import 'package:dsh_app/state/notify_state.dart' show appForegroundProvider;
import 'package:dsh_app/state/phone_state.dart' show phoneChannelProvider;
import 'package:dsh_app/usage/usage_ledger.dart';
import 'package:dsh_app/usage/usage_net.dart';
import 'package:dsh_app/usage/usage_stats.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../shell/golden_harness.dart' show FakeRuntime;
import 'support.dart';

/// 知遥 Next（N1 收口）：默认不再「开箱即报」，外发须**显式授权**。
///
/// 上游原 `noticed` 同时隐含「已看过并**默认开启**」；现在两者分离，
/// 因此这里把 `enabledKey: true` 显式写入 —— 它代表主人在设置里
/// 明确同意外发，正是本组用例要验证的前置。
const noticed = {
  UsageStatsController.noticedKey: true,
  UsageStatsController.enabledKey: true,
};

/// 与 [noticed] 同义（保留别名，语义更直白）。
const authorised = noticed;

late FakeUsageHttp http;
late DateTime now;
VoidCallback? resume;

Future<void> settle() async {
  for (var i = 0; i < 30; i++) {
    await Future<void>.delayed(Duration.zero);
  }
}

Future<ProviderContainer> start({
  Map<String, Object> prefs = const {},
  String? engine,
  PhoneChannel? phone,
  UsageDevice phoneFacts = testDevice,
  String? platform,
  bool endpointConfigured = true,
}) async {
  SharedPreferences.setMockInitialValues(prefs);
  final container = ProviderContainer(
    overrides: [
      ...usageOverrides(
        clock: () => now,
        http: http,
        onResumes: (onResume) => resume = onResume,
        engine: engine,
        phone: phone,
        device: phoneFacts,
        endpointConfigured: endpointConfigured,
      ),
      if (platform != null) operatingSystemProvider.overrideWithValue(platform),
    ],
  );
  addTearDown(container.dispose);
  container.read(usageStatsProvider);
  await settle();
  return container;
}

extension on ProviderContainer {
  UsageStatsController get usage => read(usageStatsProvider.notifier);

  Future<void> count(UsageCount c, [int times = 1]) async {
    for (var i = 0; i < times; i++) {
      usage.count(c);
    }
    await settle();
  }

  /// Back to the app, the way Android says so.
  Future<void> comeBack() async {
    resume!();
    await settle();
  }
}

/// Answers the first request, then the network is gone.
class _RefusedThenOffline extends FakeUsageHttp {
  @override
  Future<int> post(Uri url, String json, {Duration timeout = const Duration(seconds: 10)}) {
    offline = requests.isNotEmpty;
    return super.post(url, json, timeout: timeout);
  }
}

/// Keeps the first answer until the test gives it.
class _FirstHeld extends FakeUsageHttp {
  final first = Completer<int>();

  @override
  Future<int> post(Uri url, String json, {Duration timeout = const Duration(seconds: 10)}) {
    if (requests.isNotEmpty) return super.post(url, json, timeout: timeout);
    urls.add(url);
    requests.add(jsonDecode(json) as Map<String, Object?>);
    return first.future;
  }
}

class _RecordingLocalConnection extends DshConnection {
  _RecordingLocalConnection() : super(Uri.parse('http://127.0.0.1:1'));

  int collectCalls = 0;

  @override
  Future<DshHttpResponse> postBytes(
    String path,
    List<int> bytes, {
    Map<String, String>? query,
    String contentType = 'application/octet-stream',
    Duration? timeout,
    bool followRedirects = true,
    int? maxResponseBytes,
    DshHttpAbort? abort,
  }) async {
    if (path == '/dsh-go/v1/usage/collect') collectCalls++;
    return DshHttpResponse(200, 'application/json', utf8.encode('{"v":1,"epoch":"e1","days":{}}'));
  }
}

class _MutableRuntime extends FakeRuntime {
  _MutableRuntime(super.initial);

  void setPhase(RuntimePhase phase, {String? mode}) {
    state = LocalRuntimeState(
      loaded: true,
      status: RuntimeStatus(phase: phase, currentExecutionMode: mode),
    );
  }
}

class _FixedLocalConnection extends LocalConnectionController {
  _FixedLocalConnection(this._connection);

  final HostConnection _connection;

  @override
  Future<HostConnection?> build() async => _connection;
}

Future<Map<String, Object?>> stored() async {
  final prefs = await SharedPreferences.getInstance();
  return {for (final k in prefs.getKeys()) k: prefs.get(k)};
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  final wasActive = UsageBuild.active;
  setUp(() {
    UsageBuild.active = true;
    // 知遥 Next（N1）：外发需显式授权（默认 false）。
    UsageBuild.egressAuthorized = true;
    http = FakeUsageHttp();
    now = DateTime(2026, 10, 28, 9);
    resume = null;
  });
  tearDown(() => UsageBuild.active = wasActive);

  // 知遥 Next（N1 收口）：上游语义为「Android 日活默认就报、关开关也照报」。
  // 本用例改为验证**新语义**：默认不外发；显式开启后才外发；
  // 关闭后**不再有任何外发**，且本地账本与 iid 保留。
  test('Android daily activity is off by default; on sends; off stops and keeps local state', () async {
    now = DateTime.utc(2026, 10, 28, 9);
    final c = await start(platform: 'android');
    await c.count(UsageCount.turns, 2);
    c.usage.chatLogUsage({'inputTokens': 123}, local: false);
    now = now.add(const Duration(days: 1));
    await c.comeBack();

    // 默认（未显式授权）：不发 v1，也不发任何 v4 日活。
    expect(http.urls.any((url) => url.path.endsWith('/v1')), isFalse);
    expect(http.requests.indexWhere((body) => body['v'] == 4), isNegative);

    // 主人显式开启 → 开始外发（含 v4 日活与 v1）。
    await c.usage.setEnabled(true);
    await settle();
    now = now.add(const Duration(days: 2));
    await c.comeBack();
    expect(http.urls.any((url) => url.path.endsWith('/v1')), isTrue);
    expect(http.requests.indexWhere((body) => body['v'] == 4), isNonNegative);
    final iid =
        (jsonDecode((await stored())[UsageStatsController.v4LedgerKey] as String) as Map<String, dynamic>)['iid'];

    // 关闭 → 不再有任何外发（原实现仍会补报日活）。
    await c.usage.setEnabled(false);
    await settle();
    final sent = http.requests.length;
    now = now.add(const Duration(days: 1));
    await c.comeBack();
    expect(http.requests, hasLength(sent), reason: '关闭后不得再有任何外发');

    // 本地账本与 iid 保留（本地记账与外发分离）。
    final kept = jsonDecode((await stored())[UsageStatsController.v4LedgerKey] as String) as Map<String, dynamic>;
    expect(kept['iid'], iid, reason: '关闭上报不得丢失本地 iid');
  });

  // 知遥 Next（N1 收口）：上游为「开箱即报」；现改为**默认不上报**，
  // 只有主人显式开启后才外发。
  test('off by default: nothing is sent before the switch is turned on', () async {
    final c = await start();
    expect(c.read(usageStatsProvider).enabled, isFalse, reason: '默认不外发');
    await c.count(UsageCount.turns, 3);
    now = DateTime(2026, 10, 29, 9);
    await c.comeBack();
    expect(http.days, isEmpty, reason: '默认不发送任何一天');
    expect(http.requests, isEmpty);
  });

  test('a past day goes out once, the day after; today waits for tomorrow', () async {
    final c = await start(prefs: authorised);
    await c.count(UsageCount.turns, 2);
    await c.count(UsageCount.voice);
    await c.comeBack();
    expect(http.requests, isEmpty, reason: 'today is still being counted');

    now = DateTime(2026, 10, 29, 8);
    await c.comeBack();
    await c.comeBack();
    now = DateTime(2026, 10, 29, 22);
    await c.comeBack();
    expect(http.days, ['2026-10-28'], reason: 'one request for the 28th, however often the app comes back');
    expect(http.requests.single['counts'], {'turns': 2, 'voice': 1, 'phone': 0, 'share': 0, 'gen': 0, 'plugins': 0});

    now = DateTime(2026, 10, 30, 8);
    await c.comeBack();
    expect(http.days, ['2026-10-28', '2026-10-29'], reason: 'the 29th was a day in use, with nothing counted');
  });

  test('a cold start sends what is due, at most 7 days back, oldest first', () async {
    final ledger = UsageLedger();
    for (var d = 15; d <= 27; d++) {
      ledger.count(UsageCount.share, DateTime(2026, 10, d, 20));
    }
    final c = await start(prefs: {...noticed, UsageStatsController.daysKey: ledger.encode()});
    expect(http.days, [for (var d = 21; d <= 27; d++) '2026-10-$d']);
    await c.comeBack();
    expect(http.requests, hasLength(7));
    // All sent, nothing older kept; today (in use) is all that is left.
    final left = UsageLedger.decode((await stored())[UsageStatsController.daysKey] as String?);
    expect(left.days.keys, ['2026-10-28']);
  });

  // 知遥 Next（N1 收口）：上游语义为「关闭即连本地数据一起删」。
  // 现按「本地记账与外发分离」改为：关闭**只停外发**，
  // 本地 iid / 账本 / 计数一律保留，只是不再发出去。
  test('off: no request at all, and the local ledger plus install id are kept', () async {
    final c = await start(prefs: authorised);
    await c.count(UsageCount.turns, 4);
    now = DateTime(2026, 10, 29, 9);
    await c.comeBack();
    expect(http.requests, hasLength(1));
    final firstId = http.requests.single['iid'];
    await c.count(UsageCount.gen);
    expect((await stored())[UsageStatsController.iidKey], firstId);

    await c.usage.setEnabled(false);
    await settle();
    final prefs = await stored();
    expect(prefs[UsageStatsController.enabledKey], isFalse);
    // 本地数据必须保留（不再像上游那样清空）。
    expect(prefs[UsageStatsController.iidKey], firstId, reason: '关闭不得丢弃 install id');
    expect(prefs.containsKey(UsageStatsController.daysKey), isTrue,
        reason: '关闭不得清空本地账本');
    expect(prefs.containsKey(UsageStatsController.failedAtKey), isFalse,
        reason: '外发失败重试标记应清掉');

    // Days go by with the app in use: still not a single request.
    for (var d = 29; d <= 31; d++) {
      now = DateTime(2026, 10, d, 12);
      await c.count(UsageCount.turns, 2);
      c.usage.plugins(3);
      await c.comeBack();
      await c.usage.send();
    }
    expect(http.requests, hasLength(1), reason: '关闭后不得有任何外发');
    expect((await stored()).containsKey(UsageStatsController.daysKey), isTrue,
        reason: '关闭期间仍应继续本地记账');

    // A cold start remembers it is off.
    final again = await start(prefs: Map<String, Object>.from(await stored()));
    expect(again.read(usageStatsProvider).enabled, isFalse);
  });

  // 知遥 Next（N1 收口，按 #7575167641）：没有配置端点 = 明确不可用、零外发，
  // 但本地记账照常（数据留给主人）。
  test('no endpoint: not one request, even with the switch on; local counting goes on', () async {
    UsageBuild.active = false;
    now = DateTime(2026, 11, 1, 9);
    final c = await start(prefs: authorised, endpointConfigured: false);
    expect(c.read(usageStatsProvider).enabled, isTrue);
    await c.count(UsageCount.turns, 3);
    now = DateTime(2026, 11, 2, 9);
    await c.comeBack();
    await c.usage.send();
    expect(http.requests, isEmpty, reason: '未配置端点不得外发');
    expect((await stored()).containsKey(UsageStatsController.daysKey), isTrue, reason: '本地记账照常');
  });

  // 知遥 Next（N1 收口，按 #7575167641）：未授权期间——尤其同一天里关掉又打开——
  // 记下的明细，重新授权后不得补传；本地记录一条不丢。
  test('off and on again the same day: nothing counted while off goes out (v1 and v4)', () async {
    now = DateTime(2026, 11, 1, 9);
    final c = await start(prefs: authorised, platform: 'android');
    await c.count(UsageCount.turns, 2);
    now = DateTime(2026, 11, 2, 9);
    await c.comeBack();
    expect(http.days.toSet(), {'2026-11-01'}, reason: 'v1 与 v4 各一条');
    final sentBefore = http.requests.length;

    // 同一天：关掉，再记 5 次，再打开。
    await c.usage.setEnabled(false);
    await settle();
    await c.count(UsageCount.turns, 5);
    await c.usage.setEnabled(true);
    await settle();

    // 次日：关闭那天记下的一条都不补传（v1 与 v4 同一判据）。
    now = DateTime(2026, 11, 3, 9);
    await c.comeBack();
    expect(http.requests, hasLength(sentBefore), reason: '关闭期间记的日不外发');

    // 本地记录仍在。
    final ledger = UsageLedger.decode((await stored())[UsageStatsController.daysKey] as String?);
    expect(ledger.days['2026-11-02']?.counts[UsageCount.turns], 5, reason: '本地统计保留');

    // 重新授权后新产生的日，照常发。
    await c.count(UsageCount.turns, 1);
    now = DateTime(2026, 11, 4, 9);
    await c.comeBack();
    expect(http.days.last, '2026-11-03');
  });

  test('the install id is kept 89 days and replaced on the 90th', () async {
    final c = await start(prefs: authorised);
    final made = DateTime(2026, 10, 29, 9);
    now = made;
    await c.comeBack();
    final first = http.requests.single['iid']! as String;
    expect(first, matches(RegExp(r'^[A-Za-z0-9_-]{22}$')));

    now = made.add(const Duration(days: 88));
    await c.comeBack();
    now = made.add(const Duration(days: 89));
    await c.comeBack();
    expect(http.requests.last['iid'], first);

    now = made.add(const Duration(days: 90));
    await c.comeBack();
    expect(http.requests, hasLength(3));
    expect(http.requests.last['iid'], isNot(first));
    expect(http.requests.last['iid'], matches(RegExp(r'^[A-Za-z0-9_-]{22}$')));
  });

  test('a failed send: quietly tried again later, 3 tries at most, never in a burst', () async {
    final c = await start(prefs: authorised);
    await c.count(UsageCount.turns);
    now = DateTime(2026, 10, 29, 9);
    await c.count(UsageCount.turns);
    http.offline = true;
    now = DateTime(2026, 10, 30, 9);
    await c.comeBack();
    // Two days due: the round stops at the first failure.
    expect(http.days, ['2026-10-28']);

    // Straight back: too soon to try again.
    await c.comeBack();
    await c.comeBack();
    expect(http.requests, hasLength(1));

    // Too many requests, and a server error: failures too.
    http
      ..offline = false
      ..replies.addAll([429, 503]);
    now = now.add(const Duration(minutes: 11));
    await c.comeBack();
    now = now.add(const Duration(minutes: 11));
    await c.comeBack();
    expect(http.days, ['2026-10-28', '2026-10-28', '2026-10-28']);

    // The 28th is given up after 3; the 29th still has all of its tries.
    http.offline = false;
    now = now.add(const Duration(minutes: 11));
    await c.comeBack();
    expect(http.days, ['2026-10-28', '2026-10-28', '2026-10-28', '2026-10-29']);
    await c.comeBack();
    expect(http.requests, hasLength(4));
  });

  test('400, 413, 415: that day is given up at once; the next one goes in the same round', () async {
    for (final refusal in [400, 413, 415]) {
      http = FakeUsageHttp()..replies.add(refusal);
      final ledger = UsageLedger()
        ..touch(DateTime(2026, 10, 26, 9))
        ..touch(DateTime(2026, 10, 27, 9));
      final c = await start(prefs: {...noticed, UsageStatsController.daysKey: ledger.encode()});
      expect(http.days, ['2026-10-26', '2026-10-27'], reason: '$refusal');
      now = now.add(const Duration(minutes: 30));
      await c.comeBack();
      expect(http.requests, hasLength(2), reason: '$refusal: never tried again');
      final left = UsageLedger.decode((await stored())[UsageStatsController.daysKey] as String?);
      expect(left.days.keys, ['2026-10-28'], reason: '$refusal');
      now = DateTime(2026, 10, 28, 9);
    }
  });

  test('404: the host collects nothing now; not again today, and no try used', () async {
    http.replies.add(404);
    final ledger = UsageLedger()..touch(DateTime(2026, 10, 27, 9));
    final prefs = {...noticed, UsageStatsController.daysKey: ledger.encode()};
    final c = await start(prefs: prefs);
    expect(http.days, ['2026-10-27']);
    for (final later in [const Duration(minutes: 11), const Duration(hours: 6)]) {
      now = DateTime(2026, 10, 28, 9).add(later);
      await c.comeBack();
    }
    expect(http.requests, hasLength(1));
    // A cold start the same day remembers it.
    final again = await start(prefs: Map<String, Object>.from(await stored()));
    await again.comeBack();
    expect(http.requests, hasLength(1));
    // The next day, it goes (with all of its tries).
    now = DateTime(2026, 10, 29, 9);
    await again.comeBack();
    expect(http.days, ['2026-10-27', '2026-10-27', '2026-10-28']);
  });


  test('a body the host would refuse is never sent', () async {
    // No native side: no build number, no ABI.
    final c = await start(
      prefs: authorised,
      phoneFacts: const UsageDevice(app: '0.9.9', sdk: 34, maker: 'vivo'),
    );
    await c.count(UsageCount.turns);
    now = DateTime(2026, 10, 29, 9);
    await c.comeBack();
    expect(http.requests, isEmpty);
    final left = UsageLedger.decode((await stored())[UsageStatsController.daysKey] as String?);
    expect(left.days.keys, ['2026-10-29'], reason: 'the 28th is dropped, not kept for ever');
  });

  test('every body sent passes the host\'s rules', () async {
    final ledger = UsageLedger();
    for (var d = 21; d <= 27; d++) {
      ledger
        ..count(UsageCount.turns, DateTime(2026, 10, d, 10))
        ..engine(d.isEven ? 'direct' : 'proot', DateTime(2026, 10, d, 10))
        ..plugins(d - 20, DateTime(2026, 10, d, 10));
    }
    await start(prefs: {...noticed, UsageStatsController.daysKey: ledger.encode()});
    expect(http.requests, hasLength(7));
    for (final body in http.requests) {
      expect(usageProblem(body, now), isNull, reason: '$body');
      expect(body['iid'], matches(RegExp(r'^[A-Za-z0-9_-]{21}[AQgw]$')));
    }
  });

  const phone = UsageDevice(
    app: '0.9.9',
    build: 10301000,
    sdk: 34,
    abi: 'arm64-v8a',
    maker: 'vivo',
    model: 'v2405a',
    rom: 'originos 5.0',
  );

  test(
    'v3 with the model, system and its counts; a host that refuses it gets v2, then v1, for the rest of the run',
    () async {
      http = FakeUsageHttp()..replies.addAll([400, 400]);
      final ledger = UsageLedger()
        ..touch(DateTime(2026, 10, 26, 9))
        ..touch(DateTime(2026, 10, 27, 9));
      await start(prefs: {...noticed, UsageStatsController.daysKey: ledger.encode()}, phoneFacts: phone);
      expect(
        [for (final r in http.requests) '${r['day']} v${r['v']}'],
        ['2026-10-26 v3', '2026-10-26 v2', '2026-10-26 v1', '2026-10-27 v1'],
      );
      expect(http.requests.first.keys.toSet(), usagePayloadKeysV2);
      expect((http.requests.first['counts']! as Map).keys.toSet(), usageCountKeysV3);
      expect([http.requests.first['model'], http.requests.first['rom']], ['v2405a', 'originos 5.0']);
      expect((http.requests[1]['counts']! as Map).keys.toSet(), usageCountKeys);
      expect(http.requests[2].keys.toSet(), usagePayloadKeys);
      final left = UsageLedger.decode((await stored())[UsageStatsController.daysKey] as String?);
      expect(left.days.keys, ['2026-10-28'], reason: 'both days went out');
    },
  );

  test('a host from before v3 takes v2 for the rest of the run', () async {
    http = FakeUsageHttp()..replies.add(400);
    final ledger = UsageLedger()
      ..touch(DateTime(2026, 10, 26, 9))
      ..touch(DateTime(2026, 10, 27, 9));
    await start(prefs: {...noticed, UsageStatsController.daysKey: ledger.encode()}, phoneFacts: phone);
    expect(
      [for (final r in http.requests) '${r['day']} v${r['v']}'],
      ['2026-10-26 v3', '2026-10-26 v2', '2026-10-27 v2'],
    );
  });

  test('off and on again while a v3 send waits: its 400 sends nothing from before again', () async {
    final held = _FirstHeld();
    http = held;
    final ledger = UsageLedger()..touch(DateTime(2026, 10, 26, 9));
    final c = await start(prefs: {...noticed, UsageStatsController.daysKey: ledger.encode()}, phoneFacts: phone);
    expect(held.requests, hasLength(1));
    await c.usage.setEnabled(false);
    await c.usage.setEnabled(true);
    await settle();
    held.first.complete(400);
    await settle();
    expect(held.requests, hasLength(1), reason: 'the old id and day are gone');
  });

  test('no answer to the lower contract is a failed send, not a refusal', () async {
    http = _RefusedThenOffline()..replies.add(400);
    final ledger = UsageLedger()..touch(DateTime(2026, 10, 26, 9));
    await start(prefs: {...noticed, UsageStatsController.daysKey: ledger.encode()}, phoneFacts: phone);
    expect([for (final r in http.requests) '${r['day']} v${r['v']}'], ['2026-10-26 v3', '2026-10-26 v2']);
    final left = UsageLedger.decode((await stored())[UsageStatsController.daysKey] as String?);
    expect(left.days['2026-10-26']?.tries, 1, reason: 'kept for another try');
  });

  test('the tavern, the room, calls and tokens go out in v3', () async {
    final c = await start(prefs: authorised, phoneFacts: phone);
    await c.count(UsageCount.tavern, 3);
    await c.count(UsageCount.room);
    await c.count(UsageCount.call, 2);
    c.usage
      ..tokens(1500, 200)
      ..tokens(500, 50);
    await settle();
    now = DateTime(2026, 10, 29, 9);
    await c.comeBack();
    final counts = http.requests.single['counts']! as Map<String, Object?>;
    expect(http.requests.single['v'], 3);
    expect(
      {
        for (final key in ['tavern', 'room', 'call', 'tok_in', 'tok_out']) key: counts[key],
      },
      {'tavern': 3, 'room': 1, 'call': 2, 'tok_in': 2000, 'tok_out': 250},
    );
  });

  test('the request: the endpoint, and nothing but the contract\'s fields', () async {
    final c = await start(prefs: authorised, engine: 'direct');
    await c.count(UsageCount.turns, 5);
    await c.count(UsageCount.voice, 2);
    await c.count(UsageCount.share);
    await c.count(UsageCount.gen);
    c.usage.plugins(3);
    await settle();
    now = DateTime(2026, 10, 29, 9);
    await c.comeBack();

    // 知遥 Next（N1）：不再内置上游端点，发送目标即当前配置的端点。
    expect(http.urls.single, testUsageEndpoint);
    final body = http.requests.single;
    expect(body.keys.toSet(), usagePayloadKeys);
    final counts = body['counts']! as Map<String, Object?>;
    expect(counts.keys.toSet(), usageCountKeys);
    expect(body, {
      'v': 1,
      'iid': body['iid'],
      'day': '2026-10-28',
      'app': '0.9.9',
      'build': 10301000,
      'sdk': 34,
      'abi': 'arm64-v8a',
      'maker': 'vivo',
      'lang': 'zh',
      'engine': 'direct',
      'counts': {'turns': 5, 'voice': 2, 'phone': 0, 'share': 1, 'gen': 1, 'plugins': 3},
    });
    // Nothing in it reads like content or an identifier of the phone.
    final text = jsonEncode(body);
    for (final word in ['model', 'android_id', 'imei', 'serial', 'host', 'key', 'token', 'text']) {
      expect(text.toLowerCase(), isNot(contains('"$word')), reason: word);
    }
  });

  test('a day the engine did not run says none', () async {
    final c = await start(prefs: authorised);
    now = DateTime(2026, 10, 29, 9);
    await c.comeBack();
    expect(http.requests.single['engine'], 'none');
  });

  test('phone control: each task counts once, when it starts', () async {
    final phone = FakePhone();
    final c = await start(prefs: authorised, phone: phone);
    PhoneStatus task(bool active, int id) => PhoneStatus(
      task: PhoneTaskStatus(id: id, active: active),
    );
    for (final s in [task(true, 1), task(true, 1), task(false, 1), task(true, 2), task(true, 3), task(false, 3)]) {
      phone.pushes.add(s);
      await settle();
    }
    now = DateTime(2026, 10, 29, 9);
    await c.comeBack();
    expect((http.requests.single['counts']! as Map)['phone'], 3);
  });

  test('phoneTaskStarted: a new number or active again', () {
    const idle = PhoneTaskStatus();
    expect(phoneTaskStarted(idle, const PhoneTaskStatus(active: true)), isTrue);
    expect(phoneTaskStarted(const PhoneTaskStatus(active: true), const PhoneTaskStatus(active: true)), isFalse);
    expect(
      phoneTaskStarted(const PhoneTaskStatus(id: 1, active: true), const PhoneTaskStatus(id: 2, active: true)),
      isTrue,
    );
    expect(phoneTaskStarted(const PhoneTaskStatus(id: 1, active: true), const PhoneTaskStatus(id: 1)), isFalse);
  });

  test('debug builds and tests count nothing and send nothing', () async {
    final c = await start(prefs: authorised);
    UsageBuild.active = false;
    await c.count(UsageCount.turns);
    now = DateTime(2026, 10, 29, 9);
    await c.usage.foreground();
    expect(http.requests, isEmpty);
  });

  test('debounced ledger writes flush to SharedPreferences on background transition', () async {
    final c = await start(prefs: authorised);
    await c.count(UsageCount.turns, 3);
    // Count is debounced in memory until the debounce window or background flush.
    c.read(appForegroundProvider.notifier).set(false);
    await settle();
    final saved = UsageLedger.decode((await stored())[UsageStatsController.daysKey] as String?);
    expect(saved.days['2026-10-28']?.counts[UsageCount.turns], 3);
  });

  testWidgets('background pauses usage lease timer when local engine is stopped, keeps renewing while running', (
    tester,
  ) async {
    SharedPreferences.setMockInitialValues(noticed);
    final localConn = _RecordingLocalConnection();
    final localClient = DshClient(localConn);
    late _MutableRuntime runtime;
    final c = ProviderContainer(
      overrides: [
        usageClockProvider.overrideWithValue(() => now),
        usageHttpProvider.overrideWithValue(http),
        usageDeviceProvider.overrideWithValue(() async => testDevice),
        usageLanguageProvider.overrideWithValue(() => 'zh'),
        usageResumesProvider.overrideWithValue((onResume) {
          resume = onResume;
          return () => resume = null;
        }),
        phoneChannelProvider.overrideWithValue(NoPhone()),
        operatingSystemProvider.overrideWithValue('android'),
        localRuntimeProvider.overrideWith(() {
          return runtime = _MutableRuntime(
            const LocalRuntimeState(loaded: true, status: RuntimeStatus(phase: RuntimePhase.installed)),
          );
        }),
        localConnectionProvider.overrideWith(
          () => _FixedLocalConnection(HostConnection(client: localClient, label: 'local', isLocal: true)),
        ),
      ],
    );
    try {
      c.read(usageStatsProvider);
      await tester.pump();
      await tester.pump();
      expect(c.read(usageStatsProvider).collecting, isTrue);

      // Background with local engine stopped: immediate flush once, then timer pauses (0 ticks over 5 min).
      c.read(appForegroundProvider.notifier).set(false);
      await tester.pump();
      final afterBackgroundStop = localConn.collectCalls;
      for (var i = 0; i < 5; i++) {
        await tester.pump(const Duration(minutes: 1));
      }
      expect(
        localConn.collectCalls,
        afterBackgroundStop,
        reason: 'idle stopped engine must not run periodic background lease ticks',
      );

      // Local engine running while still backgrounded: timer stays active and renews the 3-min bridge lease.
      runtime.setPhase(RuntimePhase.running, mode: 'direct');
      await tester.pump();
      for (var i = 0; i < 5; i++) {
        await tester.pump(const Duration(minutes: 1));
      }
      expect(
        localConn.collectCalls,
        afterBackgroundStop + 5,
        reason: 'running local engine must renew the 3-min usage lease every minute even in background',
      );

      // Stopping the local engine while still backgrounded pauses the timer again.
      runtime.setPhase(RuntimePhase.installed);
      await tester.pump();
      final afterEngineStopped = localConn.collectCalls;
      for (var i = 0; i < 5; i++) {
        await tester.pump(const Duration(minutes: 1));
      }
      expect(localConn.collectCalls, afterEngineStopped);
    } finally {
      c.dispose();
      await localClient.close();
      await tester.pump();
    }
  });
}
