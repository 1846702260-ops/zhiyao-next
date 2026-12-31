import 'dart:async';

import 'package:dsh_app/ui/spaces/rich_space_isolation.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:webview_flutter/webview_flutter.dart';
import 'package:webview_flutter_platform_interface/webview_flutter_platform_interface.dart';

import '../plugins/islands/support/fakes.dart';

class _Identified extends FakeWebViewController {
  _Identified(super.params);
  final int webViewIdentifier = 47;
}

class _IdentifiedPlatform extends FakeWebViewPlatform {
  @override
  PlatformWebViewController createPlatformWebViewController(PlatformWebViewControllerCreationParams params) =>
      _Identified(params);
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  const channel = MethodChannel('dsh/islands');
  final messenger = TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;

  setUp(() {
    WebViewPlatform.instance = _IdentifiedPlatform();
    debugDefaultTargetPlatformOverride = TargetPlatform.iOS;
  });

  tearDown(() {
    messenger.setMockMethodCallHandler(channel, null);
    debugDefaultTargetPlatformOverride = null;
  });

  test('native explicit true opens the precise controller only (iOS)', () async {
    final seen = <MethodCall>[];
    messenger.setMockMethodCallHandler(channel, (call) async {
      seen.add(call);
      return true;
    });
    expect(await RichSpaceIsolation.lock(WebViewController()), isTrue);
    expect(seen.single.method, 'space_isolate');
    expect(seen.single.arguments, {'id': 47});
  });

  test('Android calls the same opt-in native per-view lock', () async {
    debugDefaultTargetPlatformOverride = TargetPlatform.android;
    messenger.setMockMethodCallHandler(channel, (call) async => call.method == 'space_isolate');
    expect(await RichSpaceIsolation.lock(WebViewController()), isTrue);
  });

  test('native false, null, or wrong-type success is never a permit', () async {
    for (final value in <Object?>[
      false,
      null,
      1,
      'true',
      {'ok': true},
    ]) {
      messenger.setMockMethodCallHandler(channel, (_) async => value);
      expect(await RichSpaceIsolation.lock(WebViewController()), isFalse);
    }
  });

  test('missing plugin and platform exceptions are fail-closed', () async {
    messenger.setMockMethodCallHandler(channel, (_) async {
      throw MissingPluginException('no native isolation');
    });
    expect(await RichSpaceIsolation.lock(WebViewController()), isFalse);
    messenger.setMockMethodCallHandler(channel, (_) async {
      throw PlatformException(code: 'cannot-isolate');
    });
    expect(await RichSpaceIsolation.lock(WebViewController()), isFalse);
  });

  test('unsupported platforms and missing actual identifiers do not invoke the native hook', () async {
    var calls = 0;
    messenger.setMockMethodCallHandler(channel, (_) async {
      calls++;
      return true;
    });
    debugDefaultTargetPlatformOverride = TargetPlatform.linux;
    expect(await RichSpaceIsolation.lock(WebViewController()), isFalse);
    debugDefaultTargetPlatformOverride = TargetPlatform.iOS;
    WebViewPlatform.instance = FakeWebViewPlatform();
    expect(await RichSpaceIsolation.lock(WebViewController()), isFalse);
    expect(calls, 0);
  });

  test('native timeout does not authorize a late response', () async {
    final late = Completer<Object?>();
    messenger.setMockMethodCallHandler(channel, (_) => late.future);
    final result = RichSpaceIsolation.lock(WebViewController());
    expect(await result, isFalse);
    late.complete(true);
  });
}
