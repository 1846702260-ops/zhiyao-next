// Fakes for usage statistics: the network, the phone control module, the
// phone's facts, and the overrides that put them in place.

import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:dsh_app/phone/phone_channel.dart';
import 'package:dsh_app/runtime/runtime_bridge.dart';
import 'package:dsh_app/runtime/runtime_state.dart';
import 'package:dsh_app/state/phone_state.dart' show phoneChannelProvider;
import 'package:dsh_app/usage/usage_ledger.dart';
import 'package:dsh_app/usage/usage_net.dart';
import 'package:dsh_app/usage/usage_stats.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/misc.dart' show Override;

import '../shell/golden_harness.dart' show FakeRuntime;

/// Records every POST; answers [reply], or throws while [offline].
class FakeUsageHttp implements UsageHttp {
  final requests = <Map<String, Object?>>[];
  final urls = <Uri>[];
  int reply = 204;
  bool offline = false;

  /// Answers for the next requests, before [reply].
  final replies = <int>[];

  List<String> get days => [for (final r in requests) r['day']! as String];

  @override
  Future<int> post(Uri url, String json, {Duration timeout = const Duration(seconds: 10)}) async {
    urls.add(url);
    requests.add(jsonDecode(json) as Map<String, Object?>);
    if (offline) throw const SocketException('offline');
    return replies.isEmpty ? reply : replies.removeAt(0);
  }
}

/// A phone control module that is there, with pushes the test sends.
class FakePhone extends PhoneChannel {
  final pushes = StreamController<PhoneStatus>.broadcast();

  @override
  Future<PhoneStatus> status() async => const PhoneStatus();

  @override
  Stream<PhoneStatus> get statusChanges => pushes.stream;
}

/// No phone control module (it never answered).
class NoPhone extends PhoneChannel {
  @override
  Future<PhoneStatus> status() async => const PhoneStatus.notReady();
}

const testDevice = UsageDevice(app: '0.9.9', build: 10301000, sdk: 34, abi: 'arm64-v8a', maker: 'vivo');

/// 测试端点：只在用例里出现，产品默认不配置。
final testUsageEndpoint = Uri.parse('https://usage.test/api/usage/v1');
final testUsageV4Endpoint = Uri.parse('https://usage.test/api/usage/v4');

/// Everything usage statistics reach for, faked: [clock], [http], the
/// phone, and the app coming to the front through [onResumes].
List<Override> usageOverrides({
  required DateTime Function() clock,
  required UsageHttp http,
  required void Function(VoidCallback? onResume) onResumes,
  String? engine,
  PhoneChannel? phone,
  UsageDevice device = testDevice,
  String lang = 'zh',
  LocalRuntimeState? runtime,
}) => [
  usageClockProvider.overrideWithValue(clock),
  usageHttpProvider.overrideWithValue(http),
  usageDeviceProvider.overrideWithValue(() async => device),
  usageLanguageProvider.overrideWithValue(() => lang),
  usageResumesProvider.overrideWithValue((onResume) {
    onResumes(onResume);
    return () => onResumes(null);
  }),
  localRuntimeProvider.overrideWith(
    () => FakeRuntime(
      runtime ??
          LocalRuntimeState(
            loaded: true,
            status: RuntimeStatus(
              phase: engine == null ? RuntimePhase.installed : RuntimePhase.running,
              currentExecutionMode: engine,
            ),
          ),
    ),
  ),
  phoneChannelProvider.overrideWithValue(phone ?? NoPhone()),
  // 知遥 Next（N1）：产品默认**不带任何端点**（没有主人自建端点就不外发），
  // 构建常量在测试里恒为空。用例断言的是「端点已配置且主人已授权」时的协议行为，
  // 所以这里给一个环回测试端点；「默认无端点即不发」由 defaults 用例单独守。
  // 放在末尾：前面几项的位置被个别用例按下标替换，不能被挤动。
  usageEndpointProvider.overrideWithValue(testUsageEndpoint),
  usageV4EndpointProvider.overrideWithValue(testUsageV4Endpoint),
];
