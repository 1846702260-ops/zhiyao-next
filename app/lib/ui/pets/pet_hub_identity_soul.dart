import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'pet_hub_data.dart';
import 'pet_hub_identity_common.dart';
import 'pet_hub_tabs.dart';

class HubSoulPage extends HubHostTab {
  const HubSoulPage({super.key, required super.client, required super.boundHost});
  @override
  ConsumerState<HubSoulPage> createState() => _SoulState();
}

class _SoulState extends IdentityBoundState<HubSoulPage> {
  HubMap? profile;
  String? error;
  bool editing = false;
  String draft = '';
  bool versionConflict = false;
  bool get dirty => editing && draft != profile?['soulMarkdown'];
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
      error = null;
      versionConflict = false;
      if (!identical(g, loadedGeneration)) {
        profile = null;
        editing = false;
        draft = '';
      }
    });
    try {
      final p = await identity.profile();
      if (current(g)) {
        setState(() {
          profile = p;
          loadedGeneration = g;
        });
      }
    } catch (e) {
      if (current(g)) {
        setState(() {
          profile = null;
          error = identityError(e);
          loadedGeneration = g;
        });
      }
    } finally {
      if (mounted) setState(() => loading = false);
    }
  }

  Future<void> submit(HubMap fields, bool Function(HubMap) matches) async {
    final p = profile, g = generation;
    if (p == null || !current(g) || !dataCurrent || saving || versionConflict) return;
    setState(() => saving = true);
    try {
      final receipt = await identity.saveProfile({...fields, 'expectedRevision': p['revision']});
      final again = await identity.profile();
      if (!current(g)) return;
      if (receipt['revision'] == p['revision'] || again['revision'] != receipt['revision'] || !matches(again)) {
        throw const PetHubActionError('not-verified');
      }
      setState(() {
        profile = again;
        error = null;
        editing = false;
        draft = '';
      });
      notice(ht('真实宿主已回读确认，下轮对话采用新版本。', 'Host change verified; applies next turn.'));
    } catch (e) {
      if (current(g)) {
        setState(() {
          error = identityError(e);
          versionConflict =
              e is PetHubActionError &&
              (e.code.contains('stale') || e.code.contains('conflict') || e.code.endsWith('-409'));
        });
        notice(identityError(e));
      }
    } finally {
      if (mounted) setState(() => saving = false);
    }
  }

  Future<void> saveSoul() async {
    final text = draft, g = generation;
    if (text.trim().isEmpty || text.length > 24000 || !dirty || !dataCurrent) return;
    final agreed = await confirmIdentity(
      context,
      ht('确认更新知遥人设？', 'Confirm new persona?'),
      ht(
        '这是宿主真实核心人格全文。保存生成新版本，下一轮 Chat 与 Work 使用，并保留变更记录。',
        'This changes the real Host persona, creates a new version and applies on subsequent Chat and Work turns.',
      ),
      action: ht('确认并保存', 'Confirm and save'),
    );
    if (!mounted || !current(g) || !agreed) return;
    await submit({'action': 'soul.save', 'soulMarkdown': text, 'confirm': true}, (p) => p['soulMarkdown'] == text);
  }

  Future<void> growth(bool enabled) async {
    final g = generation;
    if (enabled) {
      final agreed = await confirmIdentity(
        context,
        ht('允许人格自然成长？', 'Enable persona growth?'),
        ht(
          '知遥可提出兴趣和表达建议；核心人格的重要改变必须由你确认。变更有记录，不会擅自覆盖主人规则。',
          'Allows interest and expression growth. Important core changes require your confirmation and are versioned.',
        ),
      );
      if (!mounted || !current(g) || !agreed) return;
    }
    await submit({
      'action': 'growth.configure',
      'growthEnabled': enabled,
      'confirm': true,
    }, (p) => hubMap(p['growth'])['enabled'] == enabled);
  }

  Future<void> review(HubMap proposal, bool accept) async {
    final id = hubString(proposal['id']), g = generation;
    if (id == null || !dataCurrent) return;
    final agreed = await confirmIdentity(
      context,
      accept
          ? ht('确认采用此建议？', 'Accept this proposal?')
          : proposal['status'] == 'applied'
          ? ht('撤回已自动采用的成长？', 'Withdraw applied growth?')
          : ht('拒绝此建议？', 'Reject this proposal?'),
      hubString(proposal['proposal']) ?? '',
    );
    if (!mounted || !current(g) || !agreed) return;
    final decision = accept ? 'accept' : 'reject';
    await submit(
      {'action': 'proposal.review', 'proposalId': id, 'decision': decision, 'confirm': true},
      (p) => hubMaps(hubMap(p['growth'])['proposals']).any(
        (x) =>
            x['id'] == id &&
            (accept ? const ['accepted', 'applied', 'confirmed'] : const ['rejected', 'declined']).contains(
              x['status'],
            ),
      ),
    );
  }

  Future<bool> discard() async {
    if (!dirty) return true;
    return confirmIdentity(
      context,
      ht('放弃未保存的人设编辑？', 'Discard unsaved persona?'),
      ht('宿主真实人格尚未被修改。', 'The real Host persona has not been changed.'),
      action: ht('放弃', 'Discard'),
    );
  }

  Future<void> endEditing() async {
    if (await discard() && mounted) {
      setState(() {
        editing = false;
        draft = '';
        error = null;
      });
    }
  }

  String _proposalType(Object? value) => switch (value) {
    'core' => ht('核心人格', 'Core persona'),
    'interest' => ht('兴趣', 'Interest'),
    'expression' => ht('表达方式', 'Expression'),
    _ => ht('人格建议', 'Proposal'),
  };
  String _proposalStatus(Object? value) => switch (value) {
    'applied' => ht('已自然成长', 'Applied growth'),
    'accepted' || 'confirmed' => ht('已采纳', 'Accepted'),
    'rejected' || 'declined' => ht('已拒绝', 'Rejected'),
    'pending' || 'proposed' || 'awaiting-owner' => ht('待主人确认', 'Pending owner'),
    _ => ht('状态未核实', 'Status unverified'),
  };
  String _historyAction(Object? action) => switch (action) {
    'profile.save' => ht('身份资料修改', 'Profile edited'),
    'soul.save' => ht('人设全文更新', 'Persona updated'),
    'growth.configure' => ht('成长设置', 'Growth setting'),
    'proposal.review' => ht('人格建议处理', 'Proposal reviewed'),
    _ => ht('人格版本变更', 'Persona revision'),
  };

  @override
  Widget build(BuildContext context) {
    final connected = watchOwner(reload: refresh), p = connected && dataCurrent ? profile : null;
    final theme = Theme.of(context), source = hubMap(p?['source']), growthState = hubMap(p?['growth']);
    return PopScope(
      canPop: !dirty && !saving,
      onPopInvokedWithResult: (didPop, _) async {
        if (!didPop && !saving && await discard() && mounted) {
          setState(() => editing = false);
          if (context.mounted) Navigator.of(context).pop();
        }
      },
      child: Scaffold(
        appBar: AppBar(
          title: Text(ht('人设 · SOUL.md', 'Persona · SOUL.md')),
          actions: [
            if (!editing && p != null)
              IconButton(
                key: const ValueKey('identity-soul-edit'),
                tooltip: ht('编辑人设', 'Edit persona'),
                icon: const Icon(Icons.edit_outlined),
                onPressed: loading || saving
                    ? null
                    : () => setState(() {
                        editing = true;
                        draft = p['soulMarkdown'] as String;
                      }),
              ),
            IconButton(
              tooltip: ht('刷新宿主', 'Refresh Host'),
              icon: const Icon(Icons.refresh),
              onPressed: loading || saving || editing ? null : refresh,
            ),
          ],
        ),
        bottomNavigationBar: editing && p != null
            ? SafeArea(
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(16, 8, 16, 12),
                  child: Row(
                    children: [
                      Expanded(
                        child: OutlinedButton(onPressed: saving ? null : endEditing, child: Text(ht('取消编辑', 'Cancel'))),
                      ),
                      const SizedBox(width: 10),
                      Expanded(
                        child: FilledButton(
                          key: const ValueKey('identity-soul-save'),
                          onPressed: saving || versionConflict || draft.trim().isEmpty || draft.length > 24000 || !dirty
                              ? null
                              : saveSoul,
                          child: Text(ht('保存人设', 'Save persona')),
                        ),
                      ),
                    ],
                  ),
                ),
              )
            : null,
        body: !connected
            ? ListView(children: [unavailable])
            : p == null
            ? ListView(
                children: [
                  if (loading)
                    hubLoading()
                  else
                    HubMessage(
                      error ?? ht('无法读取宿主当前人设', 'Could not read current persona'),
                      error: true,
                      retry: refresh,
                    ),
                ],
              )
            : ListView(
                padding: const EdgeInsets.fromLTRB(16, 8, 16, 32),
                children: [
                  if (saving || loading) const LinearProgressIndicator(),
                  Text(profileConfirmation(p), style: theme.textTheme.titleMedium),
                  const SizedBox(height: 4),
                  Text(
                    '${ht('版本', 'Version')} ${source['version']} · ${identityTimestamp(p['updatedAt'])}',
                    style: theme.textTheme.bodySmall,
                  ),
                  if (source['status'] == 'source-pending')
                    Padding(
                      padding: const EdgeInsets.only(top: 8),
                      child: Text(
                        ht('当前为兼容人格，不代表原始文件已获主人确认。', 'Compatibility persona; original source is not owner-confirmed.'),
                        style: theme.textTheme.bodySmall,
                      ),
                    ),
                  if (error != null) HubMessage(error!, error: true, retry: editing ? null : refresh),
                  const SizedBox(height: 18),
                  if (editing)
                    TextFormField(
                      key: const ValueKey('identity-soul-markdown-input'),
                      initialValue: draft,
                      onChanged: (v) => setState(() => draft = v),
                      maxLength: 24000,
                      maxLengthEnforcement: MaxLengthEnforcement.none,
                      minLines: 12,
                      maxLines: null,
                      keyboardType: TextInputType.multiline,
                      style: theme.textTheme.bodyMedium?.copyWith(height: 1.5),
                      decoration: InputDecoration(
                        labelText: ht('完整Markdown原文', 'Full Markdown source'),
                        alignLabelWithHint: true,
                        border: const OutlineInputBorder(),
                      ),
                    )
                  else
                    Card(
                      elevation: 0,
                      child: Padding(
                        padding: const EdgeInsets.all(16),
                        child: IdentityMarkdown(text: p['soulMarkdown'] as String),
                      ),
                    ),
                  if (!editing) ...[
                    const SizedBox(height: 24),
                    Text(ht('人格成长', 'Persona growth'), style: theme.textTheme.titleLarge),
                    SwitchListTile(
                      key: const ValueKey('identity-growth-switch'),
                      contentPadding: EdgeInsets.zero,
                      value: growthState['enabled'] == true,
                      onChanged: saving || versionConflict ? null : growth,
                      title: Text(ht('允许自然成长', 'Enable growth')),
                      subtitle: Text(
                        ht(
                          '主人确认核心变化；记录新增兴趣和表达。',
                          'Important core changes require owner confirmation; changes are recorded.',
                        ),
                      ),
                    ),
                    if (hubMaps(growthState['traits']).isNotEmpty) ...[
                      Text(ht('当前成长记录', 'Current growth'), style: theme.textTheme.titleMedium),
                      for (final trait in hubMaps(growthState['traits']))
                        ListTile(
                          dense: true,
                          contentPadding: EdgeInsets.zero,
                          leading: const Icon(Icons.eco_outlined),
                          title: Text(hubString(trait['text']) ?? ht('内容未核实', 'Content unverified')),
                          subtitle: Text(_proposalType(trait['type'])),
                        ),
                    ],
                    for (final row in hubMaps(growthState['proposals']))
                      Card(
                        child: Padding(
                          padding: const EdgeInsets.all(14),
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(
                                '${_proposalType(row['type'])} · ${_proposalStatus(row['status'])}',
                                style: theme.textTheme.titleSmall,
                              ),
                              Text(identityTimestamp(row['createdAt']), style: theme.textTheme.bodySmall),
                              const SizedBox(height: 8),
                              SelectableText(hubString(row['proposal']) ?? ht('建议内容不可读取', 'Proposal unavailable')),
                              if (row['status'] == 'applied' && row['type'] != 'core')
                                Align(
                                  alignment: Alignment.centerRight,
                                  child: TextButton(
                                    onPressed: saving || versionConflict ? null : () => unawaited(review(row, false)),
                                    child: Text(ht('撤回', 'Withdraw')),
                                  ),
                                ),
                              if (const ['pending', 'proposed', 'awaiting-owner'].contains(row['status']))
                                Row(
                                  mainAxisAlignment: MainAxisAlignment.end,
                                  children: [
                                    TextButton(
                                      onPressed: saving || versionConflict ? null : () => unawaited(review(row, false)),
                                      child: Text(ht('拒绝', 'Reject')),
                                    ),
                                    const SizedBox(width: 8),
                                    FilledButton(
                                      onPressed: saving || versionConflict ? null : () => unawaited(review(row, true)),
                                      child: Text(ht('确认采用', 'Accept')),
                                    ),
                                  ],
                                ),
                            ],
                          ),
                        ),
                      ),
                    if (hubMaps(growthState['proposals']).isEmpty)
                      Text(ht('目前没有待确认的人格建议。', 'No persona proposals right now.'), style: theme.textTheme.bodySmall),
                    const SizedBox(height: 18),
                    Text(ht('变更记录', 'Version history'), style: theme.textTheme.titleLarge),
                    for (final row in hubMaps(growthState['history']))
                      ListTile(
                        contentPadding: EdgeInsets.zero,
                        leading: const Icon(Icons.history),
                        title: Text(_historyAction(row['action'])),
                        subtitle: Text(
                          '${ht('版本', 'Revision')} ${row['revision']} · ${identityTimestamp(row['changedAt'])}',
                        ),
                      ),
                    if (hubMaps(growthState['history']).isEmpty)
                      Text(ht('尚无主人可见版本变更。', 'No owner-visible changes yet.'), style: theme.textTheme.bodySmall),
                  ],
                ],
              ),
      ),
    );
  }
}
