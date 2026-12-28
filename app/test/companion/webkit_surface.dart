// Linux integration test only. Render WebKitGTK's live pixel buffer in Flutter.
// ignore_for_file: depend_on_referenced_packages
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter/widgets.dart';
import 'package:webview_flutter_platform_interface/webview_flutter_platform_interface.dart';

class GtkSurface extends WebViewPlatform {
  GtkSurface(this.process);
  final Process process;
  final pixels = ValueNotifier<Uint8List?>(null);
  @override
  PlatformWebViewController createPlatformWebViewController(PlatformWebViewControllerCreationParams params) =>
      _Controller(params, this);
  @override
  PlatformWebViewWidget createPlatformWebViewWidget(PlatformWebViewWidgetCreationParams params) =>
      _Surface(params, pixels);
  @override
  PlatformNavigationDelegate createPlatformNavigationDelegate(PlatformNavigationDelegateCreationParams params) =>
      _Delegate(params);
}

class _Delegate extends PlatformNavigationDelegate {
  _Delegate(super.params) : super.implementation();
  @override
  Future<void> setOnNavigationRequest(NavigationRequestCallback callback) async {}
}

class _Controller extends PlatformWebViewController {
  _Controller(super.params, this.surface) : super.implementation();
  final GtkSurface surface;
  @override
  Future<void> setJavaScriptMode(JavaScriptMode javaScriptMode) async {}
  @override
  Future<void> setPlatformNavigationDelegate(PlatformNavigationDelegate handler) async {}
  @override
  Future<void> addJavaScriptChannel(JavaScriptChannelParams channel) async {
    surface.process.stderr.transform(utf8.decoder).listen(debugPrint);
    surface.process.stdout.transform(utf8.decoder).transform(const LineSplitter()).listen((line) {
      if (line.startsWith('js ')) channel.onMessageReceived(JavaScriptMessage(message: line.substring(3)));
      if (line.startsWith('png ')) surface.pixels.value = base64Decode(line.substring(4));
    });
  }

  @override
  Future<void> loadHtmlString(String html, {String? baseUrl}) async =>
      surface.process.stdin.writeln(jsonEncode(['html', html]));
  @override
  Future<void> runJavaScript(String javaScript) async => surface.process.stdin.writeln(jsonEncode(['js', javaScript]));
}

class _Surface extends PlatformWebViewWidget {
  _Surface(super.params, this.pixels) : super.implementation();
  final ValueNotifier<Uint8List?> pixels;
  @override
  Widget build(BuildContext context) => ValueListenableBuilder<Uint8List?>(
    valueListenable: pixels,
    builder: (_, bytes, child) =>
        bytes == null ? const SizedBox.expand() : Image.memory(bytes, fit: BoxFit.contain, gaplessPlayback: true),
  );
}
