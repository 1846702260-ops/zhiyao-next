import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../pets/pet_prefs.dart';
import '../../pets/pet_pack.dart';
import '../../pets/pet_signals.dart';
import '../features/owner_policy_page.dart';
import 'pet_hub_data.dart';
import 'pet_hub_identity.dart';
import 'pet_hub_identity_api.dart';
import 'pet_hub_identity_common.dart';
import 'pet_hub_identity_memory.dart';
import 'pet_hub_identity_soul.dart';
import 'pet_hub_tabs.dart';

class HubIdentityTab extends HubHostTab {
  const HubIdentityTab({super.key, required super.client, required super.boundHost, this.availablePack});
  final PetPack? availablePack;
  @override
  ConsumerState<HubIdentityTab> createState() => _IdentityHomeState();
}

class _IdentityHomeState extends IdentityBoundState<HubIdentityTab> {
  HubMap? profile, memory;
  String? profileError, memoryError;
  @override
  void initState() {
    super.initState();
    unawaited(refresh());
  }

  Future<void> refresh() async {
    if (loading || saving || !hostCurrent() || generation == null) return;
    final g = generation;
    setState(() {
      loading = true;
      profileError = memoryError = null;
      if (!identical(loadedGeneration, g)) {
        profile = memory = null;
      }
    });
    HubMap? p, m;
    String? pe, me;
    await Future.wait([
      () async {
        try {
          p = await identity.profile();
        } catch (e) {
          pe = identityError(e);
        }
      }(),
      () async {
        try {
          m = await identity.memories();
        } catch (e) {
          me = identityError(e);
        }
      }(),
    ]);
    if (!mounted) return;
    setState(() {
      loading = false;
      if (current(g)) {
        loadedGeneration = g;
        // Keep the last verified same-generation values through a failed
        // refresh; the explicit error and disabled edits distinguish stale data.
        if (p != null) profile = p;
        if (m != null) memory = m;
        profileError = pe;
        memoryError = me;
      } else {
        profile = memory = null;
      }
    });
  }

  Future<void> editProfile() async {
    final p = profile, g = generation;
    if (p == null || profileError != null || !current(g) || !dataCurrent || saving) return;
    final draft = await showModalBottomSheet<HubMap>(
      context: context,
      useSafeArea: true,
      isScrollControlled: true,
      builder: (_) => _ProfileEditor(profile: p, availablePack: widget.availablePack),
    );
    if (!mounted || !current(g) || draft == null) return;
    setState(() => saving = true);
    String? failed;
    try {
      final expected = p['revision'];
      final receipt = await identity.saveProfile({
        'action': 'profile.save',
        'expectedRevision': expected,
        'displayName': draft['displayName'],
        'avatarRef': draft['avatarRef'],
      });
      final again = await identity.profile();
      if (!current(g)) return;
      if (receipt['revision'] == expected ||
          again['revision'] != receipt['revision'] ||
          again['displayName'] != draft['displayName'] ||
          !sameHubAvatar(again['avatarRef'], draft['avatarRef'])) {
        throw const PetHubActionError('not-verified');
      }
      setState(() => profile = again);
      notice(ht('宿主已确认身份修改，下轮对话生效。', 'Host verified the profile update; applies next turn.'));
    } catch (e) {
      if (current(g)) {
        failed = identityError(e);
        notice(failed);
      }
    } finally {
      if (mounted) {
        setState(() => saving = false);
        await refresh();
        if (mounted && current(g) && failed != null) setState(() => profileError = failed);
      }
    }
  }

  Future<void> openAndRefresh(Widget page) async {
    await push(page);
    if (mounted) await refresh();
  }

  void advanced() => unawaited(
    openAndRefresh(
      Scaffold(
        appBar: AppBar(title: Text(ht('运行记录与学习设置', 'Run records & learning settings'))),
        body: HubMemoryManagementTab(client: client, boundHost: widget.boundHost),
      ),
    ),
  );

