// The chat tab reads local history. Only an explicit send attaches a model.
// Never mount the room, its stage, or the social UI behind this tab.
import 'dart:async';
import 'dart:io';

import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter/scheduler.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:path_provider/path_provider.dart';

import '../../companion/companion_agent.dart';
import '../../companion/companion_agent_task_ui.dart';
import '../../companion/companion_initiative.dart';
import '../../companion/companion_initiative_owner.dart';
import '../../companion/companion_light.dart';
import '../../companion/companion_maps.dart';
import '../../companion/companion_memory.dart';
import '../../companion/companion_moves.dart';
import '../../companion/companion_pack.dart';
import '../../companion/companion_state.dart';
import '../../l10n/l10n.dart';
import '../../pets/pet_signals.dart';
import '../../pets/pet_state.dart';
import '../../pets/pet_prefs.dart';
import '../../speech/voice_cloud.dart';
import '../../state/chat_state.dart';
import '../../state/companion_agent_state.dart';
import '../../state/connection_state.dart';
import '../../state/home_tabs_state.dart';
import '../../state/hosts_state.dart';
import '../../state/settings_state.dart';
import '../../state/voice_model_state.dart';
import '../../state/voice_settings.dart';
import '../../state/voice_state.dart';
import '../chat/chat_header.dart';
import '../chat/voice/voice_controller.dart';
import '../pets/pet_picker.dart';
import '../pets/pet_settings_page.dart';
import '../theme/app_icons.dart';
import 'companion_log.dart';
import 'companion_page.dart';

typedef CompanionChatArchive = ({
  Directory root,
  CompanionCharacter character,
  String? source,
  List<CompanionLine> legacy,
});

final companionChatArchiveProvider = Provider<Future<CompanionChatArchive> Function()>(
  (_) => () async {
    final root = Directory('${(await getApplicationSupportDirectory()).path}/companion');
    final identity = await CompanionPackStore(root).characterIdentity();
    final history = CompanionLightHistory.at(root);
    await history.load();
    return (root: root, character: identity.character, source: identity.key, legacy: history.lines);
  },
);

class CompanionHomePage extends ConsumerStatefulWidget {
  const CompanionHomePage({super.key});
  @override
  ConsumerState<CompanionHomePage> createState() => _CompanionHomeState();
}

