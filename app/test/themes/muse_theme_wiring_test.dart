import 'dart:convert';
import 'dart:io';
import 'dart:ui' as ui;

import 'package:dsh_app/l10n/gen/app_localizations.dart';
import 'package:dsh_app/pets/pet_overlay_bridge.dart';
import 'package:dsh_app/pets/pet_signals.dart';
import 'package:dsh_app/pets/pet_mood.dart';
import 'package:dsh_app/state/chat_state.dart';
import 'package:dsh_app/state/connection_state.dart';
import 'package:dsh_app/state/hosts_state.dart';
import 'package:dsh_app/state/sessions_state.dart';
import 'package:dsh_app/state/settings_state.dart';
import 'package:dsh_app/themes/theme_library.dart';
import 'package:dsh_app/ui/chat/chat_screen.dart';
import 'package:dsh_app/ui/chat/composer.dart';
import 'package:dsh_app/ui/chat/widgets/user_bubble.dart';
import 'package:dsh_app/ui/companion/companion_home_page.dart' show CompanionDrawerAction;
import 'package:dsh_app/ui/companion/muse_chat.dart';
import 'package:dsh_app/ui/companion/muse_message.dart';
import 'package:dsh_app/ui/theme/theme.dart';
import 'package:dsh_app/ui/wallpaper/wallpaper_backdrop.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_riverpod/misc.dart' show Override;
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../chat/support/harness.dart';
import '../chat/support/sample_chat.dart';
import '../support/companion_notes_peer.dart';
import '../support/test_fonts.dart';

const _human = '请帮我整理今天的读书笔记。';
const _reply = '已经整理好。先记住三个重要观点，再安排可执行的下一步。';
const _chat = 'theme-chat-fixture';
const _work = 'theme-work-fixture';
final _hostKey = jsonEncode([HostRef.local.kind.name, HostRef.local.id]);
final _state = ChatState(
  loading: false,
  connection: DshConnectionState.connected,
  items: [user(1, _human), assistant(2, _reply)],
);

class _Peer extends HostModelRoute {
  @override
  ({int status, String contentType, Stream<List<int>> body}) answerUri(
    String method,
    Uri uri,
    Map<String, Object?>? body,
  ) {
    ({int status, String contentType, Stream<List<int>> body}) json(Object value) =>
        (status: 200, contentType: 'application/json', body: Stream.value(utf8.encode(jsonEncode(value))));
    if (method == 'POST' && uri.path.startsWith('/api/')) {
      final name = body?['method'];
      final value = switch (name) {
        'agentPresets/list' => {
          'presets': [
            {'id': 'dsh-go-companion'},
          ],
        },
        'session/projections' => {
          'asOfSeq': 0,
          'values': {'agentPreset': 'dsh-go-companion'},
        },
        _ => null,
      };
      if (value != null) {
        return json({
          'type': 'server-response',
          'rpcId': body?['rpcId'],
          'result': {'ok': true, 'value': value},
        });
      }
    }
    if (uri.path == '/dsh-go/v1/capabilities') {
      return json({
        'v': 1,
        'bridge': '0.4.0',
        'capabilities': ['muse-tasks', 'zy-control-v1'],
      });
    }
    if (uri.path == '/dsh-go/v1/muse/tasks') return json({'v': 1, 'tasks': []});
    return super.answerUri(method, uri, body);
  }
}

ThemeData _theme(ThemePack? pack, Brightness brightness, [Map<String, String> fonts = const {}]) {
  final accent = pack == null ? AppAccent.mist : AppAccent.fromThemePack(pack);
  final base = brightness == Brightness.dark
      ? buildDarkTheme(accent: accent, themePack: pack, loadedFonts: fonts)
      : buildLightTheme(accent: accent, themePack: pack, loadedFonts: fonts);
  return withTestFonts(base.copyWith(textTheme: base.textTheme.apply(fontFamilyFallback: const [cjkFamily])));
}

Widget _app({
  required GlobalKey shot,
  required ValueNotifier<ThemeData> theme,
  required Widget page,
  List<Override> overrides = const [],
}) => RepaintBoundary(
  key: shot,
  child: ProviderScope(
    overrides: overrides,
    child: ValueListenableBuilder(
      valueListenable: theme,
      builder: (context, value, _) => MaterialApp(
        theme: value,
        locale: const Locale('zh'),
        localizationsDelegates: L10n.localizationsDelegates,
        supportedLocales: L10n.supportedLocales,
        home: page,
        debugShowCheckedModeBanner: false,
      ),
    ),
  ),
);

Future<void> _capture(WidgetTester tester, GlobalKey shot, String name) async {
  final dir = Platform.environment['MUSE_THEME_SCREENSHOTS'];
  if (dir == null) return;
  final boundary = shot.currentContext!.findRenderObject()! as RenderRepaintBoundary;
  await tester.runAsync(() async {
    final image = await boundary.toImage(pixelRatio: 2);
    final png = await image.toByteData(format: ui.ImageByteFormat.png);
    Directory(dir).createSync(recursive: true);
    File('$dir/$name.png').writeAsBytesSync(png!.buffer.asUint8List());
    image.dispose();
  });
}

