import 'dart:async';

import 'private_memory_page.dart';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../desktop/platform.dart';
import '../../desktop/ui/desktop_bits.dart';
import '../../desktop/window.dart';
import '../../l10n/l10n.dart';
import '../../runtime/local_footprint.dart';
import '../../runtime/runtime_state.dart';
import '../../state/agent_backend_state.dart';
import '../../state/account_state.dart';
import '../../state/android_features.dart';
import '../../state/ask_ai.dart' show askAiAvailableProvider;
import '../../state/balance_state.dart';
import '../../state/connection_state.dart';
import '../chat/render/surface_preview.dart';
import '../../state/easter_egg_state.dart';
import '../../state/engine_settings_state.dart';
import '../../state/features_state.dart';
import '../../state/hosts_state.dart';
import '../../state/phone_state.dart';
import '../../state/plugins_state.dart';
import '../../state/sessions_state.dart';
import '../../state/settings_state.dart';
import '../../state/slim_mode_state.dart';
import '../../state/system_actions_state.dart';
import '../../state/ui_mode_state.dart';
import '../../state/update_state.dart';
import '../account/account_page.dart';
import '../account/account_widgets.dart';
import '../chat/balance_widgets.dart' show formatMoney;
import '../common/ask_ai.dart';
import '../common/overview_card.dart';
import '../common/search_capsule.dart';
import '../common/status_chip.dart';
import '../engine/engine_screen.dart';
import '../engine/engine_status.dart';
import '../engine_settings/engine_settings_hub.dart';
import '../engine_settings/web_search_page.dart';
import 'media_settings_page.dart';
import 'stargazer_plaque.dart' show StargazerHubPill, WhaleIslandSettingsBanner;
import '../features/feature_catalog.dart' show communityPage;
import '../features/feature_format.dart' show permissionName;
import '../features/permission_page.dart';
import '../onboarding/api_key_page.dart' show maskApiKey;
import '../pets/pet_settings_page.dart';
import '../phone/phone_control_screen.dart';
import '../phone/system_actions_page.dart';
import '../plugins/plugins_screen.dart';
import '../plugins/seats/plugin_settings_tiles.dart';
import '../plugins/seats/seat_probe.dart';
import '../providers/providers_page.dart';
import '../remote/agents_page.dart';
import '../remote/host_status.dart';
import '../remote/remote_screen.dart';
import '../shell/page_frame.dart';
import '../theme/app_icons.dart';
import '../theme/theme.dart';
import '../update/update_tiles.dart' show UpdateBadge;
import 'about_page.dart';
import 'appearance/appearance_page.dart';
import 'background_guide_page.dart';
import 'chat_text_size_tile.dart';
import 'diagnostics_page.dart';
import 'interface_page.dart';
import 'language_tile.dart';
import 'linux_environment_page.dart';
import 'notification_settings.dart';
import 'performance_page.dart';
import 'personalization_page.dart';
import 'privacy_page.dart';
import 'search/settings_search_page.dart';
import 'settings_widgets.dart';
import 'system_access_page.dart';
import 'voice_settings_page.dart';

/// One hue per group on the hub: rows of a group share it.
abstract final class SettingsHues {
  static const ai = 0;
  static const abilities = 4;
  static const appearance = 1;
  static const general = 5;
  static const hosts = 6;
  static const help = 7;
}

/// Settings hub: search, the overview card (account, balance, engine), then
/// six groups by what people come to do — AI, 能力, 外观, 通用, 主机, 帮助与
/// 关于. Every row that opens a page says
/// where it stands; nothing here loosens a safeguard or deletes anything:
/// those live on their own pages.
class SettingsScreen extends StatefulWidget {
  const SettingsScreen({super.key});

  @override
  State<SettingsScreen> createState() => _SettingsScreenState();
}