class _CompanionHomeState extends ConsumerState<CompanionHomePage>
    implements CompanionAgentRoomUi, CompanionInitiativeRoom {
  final _input = TextEditingController();
  final _focus = FocusNode();
  final _scroll = ScrollController();
  final _under = ValueNotifier<double>(0);
  CompanionAgent? _agent;
  CompanionAgentAttachment? _window;
  VoiceInputController? _voice;
  CompanionMemoryOwner? _memory;
  Directory? _root;
  CompanionCharacter _character = const CompanionCharacter();
  String? _source;
  String? _role;
  String? _error;
  List<CompanionLine> _legacy = const [];
  (CompanionMemoryStore, String?, Object?, Object?, String)? _revision;
  List<CompanionLogEntry> _saved = const [];
  bool _sending = false;
  bool _readHost = false;
  int _load = 0;
  late final AppLifecycleListener _lifecycle;

  void _endVoice() {
    _voice?.dispose();
    _voice = null;
  }

  @override
  void initState() {
    super.initState();
    _lifecycle = AppLifecycleListener(
      onHide: () {
        _endVoice();
        _changed();
      },
    );
    ref.listenManual(homeTabProvider, (_, next) {
      if (next == HomeTab.companion) {
        unawaited(_read());
      } else {
        _focus.unfocus();
        _endVoice();
      }
    }, fireImmediately: true);
    ref.listenManual(activeHostProvider, (_, _) => _resetBinding());
    ref.listenManual(companionModeProvider, (_, _) => _resetBinding());
  }

  void _resetBinding() {
    if (!mounted) return;
    _readHost = false;
    _error = null;
    _input.clear();
    _endVoice();
    _changed();
  }

  Future<void> _read() async {
    final epoch = ++_load;
    try {
      final archive = await ref.read(companionChatArchiveProvider)();
      if (!mounted || epoch != _load) return;
      final root = archive.root;
      final owner = await ref.read(companionMemoryOwnerProvider(root.absolute.path).future);
      if (!mounted || epoch != _load) return;
      if (_root != null && archive.source != _source) {
        _window?.detach();
        _window = null;
        _resetBinding();
      }
      _memory?.removeListener(_changed);
      _memory = owner..addListener(_changed);
      _role = archive.source == null ? null : owner.store.companionCharacterIdForSource(archive.source!);
      setState(() {
        _source = archive.source;
        _character = archive.character;
        _root = root;
        _legacy = archive.legacy;
      });
    } on Object {
      if (mounted && epoch == _load) setState(() => _error = context.l10n.companionMemoryLoadFailed);
    }
  }

  void _changed() {
    if (!mounted) return;
    if (WidgetsBinding.instance.schedulerPhase == SchedulerPhase.persistentCallbacks) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) setState(() {});
      });
    } else {
      setState(() {});
    }
  }

  bool get _busy => _sending || (_window?.isAttached == true && (_window!.preparing || _window!.running));
  bool get _light =>
      ref.read(companionModeProvider) == CompanionMode.light ||
      (ref.read(companionModeProvider) == null && ref.read(activeConnectionProvider).value == null);
  Future<void> _send() async {
    final raw = _input.text;
    if (raw.trim().isEmpty || _busy || _root == null || ref.read(homeTabProvider) != HomeTab.companion) return;
    if (_light ? ref.read(settingsProvider).apiKey.trim().isEmpty : ref.read(activeConnectionProvider).value == null) {
      return;
    }
    setState(() {
      _sending = true;
      _error = null;
      _readHost = !_light;
    });
    try {
      final agent = ref.read(companionAgentProvider);
      if (!identical(agent, _agent)) {
        _agent?.removeListener(_changed);
        _agent = agent;
        agent.addListener(_changed);
      }
      if (_window?.isAttached != true) {
        _window = agent.attach(
          root: Future.value(_root!),
          character: _character,
          moves: const CompanionMoves(),
          ui: this,
          mapHandoff: CompanionMapHandoff(ref.read(companionMapsProvider)),
          directChat: true,
        );
        _window!.updateCharacter(_character, const CompanionMoves(), sourceKey: _source);
      }
      if (_scroll.hasClients) _scroll.jumpTo(0);
      await _window!.submit(raw);
    } on Object catch (e) {
      failed(e);
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  Future<void> _openRoom() async {
    if (_busy) return;
    _focus.unfocus();
    _endVoice();
    _window?.detach();
    _window = null;
    await Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => const CompanionPage(sections: true)));
    if (mounted) await _read();
  }

  Future<void> _dictate() async {
    final voice = _voice ??=
        VoiceInputController(
            input: _input,
            observeLifecycle: false,
            bridge: ref.read(voiceBridgeProvider),
            allowRemote: (client) => mounted && ref.read(voiceSettingsProvider.notifier).allowsRemote(client),
            mode: () => ref.read(voiceSettingsProvider.notifier).ready(),
            cloud: (mode) => ref.read(voiceCloudProvider)(mode),
            cloudLikely: () => ref.read(voiceCloudLikelyProvider)(),
            modelReady: () =>
                mounted &&
                (ref.read(activeConnectionProvider).value?.isLocal ?? false) &&
                ref.read(voiceModelProvider).status == VoiceModelStatus.ready,
            client: () => mounted ? ref.read(activeConnectionProvider).value?.client : null,
          )
          ..onMessage = (msg) {
            if (mounted) setState(() => _error = msg.text);
          }
          ..addListener(_changed);
    if (voice.active) {
      await voice.stop();
    } else {
      await voice.start();
    }
  }

  @override
  void dispose() {
    _load++;
    _lifecycle.dispose();
    _memory?.removeListener(_changed);
    _agent?.removeListener(_changed);
    _window?.detach();
    _voice?.dispose();
    _focus.dispose();
    _input.dispose();
    _scroll.dispose();
    _under.dispose();
    super.dispose();
  }

  List<CompanionLogEntry> _history(bool light, String? id) {
    final window = _window?.isAttached == true ? _window : null;
    if (!light) {
      if (id == null || !_readHost) return [];
      final chat = ref.watch(chatProvider(id));
      return companionLogFromChat(chat.items);
    }
    final store = _memory?.store;
    if (store == null) return const [];
    final archive = store.archive;
    final legacyName = context.l10n.companionLegacyConversation;
    final role = window?.characterId ?? _role;
    final revision = (store, role, archive['next_seq'], archive['control_revision'], legacyName);
    if (_revision != revision) {
      _saved = companionSavedLightEntries(store, role, legacyName: legacyName);
      _revision = revision;
    }
    return [
      ...companionLogFromLight(_legacy),
      ..._saved,
      ...companionLogFromLight(const [], speaking: window?.pendingText),
    ];
  }

  @override
  Widget build(BuildContext context) {
    final l = context.l10n;
    final theme = Theme.of(context);
    final colors = theme.colorScheme;
    final active = ref.watch(homeTabProvider) == HomeTab.companion;
    final mode = ref.watch(companionModeProvider);
    final light = mode == CompanionMode.light || (mode == null && ref.watch(activeConnectionProvider).value == null);
    final id = light || _root == null ? null : ref.watch(companionCharacterChatIdProvider(_source));
    final entries = _history(
      light,
      id,
    ).where((line) => line.speaker == CompanionLogSpeaker.her || line.speaker == CompanionLogSpeaker.you).toList();
    final pet = ref.watch(petPrefsProvider).packId;
    final pack = pet == noPetId ? null : ref.watch(petPackProvider(pet)).value;
    final caps = active ? ref.watch(voiceCapabilitiesProvider).value : null;
    final mic =
        caps?.recognizer == true ||
        (caps?.recorder == true &&
            (ref.read(voiceCloudLikelyProvider)() ||
                (ref.exists(voiceModelProvider) && ref.watch(voiceModelProvider).status == VoiceModelStatus.ready)));
    final inset = MediaQuery.paddingOf(context).top;
    final header = inset + 56 + MediaQuery.textScalerOf(context).scale(15) * 1.5;
    final connected = light
        ? ref.watch(settingsProvider.select((s) => s.apiKey.trim().isNotEmpty))
        : ref.watch(activeConnectionProvider).value != null;
    final notice =
        _error ??
        (connected
            ? null
            : light
            ? l.companionLightNoKey
            : l.companionNotConnectedTryLight);
    return Padding(
      key: const ValueKey('companion-home-page'),
      padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(context).bottom),
      child: Column(
        children: [
          Expanded(
            child: Stack(
              children: [
                NotificationListener<ScrollMetricsNotification>(
                  onNotification: (n) {
                    _under.value = (n.metrics.extentAfter / 24).clamp(0, 1);
                    return false;
                  },
                  child: NotificationListener<ScrollNotification>(
                    onNotification: (n) {
                      _under.value = (n.metrics.extentAfter / 24).clamp(0, 1);
                      return false;
                    },
                    child: ListView.builder(
                      reverse: true,
                      controller: _scroll,
                      padding: EdgeInsets.fromLTRB(14, header + 10, 14, 12),
                      itemCount: entries.length,
                      itemBuilder: (context, i) {
                        final entry = entries[entries.length - 1 - i];
                        final mine = entry.speaker == CompanionLogSpeaker.you;
                        return Align(
                          alignment: mine ? Alignment.centerRight : Alignment.centerLeft,
                          child: Container(
                            constraints: BoxConstraints(maxWidth: MediaQuery.sizeOf(context).width * .81),
                            margin: const EdgeInsets.symmetric(vertical: 5),
                            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 11),
                            decoration: BoxDecoration(
                              color: mine ? colors.primaryContainer : colors.surfaceContainerHigh,
                              borderRadius: BorderRadius.circular(21),
                            ),
                            child: Text(
                              entry.text,
                              style: theme.textTheme.bodyLarge?.copyWith(
                                color: mine ? colors.onPrimaryContainer : colors.onSurface,
                              ),
                            ),
                          ),
                        );
                      },
                    ),
                  ),
                ),
                if (entries.isEmpty)
                  Positioned.fill(
                    top: header,
                    child: Center(
                      child: !light && id != null && !_readHost
                          ? TextButton.icon(
                              onPressed: () => setState(() => _readHost = true),
                              icon: const Icon(AppIcons.history),
                              label: Text(l.companionLogTitle),
                            )
                          : Text(l.companionInputHint('知遥'), style: theme.textTheme.titleMedium),
                    ),
                  ),
                Positioned(
                  top: 0,
                  left: 0,
                  right: 0,
                  child: ChatHeaderBackdrop(height: header, progress: _under),
                ),
                Positioned(
                  top: inset,
                  left: 8,
                  right: 8,
                  height: header - inset,
                  child: Stack(
                    alignment: Alignment.center,
                    children: [
                      Align(
                        alignment: Alignment.centerLeft,
                        child: PopupMenuButton<int>(
                          key: const ValueKey('companion-menu'),
                          icon: const Icon(AppIcons.menu),
                          onSelected: (i) {
                            if (i == 1) {
                              PetSettingsPage.open(context);
                            } else {
                              unawaited(_openRoom());
                            }
                          },
                          itemBuilder: (_) => [
                            PopupMenuItem(
                              value: 0,
                              enabled: !_busy,
                              key: const ValueKey('companion-open-room'),
                              child: Text(l.companionTitle),
                            ),
                            PopupMenuItem(
                              value: 1,
                              key: const ValueKey('companion-open-pet'),
                              child: Text(l.botsPetSettings),
                            ),
                            PopupMenuItem(
                              value: 2,
                              enabled: !_busy,
                              key: const ValueKey('companion-open-initiative'),
                              child: Text(l.navCompanionInitiative),
                            ),
                          ],
                        ),
                      ),
                      Column(
                        mainAxisAlignment: MainAxisAlignment.center,
                        children: [
                          if (pack != null) SizedBox.square(dimension: 48, child: PetPreview(pack: pack, side: 48)),
                          Text(
                            '知遥',
                            style: theme.textTheme.titleSmall?.copyWith(
                              fontSize: 15,
                              height: 1.25,
                              fontWeight: FontWeight.bold,
                            ),
                          ),
                        ],
                      ),
                      Align(
                        alignment: Alignment.centerRight,
                        child: IconButton(
                          tooltip: l.companionTitle,
                          onPressed: _busy ? null : _openRoom,
                          icon: const Icon(AppIcons.companionInvite),
                        ),
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ),
          if (notice != null)
            TextButton(
              onPressed: _busy ? null : _openRoom,
              child: Text(notice, maxLines: 3, overflow: TextOverflow.ellipsis),
            ),
          if (_busy) const LinearProgressIndicator(minHeight: 2),
          SafeArea(
            top: false,
            minimum: const EdgeInsets.fromLTRB(12, 6, 12, 8),
            child: Material(
              color: colors.surfaceContainerHigh,
              borderRadius: BorderRadius.circular(26),
              child: Row(
                children: [
                  const SizedBox(width: 16),
                  Expanded(
                    child: TextField(
                      key: const ValueKey('companion-draft'),
                      controller: _input,
                      focusNode: _focus,
                      maxLines: 4,
                      minLines: 1,
                      decoration: InputDecoration(
                        hintText: l.companionInputHint('知遥'),
                        border: InputBorder.none,
                        isCollapsed: true,
                      ),
                    ),
                  ),
                  if (mic)
                    IconButton(
                      tooltip: l.companionVoice,
                      onPressed: _dictate,
                      icon: Icon(_voice?.active == true ? AppIcons.stop : AppIcons.voice),
                    ),
                  ValueListenableBuilder<TextEditingValue>(
                    valueListenable: _input,
                    builder: (_, v, _) => IconButton.filled(
                      key: const ValueKey('companion-send'),
                      tooltip: l.companionSend,
                      onPressed: _busy || !connected || v.text.trim().isEmpty || _root == null ? null : _send,
                      icon: const Icon(AppIcons.send),
                    ),
                  ),
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }

  @override
  bool get stageReady => false;
  @override
  String get forgottenNotice => context.l10n.companionMemoryForgotten;
  @override
  CompanionInitiativeRoom get initiativeRoom => this;
  @override
  CompanionInitiativeView get initiativeView => CompanionInitiativeView(
    visible: false,
    resumed: false,
    blocked: true,
    accessible: false,
    enabled: false,
    notificationAvailable: false,
    contextKey: 'chat',
  );
  @override
  bool get hasInvitation => false;
  @override
  CompanionAgentTaskUi tasks({required bool Function() isCurrent}) => CompanionBackgroundTaskUi(isCurrent);
  @override
  void committed(String raw) {
    if (mounted && raw == _input.text) _input.clear();
  }

  @override
  void failed(Object error, {String? retry}) {
    if (mounted) setState(() => _error = context.l10n.companionSendFailed);
  }

  @override
  void controlChanged({required bool own}) => _changed();
  @override
  void connectionChanged() => _changed();
  @override
  void detached() {}
  @override
  void widgetClearPending() {}
  @override
  void vitalsChanged(CompanionSnapshot snapshot) {}
  @override
  Future<void> greet(DateTime? lastVisit, bool Function() isCurrent) async {}
  @override
  bool presentFollowup(CompanionInitiativeDisplay display, String line) => false;
  @override
  String? get lastShownFollowupId => null;
  @override
  void hideFollowup(String ticketId) {}
  @override
  bool canPresent(CompanionInitiativeTicket ticket) => false;
  @override
  void show(CompanionInitiativeDisplay display) {}
  @override
  void hide(String ticketId) {}
  @override
  void retime(String ticketId, int? expiresAtMono) {}
  @override
  void rest(CompanionInitiativeEffect intent) {}
}
