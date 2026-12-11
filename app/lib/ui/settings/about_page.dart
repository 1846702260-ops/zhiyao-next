// About Dsh ZhiYao Go: app information, the fork notice with the two project
// links, the original author's credit, then slogan and disclaimer.
//
// No personal-profile list: the upstream author's site/Bilibili/X feeds are not
// shown (#7619866717). The upstream project and its author stay credited, and the
// author is never called "the author of 知遥".

import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../feel/feel.dart';
import '../../l10n/l10n.dart';
import '../../state/app_info.dart';
import '../../state/easter_egg_state.dart';
import '../../state/star_prompt.dart' show starLinkOpenerProvider;
import '../shell/page_frame.dart';
import '../star/star_prompt_dialog.dart' show openStarProject;
import '../theme/app_icons.dart';
import '../theme/theme.dart';
import '../update/update_tiles.dart';
import 'easter_egg_sheet.dart';
import 'settings_widgets.dart';
import 'stargazer_plaque.dart';

/// The version as this fork shows it: `1.8.1-EC0.1` with the native build in
/// parentheses, `1.8.1-EC0.1 (2)`. The native fields stay numeric (1.8.1 / 2).
String installedVersionLabel(WidgetRef ref) {
  final build = AppInfo.version.split('+');
  return build.length == 2 ? '${AppInfo.displayVersion} (${build[1]})' : AppInfo.displayVersion;
}

class AboutPage extends ConsumerWidget {
  const AboutPage({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = context.l10n;
    final theme = Theme.of(context);
    final colors = DshColors.of(context);
    final version = installedVersionLabel(ref);
    return AppPage.list(
      title: l10n.hubAbout,
      children: [
        const StargazerPlaqueCard(),
        SettingsSection(
          children: [
            SettingsTile(
              spot: Spots.version,
              value: Text(version, style: AppType.tabular(theme.textTheme.bodyMedium!)),
            ),
            const AppUpdateTiles(),
            SettingsTile(
              key: const ValueKey('settings-star'),
              spot: Spots.star,
              onTap: () => unawaited(
                openStarProject(ProviderScope.containerOf(context, listen: false), ScaffoldMessenger.maybeOf(context)),
              ),
            ),
            SettingsTile(
              spot: Spots.licenses,
              onTap: () => showLicensePage(
                context: context,
                applicationName: AppInfo.name,
                applicationVersion: version,
                applicationLegalese: AppInfo.disclaimer,
              ),
            ),
          ],
        ),
        SettingsSection(
          title: l10n.hubAboutForkTitle,
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 4, 16, 10),
              child: Text(
                l10n.hubAboutForkBody,
                style: theme.textTheme.bodySmall?.copyWith(color: colors.textTertiary, height: 1.6),
              ),
            ),
            _projectLink(
              context,
              ref,
              'about-fork-upstream',
              l10n.hubAboutForkUpstream,
              AppInfo.upstreamName,
              AppInfo.upstreamProjectUrl,
              onVisited: () => ref.read(easterEggProvider.notifier).markHorizonVisited(),
            ),
            _projectLink(
              context,
              ref,
              'about-fork-this',
              l10n.hubAboutForkThis,
              AppInfo.forkOwner,
              AppInfo.forkProjectUrl,
            ),
          ],
        ),
        SettingsSection(
          title: l10n.hubAboutAuthor,
          children: [const _AuthorKnockTile()],
        ),
        Padding(
          padding: const EdgeInsets.fromLTRB(24, 8, 24, 0),
          child: Column(
            children: [
              Text(
                AppInfo.slogan,
                textAlign: TextAlign.center,
                style: theme.textTheme.labelSmall?.copyWith(color: colors.textTertiary),
              ),
              const SizedBox(height: 8),
              Text(
                AppInfo.disclaimer,
                textAlign: TextAlign.center,
                style: theme.textTheme.labelSmall?.copyWith(color: colors.textTertiary),
              ),
            ],
          ),
        ),
      ],
    );
  }

  Widget _projectLink(
    BuildContext context,
    WidgetRef ref,
    String key,
    String title,
    String handle,
    String url, {
    VoidCallback? onVisited,
  }) => Semantics(
    link: true,
    child: SettingsTile(
      key: ValueKey(key),
      title: title,
      subtitle: handle,
      trailing: Icon(AppIcons.openExternal, size: 18, color: DshColors.of(context).textTertiary),
      onTap: () {
        onVisited?.call();
        unawaited(_openProjectLink(context, ref, Uri.parse(url)));
      },
    ),
  );

  Future<void> _openProjectLink(BuildContext context, WidgetRef ref, Uri url) async {
    final l10n = context.l10n;
    final messenger = ScaffoldMessenger.maybeOf(context);
    try {
      if (await ref.read(starLinkOpenerProvider)(url)) return;
    } catch (_) {
      // As with the project's link, fall back to copying when no browser opens.
    }
    var copied = true;
    try {
      await Clipboard.setData(ClipboardData(text: url.toString()));
    } catch (_) {
      copied = false;
    }
    if (messenger?.mounted ?? false) {
      messenger!.showSnackBar(
        SnackBar(content: Text(copied ? l10n.shellBrowserUrlCopied : l10n.stateBrowserOpenFailed)),
      );
    }
  }
}