// Give the incoming route a light first frame. Populate AI on the next
// frame, then subscribe to host/plugin inventory when the slide finishes.
class _SettingsScreenState extends State<SettingsScreen> {
  Animation<double>? _animation;
  bool _started = false;
  int _stage = 0;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (_started) return;
    _started = true;
    // Hero discovery temporarily reports a completed animation offstage.
    final route = ModalRoute.of(context);
    final animation = route?.animation;
    if (isDesktop || MediaQuery.disableAnimationsOf(context) ||
        animation == null || (route?.offstage != true && animation.status != AnimationStatus.forward)) {
      _stage = 2;
      return;
    }
    _animation = animation..addStatusListener(_status);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted || _stage != 0) return;
      if (animation.status == AnimationStatus.completed) {
        _status(AnimationStatus.completed);
      } else if (animation.status == AnimationStatus.forward) {
        setState(() => _stage = 1);
      }
    });
  }

  void _status(AnimationStatus status) {
    if (status != AnimationStatus.completed) return;
    _animation?.removeStatusListener(_status);
    _animation = null;
    setState(() => _stage = 2);
  }

  @override
  void dispose() {
    _animation?.removeStatusListener(_status);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => _SettingsContent(stage: _stage);
}

class _SettingsContent extends ConsumerWidget {
  const _SettingsContent({required this.stage});
  final int stage;

