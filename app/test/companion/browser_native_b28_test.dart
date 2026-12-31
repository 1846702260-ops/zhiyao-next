// Real isolated owner browser/Flutter/GTK WebKit integration, not a model
// fixture or fake WebView. The separate native harness creates a live agent
// browser against its local synthetic changing page and passes only a temporary
// launch URL. No production host or Internet calls.
// ignore_for_file: depend_on_referenced_packages
import 'dart:io';
import 'dart:ui' as ui;

import 'package:crypto/crypto.dart';
import 'package:dsh_app/pets/pet_overlay_bridge.dart';
import 'package:dsh_app/pets/pet_mood.dart';
import 'package:dsh_app/pets/pet_page_pet.dart';
import 'package:dsh_app/pets/pet_signals.dart';
import 'package:dsh_app/state/connection_state.dart';
import 'package:dsh_app/state/hosts_state.dart';
import 'package:dsh_app/state/sessions_state.dart';
import 'package:dsh_app/state/settings_state.dart';
import 'package:dsh_app/ui/companion/browser_preview.dart';
import 'package:dsh_app/ui/companion/browser_tasks_api.dart';
import 'package:dsh_app/ui/companion/browser_viewer.dart';
import 'package:dsh_app/ui/companion/companion_home_page.dart';
import 'package:dsh_app/ui/companion/muse_chat.dart';
import 'package:dsh_app/ui/companion/muse_main_chat_api.dart';
import 'package:dsh_app/ui/companion/muse_tasks.dart';
import 'package:dsh_app/ui/pets/pet_hub_tabs.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_riverpod/misc.dart' show Override;
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:webview_flutter_platform_interface/webview_flutter_platform_interface.dart';

import '../../../tooling/companion/offline_http.dart';
import '../chat/support/harness.dart';
import 'webkit_surface.dart';

class _RealBinding extends LiveTestWidgetsFlutterBinding {
  @override
  bool get overrideHttpClient => false;
}

Future<void> waitReal(WidgetTester t, bool Function() predicate, String label, {int seconds = 20}) async {
  final end = DateTime.now().add(Duration(seconds: seconds));
  while (DateTime.now().isBefore(end)) {
    await t.pump(const Duration(milliseconds: 100));
    if (predicate()) return;
    await Future<void>.delayed(const Duration(milliseconds: 60));
  }
  fail('Timed out waiting for real $label');
}

String? decodedPreview(WidgetTester t) {
  final raw = find.descendant(of: find.byType(BrowserPreview), matching: find.byType(RawImage));
  if (!raw.evaluate().any((e) => (e.widget as RawImage).image != null)) return null;
  final f = find.descendant(of: find.byType(BrowserPreview), matching: find.byType(Image));
  for (final widget in t.widgetList<Image>(f)) {
    if (widget.image is MemoryImage) return sha256.convert((widget.image as MemoryImage).bytes).toString();
  }
  return null;
}

Future<void> screenshot(WidgetTester t, GlobalKey capture, String name) async {
  final output = Platform.environment['ZY_B28_SCREENSHOT_DIR'];
  if (output == null) return;
  await t.pump(const Duration(milliseconds: 100));
  final boundary = capture.currentContext!.findRenderObject()! as RenderRepaintBoundary;
  final img = await boundary.toImage(pixelRatio: 1.6);
  final bytes = await img.toByteData(format: ui.ImageByteFormat.png);
  img.dispose();
  await File('$output/$name.png').writeAsBytes(bytes!.buffer.asUint8List());
}

Future<GtkSurface> webkit() async {
  final env = Platform.environment;
  final proc = await Process.start(
    '/usr/bin/python3',
    ['test/companion/webkit_surface.py'],
    includeParentEnvironment: false,
    environment: {
      for (final k in ['DISPLAY', 'XAUTHORITY', 'HOME', 'XDG_RUNTIME_DIR', 'LANG', 'PATH'])
        if (env[k] != null) k: env[k]!,
    },
  );
  final s = GtkSurface(proc);
  WebViewPlatform.instance = s;
  return s;
}