Future<void> _settle(WidgetTester tester) async {
  await pumpFrames(tester, 8);
  await tester.pump(const Duration(seconds: 1));
  await tester.runAsync(() async {
    await Future<void>.delayed(const Duration(milliseconds: 80));
  });
  await pumpFrames(tester, 6);
}

ShapeDecoration _userDec(WidgetTester t, Finder scope) => t
    .widgetList<DecoratedBox>(find.descendant(of: scope, matching: find.byType(DecoratedBox)))
    .map((w) => w.decoration)
    .whereType<ShapeDecoration>()
    .first;

void main() {
  late ThemePack? privatePack;
  Map<String, String> privateFonts = {};
  Directory? privateRoot;
  setUpAll(() async {
    await loadTestFonts();
    // Widget tests do not automatically see a phone's system serif fallback.
    // Load a real installed CJK serif, or the test font's proven CJK fallback.
    final fontDir = Platform.environment['DSH_TEST_FONT_DIR'] ?? '/usr/share/fonts/noto-cjk';
    final serif = [
      '$fontDir/NotoSerifSC-VF.ttf',
      '/usr/share/fonts/opentype/noto/NotoSerifCJK-Regular.ttc',
      '$fontDir/NotoSansCJK-Regular.ttc',
    ].map(File.new).firstWhere((file) => file.existsSync());
    await ui.loadFontFromList(serif.readAsBytesSync(), fontFamily: 'serif');
    final zip = Platform.environment['DSH_PRIVATE_THEME_TEST_ZIP'];
    privatePack = null;
    if (zip != null) {
      privateRoot = await Directory.systemTemp.createTemp('muse-theme-private-');
      final library = ThemeLibrary(() async => privateRoot!);
      final installed = await library.install(File(zip));
      privatePack = await library.load(installed.id);
      privateFonts = await ThemeFonts.instance.loadFor(privatePack);
      expect(privateFonts.length, greaterThan(0), reason: 'actual pack fonts loaded');
    }
  });
  tearDownAll(() async {
    if (privateRoot != null) await privateRoot!.delete(recursive: true);
  });

  testWidgets('same original Chat message retains live outline, assistant style, role asset and selection', (
    tester,
  ) async {
    usePhoneView(tester);
    final root = await tester.runAsync(() async {
      final d = await Directory.systemTemp.createTemp('muse-theme-synthetic-');
      await File('${d.path}/avatar.png').writeAsBytes(tinyPng);
      return d;
    });
    addTearDown(() async {
      if (root != null) await root.delete(recursive: true);
    });
    final pack = ThemePack(
      id: 'synthetic-message-style',
      name: 'Synthetic',
      folderPath: root!.path,
      palette: const ThemePaletteSpec(
        light: ThemeColorOverrides(
          userBubbleBorder: 0xffaa3300,
          assistantBubble: 0x80ffffff,
          assistantBorder: 0xff117733,
          onAssistantBubble: 0xff111111,
        ),
      ),
      shapes: const ThemeShapeSpec(cornerStyle: ThemeCornerStyle.bevel, bubbleRadius: 18, cardRadius: 20),
      components: const ThemeComponentSpec(
        userBubbleStyle: ThemeUserBubbleStyle.outlined,
        assistantStyle: ThemeAssistantStyle.card,
        assistantLabel: ThemeLocalizedText(zh: '合成身份'),
        assistantAvatar: 'avatar.png',
      ),
    );
    final theme = ValueNotifier(_theme(pack, Brightness.light));
    addTearDown(theme.dispose);
    final shot = GlobalKey();
    Widget msg(String text, bool mine) =>
        MuseMessage(text: text, mine: mine, reaction: null, onReact: (_) {}, onReply: (_) {});
    await tester.pumpWidget(
      _app(
        shot: shot,
        theme: theme,
        page: Scaffold(body: Column(children: [msg(_human, true), msg(_reply, false)])),
      ),
    );
    await _settle(tester);
    final user = find.ancestor(of: find.text(_human), matching: find.byType(MuseMessage));
    final decoration = _userDec(tester, user);
    expect(decoration.shape, isA<BeveledRectangleBorder>());
    expect((decoration.shape as BeveledRectangleBorder).side.color, const Color(0xffaa3300));
    expect(decoration.color!.a, closeTo(.72, .01));
    expect(find.text('合成身份'), findsOneWidget);
    expect(find.byType(Image), findsOneWidget);
    // The actual original text is still interactive; the theme's avatar and
    // label are decoration only and never enter the selected message text.
    await tester.longPress(find.text(_reply));
    await tester.pumpAndSettle();
    await tester.tap(find.text('选择文字'));
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('muse-preview-selectable')), findsOneWidget);
    expect(find.text(_reply), findsWidgets);
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  for (final brightness in Brightness.values) {
    testWidgets('actual Chat reuses themed Work message styles and switches in place $brightness', (tester) async {
      usePhoneView(tester);
      SharedPreferences.setMockInitialValues({'muse.chat.session.v1.$_hostKey': _chat});
      final theme = ValueNotifier(_theme(ThemePack.paper, brightness));
      final shot = GlobalKey();
      final client = DshClient(hostModelConnection(_Peer()));
      final action = ValueNotifier((CompanionDrawerAction.newChat, 0));
      addTearDown(client.close);
      addTearDown(action.dispose);
      addTearDown(theme.dispose);
      await tester.pumpWidget(
        _app(
          shot: shot,
          theme: theme,
          page: WallpaperBackdrop(
            child: MuseChat(onOpenLeft: () {}, onOpenRight: () {}, drawerAction: action),
          ),
          overrides: [
            settingsProvider.overrideWith(() => TestSettings(const AppSettings(loaded: true))),
            activeConnectionProvider.overrideWithValue(AsyncData(HostConnection(client: client, isLocal: true))),
            currentSessionProvider.overrideWith(() => FixedSession(_work)),
            chatProvider.overrideWith2(
              (id) => FakeChatController(id, id == _chat ? _state : const ChatState(loading: false)),
            ),
            petOverlayBridgeProvider.overrideWith((_) {}),
            petSignalsProvider.overrideWith((_) => PetSignals(lastInteraction: DateTime(2026))),
          ],
        ),
      );
      await _settle(tester);
      final messages = find.byType(MuseMessage);
      expect(messages, findsNWidgets(2));
      final userScope = find.ancestor(of: find.text(_human), matching: messages);
      final replyText = find.text(_reply);
      final ctx = tester.element(replyText);
      final style = DshThemeStyle.of(ctx);
      expect(_userDec(tester, userScope).shape, style.bubbleShape());
      expect(tester.widget<Text>(replyText).style!.letterSpacing, style.typography.readingLetterSpacing);
      expect(find.byType(AppBackdrop), findsOneWidget);
      expect(find.byType(Composer), findsOneWidget);
      await _capture(tester, shot, 'public-paper-$brightness-chat');
      theme.value = _theme(ThemePack.sakuraCard, brightness);
      await _settle(tester);
      expect(messages, findsNWidgets(2));
      final current = DshThemeStyle.of(tester.element(replyText));
      expect(current.packId, ThemePack.sakuraCard.id);
      expect(_userDec(tester, userScope).shape, current.bubbleShape());
      expect(find.text(_human), findsOneWidget);
      await _capture(tester, shot, 'public-card-$brightness-chat');
      if (privatePack != null) {
        theme.value = _theme(privatePack, brightness, privateFonts);
        await _settle(tester);
        final s = DshThemeStyle.of(tester.element(replyText));
        expect(s.packId, privatePack!.id);
        expect(tester.widget<Text>(replyText).style!.fontFamily, s.readingTextStyle(AppType.chatBody(tester.element(replyText))).fontFamily);
        expect(_userDec(tester, userScope).color, DshSurfaces.of(tester.element(replyText)).userBubble);
        await _capture(tester, shot, 'private-paper-$brightness-chat');
      }
      theme.value = _theme(null, brightness);
      await _settle(tester);
      expect(DshThemeStyle.of(tester.element(replyText)).pack, isNull);
      expect(find.text(_reply), findsOneWidget);
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox.shrink());
    });
    testWidgets('actual Work over same shared backdrop and matching pack $brightness', (tester) async {
      usePhoneView(tester);
      SharedPreferences.setMockInitialValues({});
      final theme = ValueNotifier(_theme(ThemePack.paper, brightness));
      addTearDown(theme.dispose);
      final shot = GlobalKey();
      final h = ChatHarness(session: _work, states: {_work: _state});
      await tester.pumpWidget(_app(shot: shot, theme: theme, page: const ChatScreen(), overrides: h.overrides));
      await _settle(tester);
      final bubble = find.byType(UserBubble);
      expect(bubble, findsOneWidget);
      final style = DshThemeStyle.of(tester.element(bubble));
      expect(_userDec(tester, bubble).shape, style.bubbleShape());
      await _capture(tester, shot, 'public-paper-$brightness-work');
      theme.value = _theme(ThemePack.sakuraCard, brightness);
      await _settle(tester);
      await _capture(tester, shot, 'public-card-$brightness-work');
      if (privatePack != null) {
        theme.value = _theme(privatePack, brightness, privateFonts);
        await _settle(tester);
        expect(DshThemeStyle.of(tester.element(bubble)).packId, privatePack!.id);
        await _capture(tester, shot, 'private-paper-$brightness-work');
      }
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox.shrink());
    });
  }
}