  void _push(BuildContext context, Widget page) =>
      Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => page));

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = context.l10n;
    final desktop = isDesktop;
    final android = !desktop && ref.watch(androidSystemFeaturesProvider);
    final ios = !desktop && ref.watch(operatingSystemProvider) == 'ios';
    final slim = ref.watch(slimModeProvider);
    Widget? text(String? value, {Color? color}) =>
        value == null ? null : Text(value, style: color == null ? null : TextStyle(color: color));

    // Keep volatile host/provider values in the one group that displays them.
    // A connection, download or permission update must not rebuild/re-layout
    // the search capsule, overview and every unrelated settings group.
    final page = AppPage.list(
      title: l10n.commonSettings,
      solidBar: desktop,
      children: [
        Padding(
          padding: EdgeInsets.fromLTRB(16, desktop ? 4 : 0, 16, desktop ? 20 : 16),
          child: desktop
              ? _DesktopSettingsSearch(
                  key: const ValueKey('settings-search'),
                  hint: l10n.searchSettingsHint,
                  onTap: () => Navigator.of(context).push(SettingsSearchPage.route()),
                )
              : SearchCapsuleButton(
                  key: const ValueKey('settings-search'),
                  hint: l10n.searchSettingsHint,
                  onTap: () => Navigator.of(context).push(SettingsSearchPage.route()),
                ),
        ),
        const SettingsOverview(),
        if (slim.shows(SlimFeature.whaleIsland)) const WhaleIslandSettingsBanner(),
        if (stage >= 1) _SettingsHubGroup(
          builder: (context, ref, _) {
            final colors = DshColors.of(context);
            final permission = stage == 2 ? _permissionValue(ref) : null;
            final prefs = canEditReplyPrefs(ref)
                ? (replyPrefsSummary(ref) == null ? l10n.commonNotSet : l10n.hubValueSet)
                : null;
            return SettingsSection(
              title: l10n.hubGroupAi,
              children: [
                SettingsTile(
                  icon: AppIcons.bookmark,
                  tint: SettingsHues.ai,
                  spot: Spots.privateCloud,
                  onTap: () => _push(context, const PrivateMemoryPage()),
                ),
                SettingsTile(
                  icon: AppIcons.providers,
                  tint: SettingsHues.ai,
                  spot: SettingsIndex.entry(SettingsPageId.models),
                  onTap: () => _push(context, const ProvidersPage()),
                ),
                // Which agent chats run on, and everything about the others.
                SettingsTile(
                  icon: AppIcons.engine,
                  tint: SettingsHues.ai,
                  spot: Spots.agents,
                  value: text(switch (ref.watch(activeAgentBackendProvider)) {
                    null => l10n.agentBackendDsh,
                    final id =>
                      ref.watch(agentBackendsProvider).value?.backends.where((b) => b.id == id).firstOrNull?.label,
                  }),
                  onTap: () => _push(context, const AgentsPage()),
                ),
                SettingsTile(
                  icon: AppIcons.permissions,
                  tint: SettingsHues.ai,
                  spot: SettingsIndex.entry(SettingsPageId.permission),
                  value: text(permission?.$1, color: permission?.$2 == true ? colors.warning : null),
                  onTap: () => _push(context, PermissionPage(sessionId: ref.read(currentSessionProvider))),
                ),
                SettingsTile(
                  icon: AppIcons.profile,
                  tint: SettingsHues.ai,
                  spot: SettingsIndex.entry(SettingsPageId.personalization),
                  value: text(prefs),
                  onTap: () => _push(context, const PersonalizationPage()),
                ),
              ],
            );
          },
        ),
        if (stage == 2) _SettingsHubGroup(
          builder: (context, ref, _) {
            final colors = DshColors.of(context);
            final phoneValue = android || ios
                ? ref.watch(
                    phoneProvider.select((phone) {
                      if (!phone.loaded || !phone.status.ready) return null;
                      if (!phone.status.enabled) return l10n.hubValueOff;
                      return (ios ? phone.status.bridgeListening : phone.status.a11y.ok)
                          ? l10n.pluginsTurnedOn
                          : l10n.hubValueOneStep;
                    }),
                  )
                : null;
            final plugins = ref.watch(installedPluginsProvider.select((s) => s.value?.length));
            // Do not initiate a host settings read merely to render the hub.
            final newApi = ref.exists(engineSettingsProvider)
                ? ref.watch(
                    engineSettingsProvider.select((s) {
                      final search = s.value;
                      return search == null
                          ? null
                          : search.valueOf(const FieldRef(WebSearchSettingsPage.webNs, ['searchProvider'])) ==
                                'deepseek-search-api';
                    }),
                  )
                : null;
            return SettingsSection(
              title: l10n.hubGroupCapabilities,
              children: [
                if (!desktop)
                  if (android || ios)
                    SettingsTile(
                      icon: AppIcons.phoneControl,
                      tint: SettingsHues.abilities,
                      spot: SettingsIndex.entry(SettingsPageId.phone),
                      value: text(phoneValue, color: phoneValue == l10n.hubValueOneStep ? colors.warning : null),
                      onTap: () => _push(context, const PhoneControlScreen()),
                    )
                  else
                    SettingsTile(
                      icon: AppIcons.phoneControl,
                      tint: SettingsHues.abilities,
                      spot: SettingsIndex.entry(SettingsPageId.systemActions),
                      value: text(
                        ref.watch(systemActionsProvider.select((s) => s.enabled))
                            ? l10n.pluginsTurnedOn
                            : l10n.hubValueOff,
                      ),
                      onTap: () => _push(context, const SystemActionsPage()),
                    ),
                SettingsTile(
                  icon: AppIcons.webSearch,
                  tint: SettingsHues.abilities,
                  spot: SettingsIndex.entry(SettingsPageId.webSearch),
                  value: text(newApi == null ? null : (newApi ? l10n.engineSearchNewApiBadge : l10n.commonDefault)),
                  onTap: () => _push(context, const WebSearchSettingsPage()),
                ),
                SettingsTile(
                  icon: AppIcons.generateMedia,
                  tint: SettingsHues.abilities,
                  spot: SettingsIndex.entry(SettingsPageId.media),
                  onTap: () => _push(context, const MediaSettingsPage()),
                ),
                if (ref.watch(operatingSystemProvider) == 'ohos')
                  const LinuxEnvironmentTile(tint: SettingsHues.abilities),
                SettingsTile(
                  icon: AppIcons.plugin,
                  tint: SettingsHues.abilities,
                  spot: SettingsIndex.entry(SettingsPageId.plugins),
                  value: plugins == null || plugins == 0
                      ? null
                      : Text(
                          l10n.hubValuePlugins(plugins),
                          style: AppType.tabular(Theme.of(context).textTheme.bodyMedium!),
                        ),
                  onTap: () => _push(context, const PluginsScreen()),
                ),
                // The plugins' own settings sections, when the host has any.
                ...pluginSettingsTiles(ref, tint: SettingsHues.abilities),
              ],
            );
          },
        ),
        if (stage == 2) _SettingsHubGroup(
          builder: (context, ref, _) {
            final foldTurns = ref.watch(settingsProvider.select((s) => s.foldCompletedTurns));
            final notifier = ref.read(settingsProvider.notifier);
            return SettingsSection(
              title: l10n.hubSettingsAppearance,
              children: [
                const AppearanceEntryTile(tint: SettingsHues.appearance),
                const ChatTextSizeTile(tint: SettingsHues.appearance),
                const SurfaceToggle(),
                SettingsSwitchTile(
                  icon: AppIcons.foldTurns,
                  tint: SettingsHues.appearance,
                  spot: Spots.foldTurns,
                  value: foldTurns,
                  onChanged: (v) => unawaited(notifier.setFoldCompletedTurns(v)),
                ),
                if (slim.shows(SlimFeature.pets)) const PetEntryTile(tint: SettingsHues.appearance),
              ],
            );
          },
        ),
        if (stage == 2) _SettingsHubGroup(
          builder: (context, ref, _) {
            final colors = DshColors.of(context);
            final exempt = android ? ref.watch(batteryExemptProvider.select((s) => s.value)) : null;
            final uiMode = ref.watch(uiModeProvider.select((s) => s.mode));
            return SettingsSection(
              title: l10n.hubGroupGeneral,
              children: [
                SettingsTile(
                  icon: AppIcons.swap,
                  tint: SettingsHues.general,
                  spot: SettingsIndex.entry(SettingsPageId.interface),
                  value: Text(slim.on ? l10n.slimInterfaceValue(uiMode.label) : uiMode.label),
                  onTap: () => _push(context, const InterfacePage()),
                ),
                const LanguageSettingsTile(tint: SettingsHues.general),
                if (!desktop) const NotificationSettingsTile(tint: SettingsHues.general),
                if (!desktop) const VoiceSettingsTile(tint: SettingsHues.general),
                const PerformanceSettingsTile(tint: SettingsHues.general),
                if (desktop)
                  ValueListenableBuilder<bool>(
                    valueListenable: DesktopWindow.instance.closeToTray,
                    builder: (context, closeToTray, _) => SettingsSwitchTile(
                      key: const ValueKey('settings-close-to-tray'),
                      icon: AppIcons.computer,
                      tint: SettingsHues.general,
                      title: l10n.desktopCloseToTray,
                      subtitle: l10n.desktopCloseToTrayHint,
                      value: closeToTray,
                      onChanged: (v) => unawaited(DesktopWindow.instance.setCloseToTray(v)),
                    ),
                  ),
                if (!desktop) ...[
                  SettingsTile(
                    icon: AppIcons.keepAlive,
                    tint: SettingsHues.general,
                    spot: SettingsIndex.entry(SettingsPageId.background),
                    value: text(
                      exempt == null ? null : (exempt ? l10n.hubValueAllowed : l10n.hubValueNeedsSetup),
                      color: exempt == false ? colors.warning : null,
                    ),
                    onTap: () => _push(context, const BackgroundGuidePage()),
                  ),
                  SettingsTile(
                    icon: AppIcons.systemAccess,
                    tint: SettingsHues.general,
                    spot: SettingsIndex.entry(SettingsPageId.systemAccess),
                    onTap: () => _push(context, const SystemAccessPage()),
                  ),
                ],
                SettingsTile(
                  icon: AppIcons.privacy,
                  tint: SettingsHues.general,
                  spot: SettingsIndex.entry(SettingsPageId.privacy),
                  onTap: () => _push(context, const PrivacyPage()),
                ),
              ],
            );
          },
        ),
        if (stage == 2) _SettingsHubGroup(
          builder: (context, ref, _) {
            final engine = ref.watch(
              localRuntimeProvider.select((runtime) {
                final view = EngineStatusView.of(runtime);
                return (tone: view.tone, label: view.label);
              }),
            );
            final host = ref.watch(activeHostProvider);
            final ssh = ref.watch(hostsProvider.select((s) => s.ssh.length));
            final hostName = host.isLocal
                ? (desktop ? l10n.desktopThisComputer : l10n.commonThisPhone)
                : ref.watch(hostNameProvider(host)) ?? l10n.commonRemoteHost;
            return SettingsSection(
              title: l10n.hubGroupHosts,
              children: [
                if (!desktop)
                  SettingsTile(
                    icon: AppIcons.engine,
                    tint: SettingsHues.hosts,
                    spot: SettingsIndex.entry(SettingsPageId.engine),
                    value: StatusChip(tone: engine.tone, label: engine.label),
                    onTap: () => _push(context, const EngineScreen()),
                  ),
                SettingsTile(
                  icon: AppIcons.remoteHosts,
                  tint: SettingsHues.hosts,
                  spot: SettingsIndex.entry(SettingsPageId.remote),
                  value: ssh == 0 ? null : Text(l10n.hubValueHosts(ssh)),
                  onTap: () => _push(context, const RemoteScreen()),
                ),
                SettingsTile(
                  icon: AppIcons.configure,
                  tint: SettingsHues.hosts,
                  spot: SettingsIndex.entry(SettingsPageId.engineParams),
                  value: Text(hostName),
                  onTap: () => _push(context, const EngineSettingsHubPage()),
                ),
              ],
            );
          },
        ),
        if (stage == 2) _SettingsHubGroup(
          builder: (context, ref, _) {
            final update = ref.watch(
              appUpdateProvider.select((s) => (newVersion: s.hasUpdate && !s.isSkipped, version: s.current.name)),
            );
            final newVersion = update.newVersion;
            return SettingsSection(
              title: l10n.hubGroupHelp,
              children: [
                if (ref.watch(askAiAvailableProvider))
                  SettingsTile(
                    key: const ValueKey('settings-ask-ai'),
                    icon: AppIcons.askAi,
                    tint: SettingsHues.help,
                    spot: Spots.askAi,
                    value: Text(l10n.askAiTooltip),
                    onTap: () => unawaited(askAi(context, AskAiTopic.overview)),
                  ),
                if (slim.shows(SlimFeature.community))
                  SettingsTile(
                    icon: AppIcons.community,
                    tint: SettingsHues.help,
                    spot: Spots.community,
                    onTap: () => _push(context, communityPage()),
                  ),
                SettingsTile(
                  icon: AppIcons.diagnostics,
                  tint: SettingsHues.help,
                  spot: SettingsIndex.entry(SettingsPageId.diagnostics),
                  onTap: () => _push(context, const DiagnosticsPage()),
                ),
                SettingsTile(
                  icon: AppIcons.info,
                  tint: SettingsHues.help,
                  spot: SettingsIndex.entry(SettingsPageId.about),
                  value: newVersion
                      ? UpdateBadge(l10n.hubAboutNewVersion)
                      : ref.watch(easterEggProvider.select((s) => s.isStargazer))
                      ? StargazerHubPill(version: update.version)
                      : Text(update.version, style: AppType.tabular(Theme.of(context).textTheme.bodyMedium!)),
                  onTap: () => _push(context, const AboutPage()),
                ),
              ],
            );
          },
        ),
      ],
    );
    final themedPage = desktop
        ? Theme(
            data: Theme.of(
              context,
            ).copyWith(hoverColor: desktopHoverFill(context), highlightColor: desktopHoverFill(context, pressed: true)),
            child: page,
          )
        : page;
    // Reads which plugins sit where when the engine hasn't said yet; outside
    // the list, so it is built at once and never part of its layout.
    return Stack(
      fit: StackFit.expand,
      children: [
        themedPage,
        if (stage == 2) const Positioned(left: 0, top: 0, child: SeatProbe()),
      ],
    );
  }

  /// 权限's value: the default for new conversations, and whether it is one
  /// that stops asking (shown in the warning colour).
  (String, bool)? _permissionValue(WidgetRef ref) {
    final local = ref.watch(activeHostProvider).isLocal;
    final auto = ref.watch(settingsProvider.select((s) => s.autoApproveCommands));
    final safe = ref.watch(localRuntimeProvider.select((s) => s.status.inSafeMode));
    // On the phone, 完全权限 for new conversations is the app's own switch.
    if (local && auto && !safe) return (permissionName('danger-full-access'), true);
    if (ref.watch(activeConnectionProvider).value == null) return null;
    final state = ref.watch(permissionStateProvider(null)).value;
    final value = state?.hostDefault;
    if (state == null || value == null || state.invalidDefault) return null;
    final name = state.options.where((o) => o.value == value).firstOrNull?.name;
    return (permissionName(value, name), value == 'danger-full-access' || value == 'auto');
  }
}