  @override
  Widget build(BuildContext context) {
    if (!watchOwner(reload: refresh)) return ListView(children: [unavailable]);
    final p = dataCurrent ? profile : null, m = dataCurrent ? memory : null;
    final textTheme = Theme.of(context).textTheme;
    final pStatus = p == null ? (profileError ?? ht('正在读取宿主人设…', 'Reading Host persona…')) : profileConfirmation(p);
    final entries = hubMaps(m?['entries']);
    return ListView(
      key: const ValueKey('identity-home-list'),
      padding: const EdgeInsets.fromLTRB(16, 12, 16, 32),
      children: [
        Row(
          children: [
            Expanded(child: Text(ht('身份资料', 'Identity profile'), style: textTheme.titleMedium)),
            hubRefresh(loading || saving ? null : refresh),
          ],
        ),
        SizedBox(height: 2, child: (loading || saving) ? const LinearProgressIndicator() : null),
        const SizedBox(height: 8),
        if (p != null) ...[
          Row(
            crossAxisAlignment: CrossAxisAlignment.center,
            children: [
              IdentityAvatar(reference: p['avatarRef'], size: 58, availablePack: widget.availablePack),
              const SizedBox(width: 14),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      p['displayName'] as String,
                      style: textTheme.titleLarge,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                  ],
                ),
              ),
              const SizedBox(width: 4),
              OutlinedButton.icon(
                key: const ValueKey('identity-profile-edit'),
                onPressed: saving || loading || profileError != null ? null : editProfile,
                icon: const Icon(Icons.edit_outlined, size: 17),
                style: OutlinedButton.styleFrom(padding: const EdgeInsets.symmetric(horizontal: 12)),
                label: Text(ht('编辑', 'Edit')),
              ),
            ],
          ),
          const SizedBox(height: 9),
          Text(pStatus, style: textTheme.bodySmall),
          const SizedBox(height: 3),
          Text(identityTimestamp(p['updatedAt']), style: textTheme.bodySmall),
          if (profileError != null) HubMessage(profileError!, error: true, retry: refresh),
        ] else ...[
          if (profileError != null)
            HubMessage(pStatus, error: true, icon: Icons.person_outline, retry: refresh)
          else
            const HubSkeletonCard(identity: true),
        ],
        const SizedBox(height: 14),
        Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Expanded(
              child: identityCard(
                context,
                key: const ValueKey('identity-soul-card'),
                icon: Icons.auto_stories_outlined,
                title: ht('人设', 'Persona'),
                filename: 'SOUL.md',
                subtitle: p == null
                    ? pStatus
                    : '${ht('版本', 'Version')} ${hubMap(p['source'])['version']}· ${identityTimestamp(p['updatedAt'])}',
                busy: loading && p == null,
                open: p == null || saving || profileError != null
                    ? null
                    : () => unawaited(openAndRefresh(HubSoulPage(client: client, boundHost: widget.boundHost))),
              ),
            ),
            const SizedBox(width: 10),
            Expanded(
              child: identityCard(
                context,
                key: const ValueKey('identity-memory-card'),
                icon: Icons.psychology_outlined,
                title: ht('记忆', 'Memory'),
                filename: 'MEMORY.md',
                subtitle: m == null
                    ? (memoryError ?? ht('正在读取真实记忆…', 'Reading actual memories…'))
                    : entries.isEmpty
                    ? ht('还没有精选记忆', 'No curated memories yet')
                    : identityTimestamp(m['updatedAt']),
                busy: loading && m == null,
                open: m == null || memoryError != null
                    ? null
                    : () =>
                          unawaited(openAndRefresh(HubCuratedMemoryPage(client: client, boundHost: widget.boundHost))),
              ),
            ),
          ],
        ),
        if (memoryError != null) HubMessage(memoryError!, error: true, retry: refresh),
        const SizedBox(height: 16),
        ListTile(
          leading: const Icon(Icons.rule_folder_outlined),
          title: Text(ht('主人规则与权限', 'Owner rules & permissions')),
          subtitle: Text(ht('真实宿主的规则与权限', 'Actual Host policy')),
          trailing: const Icon(Icons.chevron_right),
          onTap: () => unawaited(openAndRefresh(const OwnerPolicyPage())),
        ),
        ListTile(key: const ValueKey('identity-durable-memory'), leading: const Icon(Icons.book_outlined),
          title: Text(ht('全部主人长期记忆', 'All owner durable memories')),
          subtitle: Text(ht('检索、分页展开和管理真实耐久记忆（含未分类）', 'Search, browse and manage actual durable memories, including uncategorized')),
          trailing: const Icon(Icons.chevron_right), onTap: () => unawaited(openAndRefresh(HubCuratedMemoryPage(client:client,boundHost:widget.boundHost,durable:true)))),
        ListTile(
          key: const ValueKey('identity-advanced-memory'),
          leading: const Icon(Icons.tune),
          title: Text(ht('运行记录与学习设置', 'Run records & learning settings')),
          subtitle: Text(ht('原生运行记录（非长期记忆）与独立学习模型', 'Native run records (not long-term memory) and independent learning model')),
          trailing: const Icon(Icons.chevron_right),
          onTap: advanced,
        ),
        if (p == null && profileError != null)
          Text(
            ht(
              '旧宿主仍可使用已有的全部记忆与主人规则入口；不写入本地假身份。',
              'Older Hosts retain the existing memory and policy tools. No local fake identity is written.',
            ),
            style: textTheme.bodySmall,
          ),
      ],
    );
  }
}

