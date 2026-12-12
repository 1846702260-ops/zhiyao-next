// 陪聊：现有伙伴与宠物的入口，以及她主动开口的地方。
//
// 这一页只是入口：不新建记忆、不新建聊天存储、不自动在线、不调模型。她要不
// 要先开口、什么时候开口，仍然只由伙伴小屋里已有的设置决定；打开这一页本身
// 不会触发消息、托管或心跳。

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../l10n/l10n.dart';
import '../companion/companion_page.dart';
import '../pets/pet_settings_page.dart';
import '../theme/app_icons.dart';
import '../theme/theme.dart';

class CompanionHomePage extends ConsumerWidget {
  const CompanionHomePage({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = context.l10n;
    final theme = Theme.of(context);
    final colors = DshColors.of(context);

    void openRoom() {
      Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => const CompanionPage(sections: true)));
    }

    return SafeArea(
      bottom: false,
      child: ListView(
        key: const ValueKey('companion-home-page'),
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 28),
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(4, 8, 4, 14),
            child: Text(l10n.navCompanion, style: theme.textTheme.headlineSmall?.copyWith(fontSize: 24)),
          ),
          _EntryCard(
            key: const ValueKey('companion-open-room'),
            icon: AppIcons.companionInvite,
            title: l10n.companionTitle,
            hint: l10n.navCompanionRoomHint,
            onTap: openRoom,
          ),
          const SizedBox(height: 10),
          _EntryCard(
            key: const ValueKey('companion-open-pet'),
            icon: AppIcons.account,
            title: l10n.botsPetSettings,
            hint: l10n.navCompanionPetHint,
            onTap: () => PetSettingsPage.open(context),
          ),
          const SizedBox(height: 10),
          _EntryCard(
            key: const ValueKey('companion-open-initiative'),
            icon: AppIcons.companionVoice,
            title: l10n.navCompanionInitiative,
            hint: l10n.navCompanionInitiativeHint,
            onTap: openRoom,
          ),
          const SizedBox(height: 18),
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 6),
            child: Text(
              l10n.navCompanionFooter,
              style: theme.textTheme.bodySmall?.copyWith(color: colors.textTertiary),
            ),
          ),
        ],
      ),
    );
  }
}

class _EntryCard extends StatelessWidget {
  const _EntryCard({super.key, required this.icon, required this.title, required this.hint, required this.onTap});

  final IconData icon;
  final String title;
  final String hint;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final colors = DshColors.of(context);
    return GlassSurface(
      tier: GlassTier.card,
      borderRadius: AppShape.radiusLg,
      onTap: onTap,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 15, 12, 15),
        child: Row(
          children: [
            Icon(icon, size: 23, color: theme.colorScheme.primary),
            const SizedBox(width: 13),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(title, style: theme.textTheme.titleMedium?.copyWith(fontSize: 16)),
                  const SizedBox(height: 3),
                  Text(hint, style: theme.textTheme.bodySmall?.copyWith(color: colors.textTertiary)),
                ],
              ),
            ),
            Icon(AppIcons.disclosure, size: 16, color: colors.textTertiary),
          ],
        ),
      ),
    );
  }
}