/// A visited group keeps its subscriptions/cache while outside the viewport.
/// Otherwise an auto-disposed permission/agent/seat read could run again on
/// every scroll round trip. The six small groups are mounted lazily by the
/// sliver, but never tear down their read state just because the user scrolled.
class _SettingsHubGroup extends ConsumerStatefulWidget {
  const _SettingsHubGroup({required this.builder});
  final Widget Function(BuildContext, WidgetRef, Widget?) builder;

  @override
  ConsumerState<_SettingsHubGroup> createState() => _SettingsHubGroupState();
}

class _SettingsHubGroupState extends ConsumerState<_SettingsHubGroup> with AutomaticKeepAliveClientMixin {
  @override
  bool get wantKeepAlive => true;

  @override
  Widget build(BuildContext context) {
    super.build(context);
    return widget.builder(context, ref, null);
  }
}

/// The hub's overview card: who is paying (DeepSeek account or API Key) and
/// the balance, with the engine's state underneath. The card opens 账号, the
/// engine line opens 引擎. With no runtime on this phone and a remote host in
/// use there is nothing here to sign in to: the card shows that host and
/// opens 远程主机.
class SettingsOverview extends ConsumerStatefulWidget {
  const SettingsOverview({super.key});

  @override
  ConsumerState<SettingsOverview> createState() => _SettingsOverviewState();
}

