import 'dart:async';

import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../pets/pet_signals.dart';
import '../../pets/pet_pack.dart';
import '../../pets/pet_state.dart';
import '../../state/connection_state.dart';
import '../../state/hosts_state.dart';
import 'pet_hub_data.dart';
import 'pet_hub_identity_api.dart';
import 'pet_hub_tabs.dart';
import 'pet_sprite.dart';

final _identityMux = StreamProvider.autoDispose.family<DshConnectionState, DshClient>((ref, client) async* {
  yield client.mux.state;
  yield* client.mux.states;
});

abstract class IdentityBoundState<T extends HubHostTab> extends HubHostState<T> {
  late final identity = HubIdentityApi(client);
  MuxGeneration? loadedGeneration;
  bool loading = false;
  bool saving = false;

  /// Retained routes must hide the previous Host's private profile immediately.
  bool watchOwner({required Future<void> Function() reload}) {
    ref.watch(activeHostProvider);
    ref.watch(activeConnectionProvider.select((value) => value.asData?.value?.client));
    final state = ref.watch(_identityMux(client)).asData?.value ?? client.mux.state;
    final available = hostCurrent() && state == DshConnectionState.connected && generation != null;
    if (available && !loading && !saving && !identical(loadedGeneration, generation)) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted && hostCurrent() && !loading && !saving && !identical(loadedGeneration, generation)) {
          unawaited(reload());
        }
      });
    }
    return available;
  }

  bool get dataCurrent => current(loadedGeneration) && client.mux.state == DshConnectionState.connected;

  @override
  void notice(String text) {
    if (!mounted) return;
    final messenger = ScaffoldMessenger.maybeOf(context);
    // A verified update followed by a verified forget must not leave the
    // old success message on screen while the new receipt is queued.
    messenger?.clearSnackBars();
    messenger?.showSnackBar(SnackBar(content: Text(text)));
  }

  Widget get unavailable => HubMessage(
    ht('当前宿主未连接或已切换。返回后重新读取，不显示旧身份或记忆。', 'Host disconnected or changed. Previous identity and memory are not shown.'),
    icon: Icons.cloud_off,
  );
}

String identityError(Object error) {
  final code = error is PetHubActionError ? error.code : '';
  if (code.contains('conflict') || code.contains('stale') || code.contains('busy') || code.endsWith('-409')) {
    return ht('宿主版本已变化，请刷新后重新编辑；未重复提交。', 'Host version changed. Refresh before editing; not retried.');
  }
  if (code.endsWith('-401') || code.endsWith('-403') || code.contains('auth') || code == 'denied') {
    return ht('当前宿主未确认主人权限。', 'The Host did not confirm owner authorization.');
  }
  if (code.endsWith('-404') || code.contains('not-found') || code.contains('not_found')) {
    return ht('此宿主尚未提供该功能或记录不存在。', 'This Host does not provide this view, or the record is missing.');
  }
  if (code.contains('confirm') || code.contains('invalid') || code.endsWith('-400')) {
    return ht('宿主未接受此修改，请核对内容和确认要求。', 'The Host did not accept this change. Check the content and confirmation.');
  }
  if (code.contains('unavailable') || code.endsWith('-503')) {
    return ht('宿主服务暂时不可用，请刷新确认。', 'Host service is unavailable. Refresh to verify.');
  }
  return ht('未核实操作完成，请刷新真实记录。', 'Completion could not be verified. Refresh actual records.');
}

String identityTimestamp(Object? value) {
  final date = hubDate(value)?.toLocal();
  if (date == null) return ht('更新时间待核实', 'Update time unverified');
  String two(int n) => n.toString().padLeft(2, '0');
  return '${date.year}-${two(date.month)}-${two(date.day)} ${two(date.hour)}:${two(date.minute)}';
}

String profileConfirmation(HubMap profile) => hubMap(profile['source'])['status'] == 'owner-confirmed'
    ? ht('主人已确认', 'Owner-confirmed')
    : ht('兼容版本 · 原始人设待主人核准', 'Compatibility · original persona pending');

String memoryCategoryLabel(String value) => switch (value) {
  'fact' => ht('事实', 'Facts'),
  'preference' => ht('偏好', 'Preferences'),
  'commitment' => ht('约定', 'Commitments'),
  'uncategorized' => ht('未分类', 'Uncategorized'),
  _ => ht('全部', 'All'),
};

Future<bool> confirmIdentity(BuildContext context, String title, String detail, {String? action}) async =>
    await showDialog<bool>(
      context: context,
      builder: (c) => AlertDialog(
        title: Text(title),
        content: SingleChildScrollView(child: Text(detail)),
        actions: [
          TextButton(onPressed: () => Navigator.of(c).pop(false), child: Text(ht('取消', 'Cancel'))),
          FilledButton(onPressed: () => Navigator.of(c).pop(true), child: Text(action ?? ht('确认', 'Confirm'))),
        ],
      ),
    ) ==
    true;