/// The author's name row: completely quiet until tapped 4+ times in a row,
/// escalating in haptic crispness up to the 10th knock. Once unlocked, wears
/// a subtle keepsake pill that opens the Deep-Sea Keepsake Cabinet directly.
class _AuthorKnockTile extends ConsumerStatefulWidget {
  const _AuthorKnockTile();

  @override
  ConsumerState<_AuthorKnockTile> createState() => _AuthorKnockTileState();
}

class _AuthorKnockTileState extends ConsumerState<_AuthorKnockTile> {
  int _knocks = 0;
  Timer? _resetTimer;

  @override
  void dispose() {
    _resetTimer?.cancel();
    super.dispose();
  }

  Future<void> _onTap() async {
    final egg = ref.read(easterEggProvider);
    // Already unlocked: a single tap opens the keepsake cabinet right away.
    if (egg.isUnlocked && _knocks == 0) {
      Feel.tap();
      await showEasterEggCabinetSheet(context, ref);
      return;
    }

    _resetTimer?.cancel();
    final next = _knocks + 1;
    if (next >= easterEggRequiredKnocks) {
      setState(() => _knocks = 0);
      Feel.moment(Haptic.launch, Cue.done);
      final notifier = ref.read(easterEggProvider.notifier);
      await notifier.ready;
      final signals = await notifier.readAmbientSignals();
      notifier.unlockFromKnocks(
        hasCompanion: signals.hasCompanion,
        hasRemoteHost: signals.hasRemoteHost,
      );
      if (mounted) {
        await showEasterEggTicketDialog(context, ref);
      }
      return;
    }

    if (next <= 3) {
      Feel.tick();
    } else if (next <= 6) {
      Feel.tap();
    } else {
      Feel.press();
    }
    setState(() => _knocks = next);
    _resetTimer = Timer(easterEggKnockWindow, () {
      if (mounted) setState(() => _knocks = 0);
    });
  }

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final theme = Theme.of(context);
    final colors = DshColors.of(context);
    final egg = ref.watch(easterEggProvider);
    final total = EasterEggBadgeId.values.length;

    Widget? statusValue;
    if (_knocks >= 4) {
      final remaining = easterEggRequiredKnocks - _knocks;
      statusValue = Text(
        l10n.easterEggKnockHint(remaining),
        key: ValueKey('author-knock-$_knocks'),
        style: AppType.tabular(
          (theme.textTheme.labelMedium ?? const TextStyle(fontSize: 12)).copyWith(
            color: _knocks >= 7 ? theme.colorScheme.primary : colors.textTertiary,
            fontWeight: _knocks >= 7 ? FontWeight.w600 : FontWeight.w400,
          ),
        ),
      );
    } else if (egg.isUnlocked) {
      statusValue = Text(
        l10n.easterEggKeepsakePill(egg.unlockedCount, total),
        key: const ValueKey('author-keepsake-pill'),
        style: AppType.tabular(
          (theme.textTheme.bodyMedium ?? const TextStyle(fontSize: 14)).copyWith(
            color: colors.textTertiary,
          ),
        ),
      );
    }

    return SettingsTile(
      key: const ValueKey('about-author-name'),
      title: AppInfo.author,
      chevron: egg.isUnlocked && _knocks == 0,
      value: AnimatedSwitcher(
        duration: AppMotion.of(context, AppMotion.quick),
        child: statusValue ?? const SizedBox.shrink(),
      ),
      onTap: () => unawaited(_onTap()),
    );
  }
}