void main() {
  final enabled = Platform.environment['ZY_B28_TEST_BASE'] != null;
  if (enabled) {
    _RealBinding();
    setUpAll(loadTestFonts);
  }
  testWidgets(
    'B28 authenticated native pet and main Chat live preview, actual WebKit first frame, owner viewport, takeover/return and stop',
    (t) async {
      SharedPreferences.setMockInitialValues({'pet.pack': 'none'});
      await t.binding.setSurfaceSize(const Size(390, 844));
      addTearDown(() => t.binding.setSurfaceSize(null));
      final environment = Platform.environment;
      final base = Uri.parse(environment['ZY_B28_TEST_BASE']!);
      expect(base.scheme, 'http');
      expect(base.host, '127.0.0.1');
      final launch = Uri.parse(environment['ZY_B28_TEST_LAUNCH_URL']!);
      expect(launch.host, '127.0.0.1');
      final old = HttpOverrides.current;
      HttpOverrides.global = CompanionOfflineHttpOverrides();
      addTearDown(() => HttpOverrides.global = old);
      final client = await DshClient.connect(launchUrl: launch.toString());
      final processes = <Process>[];
      final capture = GlobalKey();
      final taskId = environment['ZY_B28_TEST_TASK_ID']!;
      final browserId = environment['ZY_B28_TEST_BROWSER_ID']!;
      final chatId = environment['ZY_B28_TEST_CHAT_ID']!;
      final api = BrowserTasksApi(client.connection);
      final host = HostConnection(client: client, isLocal: true);
      final action = ValueNotifier((CompanionDrawerAction.newChat, 0));
      final ownerMode = find.byKey(const ValueKey('browser-actual-mode'));
      final menu = find.byKey(const ValueKey('browser-mode-menu'));
      final control = find.byKey(const ValueKey('browser-take-or-give'));
      final card = find.byKey(const ValueKey('chat-live-browser'));
      final overlay = find.byKey(const ValueKey('browser-screen-status'));
      List<Override> overrides() => [
        activeConnectionProvider.overrideWithValue(AsyncData(host)),
        settingsProvider.overrideWith(() => TestSettings(const AppSettings(loaded: true))),
        petOverlayBridgeProvider.overrideWith((ref) {}),
        petSignalsProvider.overrideWith((ref) => PetSignals(lastInteraction: DateTime.now())),
        petPagePackProvider(petPageChat).overrideWithValue(null),
        currentSessionProvider.overrideWith(() => FixedSession(null)),
      ];
      try {
        // Keep diagnostics to transport metadata, not contents or credentials.
        final plain = await client.connection.getBounded('/dsh-go/v1/browser/tasks', maxBytes: 1024 * 1024);
        final decoded = await client.connection.getBounded(
          '/dsh-go/v1/browser/tasks',
          maxBytes: 1024 * 1024,
          autoUncompress: true,
        );
        debugPrint(
          'B28 native directory transport: status=${plain.statusCode}, type=${plain.contentType}, rawGzip=${plain.body.length > 2 && plain.body[0] == 31 && plain.body[1] == 139}, decodedJson=${decoded.body.isNotEmpty && decoded.body[0] == 123}',
        );
        final list = await api.list();
        expect(list.items.where((x) => x.taskId == taskId), hasLength(1));
        final original = await api.get(taskId);
        expect(original.browser.id, browserId);
        expect(original.browser.supportsModes, isTrue);
        expect(original.browser.state, 'agent');
        final retainedOnly = environment['ZY_B29_EXPECT_RETAINED'] == '1';
        if(retainedOnly){
          expect(original.browser.readOnly,isTrue);
          expect(original.browser.retainUntil,isNotNull);
          final terminal = await readMuseTask(client,taskId);
          expect(terminal.isTerminal,isTrue);
        } else {
          expect(original.browser.previewAvailable, isTrue);
        }
        final main = MuseMainChatApi(client);
        final p = await main.read();
        expect(p, isNotNull);
        if (p!.status != MuseMainChatStatus.bound) {
          expect(p.candidates.any((x) => x.sessionId == chatId), isTrue);
          expect((await main.bind(p, chatId)).sessionId, chatId);
        } else {
          expect(p.sessionId, chatId);
        }

        if(retainedOnly) {
          // Real Work already ended; the active view is a bounded read-only
          // generation, never proof of a completed/verified task.
          var surface=await webkit(); processes.add(surface.process);
          await t.pumpWidget(RepaintBoundary(key:capture,child:testApp(
            Scaffold(body:MuseChat(onOpenLeft:(){},onOpenRight:(){},drawerAction:action)),
            overrides:overrides(),
          )));
          Future<void> readyRetained() async {
            await waitReal(t,()=>find.byType(BrowserViewer).evaluate().isNotEmpty &&
              overlay.evaluate().isEmpty && surface.pixels.value!=null &&
              find.byKey(const ValueKey('browser-native-paint-receipt')).evaluate().any((e)=>
                const {'已确认真实画面','Browser frame displayed'}.contains((e.widget as Semantics).properties.label)),
              'real retained viewer with current local ack',seconds:30);
            final now=(await api.get(taskId)).browser;
            expect(now.id,browserId);expect(now.readOnly,isTrue);expect(now.frameAcked,isTrue);
            expect(find.byKey(const ValueKey('browser-take-or-give')),findsNothing);
            expect(find.text('知遥正在使用浏览器'),findsNothing);
            expect(find.text('已结束 · 暂时可观看'),findsWidgets);
          }
          await readyRetained();
          await screenshot(t,capture,'b29-completed-retained-view');
          await t.tap(find.byKey(const ValueKey('browser-close-route')));
          await waitReal(t,()=>find.byType(BrowserViewer).evaluate().isEmpty&&card.evaluate().isNotEmpty,'close retained view');
          for(var j=0;j<10;j++){await t.pump(const Duration(milliseconds:220));}
          expect(find.byType(BrowserViewer),findsNothing,reason:'owner closed; do not automatically reopen');
          expect((await readMuseTask(client,taskId)).isTerminal,isTrue);
          surface=await webkit();processes.add(surface.process);
          await t.ensureVisible(card);await t.pump();await t.tap(card);
          await readyRetained();
          await t.tap(find.byKey(const ValueKey('browser-close-route')));
          await waitReal(t,()=>find.byType(BrowserViewer).evaluate().isEmpty,'return from reopened retained view');
          expect((await readMuseTask(client,taskId)).isTerminal,isTrue);
          debugPrint('B29 PASS completed native Work retains actual read-only viewer; close never cancels, reopen genuine ACK, no automatic reopening');
          return;
        }

        await t.pumpWidget(
          RepaintBoundary(
            key: capture,
            child: testApp(
              Scaffold(
                body: HubComputerTab(client: client, boundHost: HostRef.local),
              ),
              overrides: overrides(),
            ),
          ),
        );
        final row = find.byKey(ValueKey('computer-browser-$taskId'));
        await waitReal(t, () => row.evaluate().isNotEmpty, 'native computer list');
        await waitReal(t, () => decodedPreview(t) != null, 'decoded live Pet computer JPEG');
        final first = decodedPreview(t);
        await waitReal(
          t,
          () => decodedPreview(t) != null && decodedPreview(t) != first,
          'new physical preview from changing page',
        );
        await screenshot(t, capture, 'b28-native-pet-computer');
        debugPrint('B28 PASS actual Pet browser list and two distinct decoded Host JPEG frames');

        await t.pumpWidget(const SizedBox());
        await t.pump();
        var surface = await webkit();
        processes.add(surface.process);
        final expectAuto = original.browser.presentationIntent == 'show';
        if (environment['ZY_B29_EXPECT_AUTOSHOW'] == '1') expect(expectAuto, isTrue);
        await t.pumpWidget(
          RepaintBoundary(
            key: capture,
            child: testApp(
              Scaffold(
                body: MuseChat(onOpenLeft: () {}, onOpenRight: () {}, drawerAction: action),
              ),
              overrides: overrides(),
            ),
          ),
        );
        if (expectAuto) {
          await waitReal(t, () => find.byType(BrowserViewer).evaluate().isNotEmpty,
            'explicit owner show automatically opens real viewer', seconds: 25);
          debugPrint('B29 PASS explicit owner show intent opened native viewer without tapping');
        } else {
          await waitReal(t, () => card.evaluate().isNotEmpty, 'canonical main Chat live browser entry', seconds: 25);
          await waitReal(t, () => decodedPreview(t) != null, 'decoded Chat browser frame');
          expect(find.byType(MuseTaskCard), findsNothing);
          await screenshot(t, capture, 'b28-native-chat-preview');
          debugPrint('B28 PASS canonical main Chat real preview with no technical task card');
          await t.ensureVisible(card);
          await t.pump();
          await t.tap(card);
        }
        Future<void> visibleFrame(String label) async {
          await waitReal(
            t,
            () =>
                find.byType(BrowserViewer).evaluate().isNotEmpty &&
                overlay.evaluate().isEmpty &&
                surface.pixels.value != null,
            label,
            seconds: 25,
          );
        }

        Future<void> requireCurrentFrameAck(String label) async {
          if (environment['ZY_B29_EXPECT_ACK'] != '1') return;
          final deadline = DateTime.now().add(const Duration(seconds: 12));
          while (DateTime.now().isBefore(deadline)) {
            await t.pump(const Duration(milliseconds: 100));
            final actual = (await api.get(taskId)).browser;
            final paint = find.byKey(const ValueKey('browser-native-paint-receipt')).evaluate();
            final localAck = paint.any((e) => const {'已确认真实画面','Browser frame displayed'}.contains((e.widget as Semantics).properties.label));
            if (actual.id == browserId && actual.frameAcked && localAck) {
              debugPrint('B29 PASS real viewer frame acknowledged: $label epoch=${actual.epoch}');
              return;
            }
            await Future<void>.delayed(const Duration(milliseconds: 100));
          }
          fail('No actual native frame acknowledgement: $label');
        }
        await visibleFrame('authenticated noVNC frame');
        await requireCurrentFrameAck('initial');
        await screenshot(t, capture, 'b28-native-viewer-initial');
        debugPrint('B28 PASS native WebKit decoded first frame in full viewer');

        Future<void> switchMode(String mode) async {
          // Let previous-generation GTK capture callbacks finish; reset only
          // the test observation buffer, never any browser state.
          await t.pump(const Duration(milliseconds: 1500));
          surface.pixels.value = null;
          await t.tap(menu);
          final choice = find.byKey(ValueKey('browser-mode-$mode'));
          await waitReal(t, () => choice.evaluate().isNotEmpty, 'mode menu $mode');
          // A PopupMenuItem can be mounted before its real animated menu can
          // receive a tap. Wait for the physical hit target.
          await t.pump(const Duration(milliseconds: 420));
          await waitReal(t, () => choice.hitTestable().evaluate().isNotEmpty, 'mode menu hit target $mode');
          await t.tap(choice);
          await waitReal(
            t,
            () =>
                ownerMode.evaluate().isNotEmpty &&
                (t.widget<Text>(ownerMode).data ?? '').contains(
                  mode == 'mobile'
                      ? '手机'
                      : mode == 'desktop'
                      ? '电脑'
                      : '自动',
                ) &&
                overlay.evaluate().isEmpty &&
                surface.pixels.value != null,
            'new physical $mode viewer frame',
            seconds: 25,
          );
          final current = await api.get(taskId);
          expect(current.browser.id, browserId);
          expect(current.browser.mode, mode == 'auto' ? 'desktop' : mode);
          expect(current.browser.ownerMode, mode);
          expect(current.browser.width, mode == 'mobile' ? 480 : 1024);
          expect(current.browser.height, mode == 'mobile' ? 840 : 768);
        }

        // Agent selection under Auto is not owner pinning. Explicitly select
        // both actual modes to exercise physical viewport + authority.
        await switchMode('mobile');
        await screenshot(t, capture, 'b28-native-viewer-mobile');
        await switchMode('desktop');
        await screenshot(t, capture, 'b28-native-viewer-desktop');
        await switchMode('auto');
        debugPrint('B28 PASS actual mobile/desktop/auto RPCs, dimensions, owner preference and new frames');

        await t.pump(const Duration(milliseconds: 1500));
        surface.pixels.value = null;
        await t.tap(control);
        await visibleFrame('owner takeover framebuffer');
        await requireCurrentFrameAck('takeover');
        expect((await api.get(taskId)).browser.state, 'human');
        final keyboard = find.byKey(const ValueKey('browser-keyboard'));
        await waitReal(
          t,
          () => keyboard.evaluate().isNotEmpty && t.widget<IconButton>(keyboard).onPressed != null,
          'remote keyboard',
        );
        await t.tap(keyboard);
        await waitReal(
          t,
          () => find.byKey(const ValueKey('browser-remote-text')).evaluate().isNotEmpty,
          'remote keyboard field',
        );
        await t.binding.setSurfaceSize(const Size(844, 390));
        t.view.viewInsets = const FakeViewPadding(bottom: 160);
        await t.pump(const Duration(milliseconds: 300));
        expect(find.byKey(const ValueKey('browser-remote-text')), findsOneWidget);
        expect(find.byKey(const ValueKey('browser-stop-task')), findsOneWidget);
        expect(t.takeException(), isNull);
        t.view.resetViewInsets();
        await t.binding.setSurfaceSize(const Size(390, 844));
        await t.pump(const Duration(milliseconds: 300));
        await screenshot(t, capture, 'b28-native-viewer-takeover');
        await t.tap(control);
        await waitReal(t, () => find.text('知遥正在使用浏览器').evaluate().isNotEmpty, 'return control to same agent');
        expect((await api.get(taskId)).browser.state, 'agent');
        debugPrint('B28 PASS actual takeover, remote keyboard narrow landscape and return to agent');

        await t.tap(find.byKey(const ValueKey('browser-close-route')));
        await waitReal(
          t,
          () => card.evaluate().isNotEmpty && find.byType(BrowserViewer).evaluate().isEmpty,
          'return to same main Chat',
        );
        final retained = await api.get(taskId);
        expect(retained.browser.id, browserId);
        expect(retained.browser.active, isTrue);
        expect(retained.browser.previewAvailable, isFalse); // human profile never leaked back to thumbnail
        debugPrint('B28 PASS close retains exact browser and sensitive handoff suppresses previews');

        surface = await webkit();
        processes.add(surface.process);
        await t.ensureVisible(card);
        await t.pump();
        await t.tap(card);
        await visibleFrame('reopen same actual native task');
        await requireCurrentFrameAck('reopen');
        final before = await api.get(taskId);
        expect(before.browser.id, browserId);
        expect(before.browser.active, isTrue);
        await t.tap(find.byKey(const ValueKey('browser-stop-task')));
        final yes = find.byKey(const ValueKey('browser-confirm-stop'));
        await waitReal(t, () => yes.evaluate().isNotEmpty, 'explicit stop confirmation');
        await t.tap(yes);
        await waitReal(t, () => find.byType(BrowserViewer).evaluate().isEmpty, 'stop returns to Chat');
        final stopped = await api.get(taskId);
        expect(stopped.browser.id, browserId);
        expect(stopped.browser.active, isFalse);
        expect((await api.list()).items.where((x) => x.taskId == taskId), hasLength(1));
        debugPrint('B28 PASS re-open and actual explicit stop of exactly the original task');
      } finally {
        await t.pumpWidget(const SizedBox());
        await t.pump();
        for (final p in processes) {
          p.kill();
        }
        action.dispose();
        await client.close();
      }
    },
    skip: !enabled,
    timeout: const Timeout(Duration(seconds: 155)),
  );
}