/// Avatar refs name only already installed resources. No network image fetch,
/// absolute paths or implied cross-device transfer. Missing packs are honest.
class IdentityAvatar extends ConsumerWidget {
  const IdentityAvatar({super.key, required this.reference, this.size = 72, this.availablePack});
  final Object? reference;
  final PetPack? availablePack;
  final double size;
  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final map = checkedAvatarRef(reference), id = hubString(map?['id']);
    final known = id == availablePack?.id ? availablePack : null;
    final state = id == null || known != null ? null : ref.watch(petPackProvider(id));
    final pack = known ?? state?.asData?.value;
    final c = Theme.of(context).colorScheme;
    final label = id == null
        ? ht('未设置头像', 'No avatar selected')
        : state?.isLoading == true
        ? ht('正在读取头像资源', 'Loading avatar resource')
        : pack == null
        ? ht('本设备未安装此头像资源', 'Avatar resource not installed here')
        : pack.name;
    return Tooltip(
      message: label,
      child: Semantics(
        label: label,
        image: true,
        child: ClipRRect(
          borderRadius: BorderRadius.circular(size * .29),
          child: ColoredBox(
            color: c.surfaceContainerHighest,
            child: SizedBox.square(
              dimension: size,
              child: pack == null
                  ? Icon(
                      id == null ? Icons.person_outline_rounded : Icons.image_not_supported_outlined,
                      color: c.onSurfaceVariant,
                      size: size / 2,
                    )
                  : _IdentityAvatarArt(key: ValueKey(pack.id), pack: pack, size: size),
            ),
          ),
        ),
      ),
    );
  }
}

class _IdentityAvatarArt extends StatefulWidget {
  const _IdentityAvatarArt({super.key, required this.pack, required this.size});
  final PetPack pack;
  final double size;
  @override
  State<_IdentityAvatarArt> createState() => _IdentityAvatarArtState();
}

class _IdentityAvatarArtState extends State<_IdentityAvatarArt> {
  bool shown = false;
  @override
  Widget build(BuildContext context) => Stack(
    fit: StackFit.expand,
    children: [
      if (!shown)
        Icon(
          Icons.person_outline_rounded,
          size: widget.size / 2,
          color: Theme.of(context).colorScheme.onSurfaceVariant,
        ),
      Padding(
        padding: const EdgeInsets.all(6),
        child: FittedBox(
          child: PetSprite(
            pack: widget.pack,
            anim: widget.pack.animFor(PetStateName.idle),
            scale: 1,
            still: true,
            onShown: () {
              WidgetsBinding.instance.addPostFrameCallback((_) {
                if (mounted && !shown) setState(() => shown = true);
              });
            },
          ),
        ),
      ),
    ],
  );
}

/// This is deliberately a local, selectable text document. Markdown can
/// contain external image URLs or HTML; identity and memory must never cause
/// network fetches just by opening a private document.
class IdentityMarkdown extends StatelessWidget {
  const IdentityMarkdown({super.key, required this.text});
  final String text;
  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final style = theme.textTheme.bodyMedium?.copyWith(height: 1.55);
    final spans = <TextSpan>[];
    for (final l in text.split('\n')) {
      final header = RegExp(r'^(#{1,6})\s').firstMatch(l);
      spans.add(
        TextSpan(
          text: '$l\n',
          style: header == null
              ? style
              : theme.textTheme.titleMedium?.copyWith(height: 1.65, fontWeight: FontWeight.w700),
        ),
      );
    }
    return SelectableText.rich(
      TextSpan(children: spans),
      textAlign: TextAlign.start,
      key: const ValueKey('identity-markdown'),
    );
  }
}

Widget identityCard(
  BuildContext context, {
  required IconData icon,
  required String title,
  required String filename,
  required String subtitle,
  required VoidCallback? open,
  bool busy = false,
  Key? key,
}) {
  final c = Theme.of(context).colorScheme;
  final theme = Theme.of(context);
  return SizedBox(
    key: key,
    height: 72 + MediaQuery.textScalerOf(context).scale(82),
    child: Card(
      margin: EdgeInsets.zero,
      elevation: 0,
      clipBehavior: Clip.antiAlias,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(20),
        side: BorderSide(color: c.outlineVariant.withValues(alpha: .55)),
      ),
      child: InkWell(
        onTap: open,
        child: Padding(
          padding: const EdgeInsets.all(12),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Container(
                    width: 36,
                    height: 36,
                    decoration: BoxDecoration(color: c.secondaryContainer, borderRadius: BorderRadius.circular(11)),
                    child: Icon(icon, size: 21, color: c.onSecondaryContainer),
                  ),
                  const Spacer(),
                  if (!busy) Icon(Icons.chevron_right, size: 20, color: c.onSurfaceVariant),
                ],
              ),
              const SizedBox(height: 9),
              Text(title, maxLines: 1, overflow: TextOverflow.ellipsis, style: theme.textTheme.titleMedium),
              Text(
                filename,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: theme.textTheme.labelMedium?.copyWith(color: c.onSurfaceVariant),
              ),
              const Spacer(),
              if (busy)
                Container(
                  height: 10,
                  width: 72,
                  decoration: BoxDecoration(color: c.surfaceContainerHighest, borderRadius: BorderRadius.circular(5)),
                )
              else
                Text(
                  subtitle,
                  maxLines: 3,
                  overflow: TextOverflow.ellipsis,
                  style: theme.textTheme.bodySmall?.copyWith(color: c.onSurfaceVariant),
                ),
            ],
          ),
        ),
      ),
    ),
  );
}