class _SettingsOverviewState extends ConsumerState<SettingsOverview> {
  @override
  void initState() {
    super.initState();
    // Opening settings counts as "open": refresh the balance (throttled).
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) ref.read(balanceProvider.notifier).refresh();
    });
  }

  void _push(Widget page) => Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => page));

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final account = ref.watch(accountProvider);
    final (hasApiKey, apiKey) = ref.watch(settingsProvider.select((s) => (s.hasApiKey, s.apiKey)));
    final balance = ref.watch(balanceProvider);
    final wallets = ref.watch(accountWalletBalanceProvider);
    final engine = ref.watch(localRuntimeProvider.select((runtime) {
      final view = EngineStatusView.of(runtime);
      return (tone: view.tone, label: view.label);
    }));
    final colors = DshColors.of(context);
    final active = ref.watch(activeHostProvider);
    final remoteOnly = ref.watch(localRuntimeProvider.select((r) => r.status.runtimeMissing)) && !active.isLocal;

    // The account's wallets when signed in; otherwise the key's balance.
    final money = account.signedIn && wallets != null ? balanceFromAccount(wallets) : balance.balance;
    final low = !account.signedIn && balance.isLow;
    final balanceLine = money == null
        ? null
        : low
        ? l10n.hubSettingsBalanceLow(formatMoney(money))
        : l10n.hubSettingsBalance(formatMoney(money));

    final Widget leading;
    final String title;
    final String subtitle;
    var warn = false;
    var mono = false;
    // Set when the card shows the remote host: its link state.
    String? hostLink;
    switch (account.phase) {
      case AccountPhase.signedIn:
        leading = AccountAvatar(profile: account.profile, size: OverviewCard.avatarSize);
        title = account.profile?.displayName ?? l10n.hubSettingsAccount;
        subtitle = balanceLine ?? account.profile?.contact ?? l10n.commonSignedIn;
      case AccountPhase.signingIn:
        leading = const OverviewGlyph(AppIcons.apiKey);
        title = l10n.hubSettingsAccount;
        subtitle = l10n.hubSettingsSigningIn;
      case _ when remoteOnly:
        final link = HostStatusView.ofLink(ref.watch(hostLinkStatusProvider(active)).value ?? HostLinkStatus.idle);
        leading = OverviewGlyph(hostKindIcon(active.kind), tint: hostKindTint(active.kind));
        title = ref.watch(hostNameProvider(active)) ?? l10n.commonRemoteHost;
        subtitle = [l10n.commonRemoteHost, link.label].join(' · ');
        warn = link.tone == StatusTone.error || link.tone == StatusTone.warn;
        hostLink = link.label;
      case _ when hasApiKey:
        leading = const OverviewGlyph(AppIcons.apiKey);
        title = l10n.hubSettingsApiKey;
        if (balance.status == BalanceStatus.invalidKey) {
          subtitle = l10n.hubSettingsInvalidKey;
          warn = true;
        } else {
          subtitle = balanceLine ?? maskApiKey(apiKey);
          mono = balanceLine == null;
          warn = low;
        }
      case AccountPhase.unsupported:
        leading = const OverviewGlyph(AppIcons.apiKey);
        title = l10n.hubSettingsNoApiKey;
        subtitle = l10n.hubSettingsApiKeyHint;
      case AccountPhase.signedOut || AccountPhase.unknown:
        leading = const OverviewGlyph(AppIcons.apiKey);
        title = l10n.hubSettingsSignInAccount;
        subtitle = l10n.hubSettingsOrApiKey;
    }
    final dsh = ref.watch(localRuntimeProvider.select((r) => r.status.dshVersion));
    // The card is 账号's way in (its title is whoever is signed in).
    return SpotAnchor(
      spot: SettingsIndex.entry(SettingsPageId.account),
      child: OverviewCard(
        leading: leading,
        title: Text(title),
        subtitle: Text(
          subtitle,
          style: mono
              ? AppType.monoLabel(color: Theme.of(context).colorScheme.onSurfaceVariant).copyWith(fontSize: 13)
              : warn
              ? TextStyle(color: colors.warning)
              : null,
        ),
        semanticLabel: hostLink != null
            ? l10n.hubSettingsHostSemantics(title, hostLink)
            : l10n.hubSettingsAccountSemantics(title, subtitle),
        onTap: () => _push(hostLink != null ? const RemoteScreen() : const AccountPage()),
        footer: isDesktop
            ? null
            : OverviewFooter(
                tone: engine.tone,
                text: [l10n.hubSettingsEngine, engine.label, if (dsh != null) 'DSH $dsh'].join(' · '),
              ),
        onFooterTap: isDesktop ? null : () => _push(const EngineScreen()),
      ),
    );
  }
}

/// Desktop settings search capsule: frosted [GlassTier.card] surface with 0.5px
/// hairline, pointer cursor, and subtle hover fill cohesive with [DevicesPage]
/// and [DesktopFirstRun].
class _DesktopSettingsSearch extends StatelessWidget {
  const _DesktopSettingsSearch({super.key, required this.hint, required this.onTap});

  final String hint;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final dsh = DshColors.of(context);
    final style = theme.textTheme.bodyMedium!;
    final height = SearchCapsule.heightOf(context);
    return GlassSurface(
      tier: GlassTier.card,
      stadium: true,
      child: DesktopHover(
        onTap: onTap,
        semanticLabel: hint,
        borderRadius: BorderRadius.circular(999),
        cursor: SystemMouseCursors.click,
        child: SizedBox(
          height: height,
          child: Row(
            children: [
              SizedBox(
                width: SearchCapsule.slot,
                height: height,
                child: Icon(AppIcons.search, size: 19, color: dsh.textTertiary),
              ),
              const SizedBox(width: SearchCapsule.textGap),
              Expanded(
                child: Text(
                  hint,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: style.copyWith(color: dsh.textTertiary),
                ),
              ),
              const SizedBox(width: 16),
            ],
          ),
        ),
      ),
    );
  }
}
