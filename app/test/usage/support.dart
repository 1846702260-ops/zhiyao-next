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

/// Everything usage statistics reach for, faked: [clock], [http], the
/// phone, and the app coming to the front through [onResumes].
/// 测试用统计端点：代表「主人已配置自托管端点」。
/// 用 loopback，符合产品对端点的合法性要求（https 或 loopback http）。
const String testUsageEndpointRaw = 'http://127.0.0.1:9/api/usage/v1';
final Uri testUsageEndpoint = Uri.parse(testUsageEndpointRaw);

List<Override> usageOverrides({
  required DateTime Function() clock,
  required UsageHttp http,
  required void Function(VoidCallback? onResume) onResumes,
  String? engine,
  PhoneChannel? phone,
  UsageDevice device = testDevice,
  String lang = 'zh',
  LocalRuntimeState? runtime,
  /// 知遥 Next（N1）：产品不再内置上游端点，未配置即禁止外发。
  /// 验证外发行为的用例在此显式给出一个测试端点；
  /// [endpointConfigured] 为 false 即「未配置」，用于验证不外发。
  Uri? endpoint,
  bool endpointConfigured = true,
}) => [
  usageClockProvider.overrideWithValue(clock),
  usageHttpProvider.overrideWithValue(http),
  usageEndpointProvider.overrideWithValue(endpointConfigured ? (endpoint ?? testUsageEndpoint) : null),
  usageV4EndpointProvider.overrideWithValue(endpointConfigured ? (endpoint ?? testUsageEndpoint) : null),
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
];