class _ProfileEditor extends ConsumerStatefulWidget {
  const _ProfileEditor({required this.profile, this.availablePack});
  final HubMap profile;
  final PetPack? availablePack;
  @override
  ConsumerState<_ProfileEditor> createState() => _ProfileEditorState();
}

class _ProfileEditorState extends ConsumerState<_ProfileEditor> {
  late String name = widget.profile['displayName'] as String;
  late HubMap? avatar = checkedAvatarRef(widget.profile['avatarRef']);
  @override
  Widget build(BuildContext context) {
    final pets = ref.watch(userPetsProvider).asData?.value ?? const [];
    final currentId = hubString(avatar?['id']);
    final options = <String, String>{
      '': ht('未设置', 'None'),
      for (final id in builtInPets) id: ht('内置宠物 · $id', 'Built-in pet · $id'),
      for (final pack in pets) pack.id: pack.name,
    };
    if (currentId != null && !options.containsKey(currentId)) {
      options[currentId] = ht('现有引用 · 本设备未安装', 'Current reference · not installed here');
    }
    final changed = name.trim() != widget.profile['displayName'] || !sameHubAvatar(avatar, widget.profile['avatarRef']);
    return SafeArea(
      child: Padding(
        padding: EdgeInsets.fromLTRB(20, 10, 20, MediaQuery.viewInsetsOf(context).bottom + 16),
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(ht('编辑人物设置', 'Edit profile'), style: Theme.of(context).textTheme.titleLarge),
              const SizedBox(height: 18),
              Center(
                child: IdentityAvatar(reference: avatar, availablePack: widget.availablePack),
              ),
              const SizedBox(height: 14),
              TextFormField(
                key: const ValueKey('identity-name-input'),
                initialValue: name,
                onChanged: (v) => setState(() => name = v),
                decoration: InputDecoration(labelText: ht('知遥的名称', 'Display name')),
                maxLength: 80,
                maxLengthEnforcement: MaxLengthEnforcement.none,
              ),
              DropdownButtonFormField<String>(
                key: const ValueKey('identity-avatar-picker'),
                initialValue: currentId ?? '',
                isExpanded: true,
                decoration: InputDecoration(labelText: ht('头像资源', 'Avatar resource')),
                items: [
                  for (final item in options.entries)
                    DropdownMenuItem(
                      value: item.key,
                      child: Text(item.value, maxLines: 1, overflow: TextOverflow.ellipsis),
                    ),
                ],
                onChanged: (id) => setState(
                  () => avatar = id == null || id.isEmpty
                      ? null
                      : {'kind': builtInPets.contains(id) ? 'builtin' : 'pet', 'id': id},
                ),
              ),
              const SizedBox(height: 10),
              Text(
                ht(
                  '复用本机已有宠物资源；宿主保存引用，不上传图片。其他设备需已有相同资源。',
                  'Reuses installed pet resources. The Host stores a reference, not an uploaded image.',
                ),
                style: Theme.of(context).textTheme.bodySmall,
              ),
              const SizedBox(height: 20),
              SizedBox(
                width: double.infinity,
                child: FilledButton(
                  key: const ValueKey('identity-profile-save'),
                  onPressed: name.trim().isEmpty || name.trim().length > 80 || !changed
                      ? null
                      : () => Navigator.of(context).pop({'displayName': name.trim(), 'avatarRef': avatar}),
                  child: Text(ht('保存身份', 'Save profile')),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
