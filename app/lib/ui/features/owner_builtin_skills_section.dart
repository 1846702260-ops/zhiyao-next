import 'package:flutter/material.dart';

import '../../l10n/l10n.dart';

String _s(String zh, String en) => AppLocale.isEnglish ? en : zh;

class _BuiltinSkill {
  const _BuiltinSkill(this.id, this.title, this.description, this.version);
  final String id, title, description, version;
  String get label => !AppLocale.isEnglish
      ? title
      : switch (id) {
          'zy-builtin-browser' => 'Controlled browser',
          'zy-builtin-public-research' => 'Public search and verification',
          'zy-builtin-file-delivery' => 'Files and delivery',
          'zy-builtin-orchestration' => 'Chat and Work coordination',
          'zy-builtin-spaces' => 'Private Spaces',
          'zy-builtin-growth-goals' => 'Feed, Ideas and Goals',
          'zy-builtin-memory' => 'Owner memory',
          _ => title,
        };
  String get hint => !AppLocale.isEnglish
      ? description
      : switch (id) {
          'zy-builtin-browser' =>
            'Real page interaction, viewport, viewing and handover.',
          'zy-builtin-public-research' =>
            'Public search, source quality, rate limits and reading.',
          'zy-builtin-file-delivery' =>
            'Owner attachments, verified files and delivery.',
          'zy-builtin-orchestration' =>
            'Complex or parallel tasks and verified reporting.',
          'zy-builtin-spaces' =>
            'Existing private Spaces and interactive applications.',
          'zy-builtin-growth-goals' =>
            'Evidence-based insights, objectives and background progress.',
          'zy-builtin-memory' =>
            'Owner-scoped memory, corrections and confirmation.',
          _ => description,
        };
}

class OwnerBuiltinSkillsDraft {
  OwnerBuiltinSkillsDraft._(this.skills, this.disabled);
  final List<_BuiltinSkill> skills;
  final Set<String> disabled;
  List<String> get selection => [
    for (final s in skills)
      if (disabled.contains(s.id)) s.id,
  ];
  int get enabledCount => skills.length - disabled.length;
  void setEnabled(String id, bool enabled) {
    if (!skills.any((skill) => skill.id == id)) return;
    if (enabled) {
      disabled.remove(id);
    } else {
      disabled.add(id);
    }
  }

  static OwnerBuiltinSkillsDraft? parse(Map<String, dynamic> snapshot) {
    final metadata = snapshot['builtinSkills'],
        rawDisabled = snapshot['disabledBuiltinSkills'];
    if (metadata is! List || rawDisabled is! List) return null;
    final skills = <_BuiltinSkill>[];
    for (final item in metadata) {
      if (item is! Map ||
          item['source'] != 'builtin' ||
          item['id'] is! String ||
          item['title'] is! String ||
          item['description'] is! String ||
          item['version'] is! String)
        return null;
      final id = item['id'] as String;
      if (!RegExp(r'^zy-builtin-[a-z0-9-]{1,40}$').hasMatch(id) ||
          skills.any((s) => s.id == id))
        return null;
      skills.add(
        _BuiltinSkill(
          id,
          item['title'] as String,
          item['description'] as String,
          item['version'] as String,
        ),
      );
    }
    final disabled = rawDisabled.whereType<String>().toSet();
    if (disabled.length != rawDisabled.length ||
        disabled.any((id) => !skills.any((s) => s.id == id)))
      return null;
    return OwnerBuiltinSkillsDraft._(skills, disabled);
  }
}

class OwnerBuiltinSkillsSection extends StatelessWidget {
  const OwnerBuiltinSkillsSection({
    super.key,
    required this.draft,
    required this.changed,
  });
  final OwnerBuiltinSkillsDraft draft;
  final VoidCallback changed;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context),
        colors = theme.colorScheme,
        text = theme.textTheme;
    return Card(
      key: const ValueKey('owner-builtin-skills'),
      elevation: 0,
      margin: const EdgeInsets.only(top: 4, bottom: 16),
      color: colors.surfaceContainerLow,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(16),
        side: BorderSide(color: colors.outlineVariant),
      ),
      child: ExpansionTile(
        key: const PageStorageKey('owner-builtin-skills-expanded'),
        shape: const Border(),
        collapsedShape: const Border(),
        leading: Icon(Icons.extension_outlined, color: colors.primary),
        title: Text(_s('内置技能', 'Built-in skills'), style: text.titleMedium),
        subtitle: Text(
          _s(
            '${draft.enabledCount}/${draft.skills.length} 已允许按需使用 · 非工具授权',
            '${draft.enabledCount}/${draft.skills.length} allowed on demand · no tool grants',
          ),
          style: text.bodySmall,
        ),
        childrenPadding: const EdgeInsets.fromLTRB(12, 0, 12, 12),
        expandedCrossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            _s(
              '知遥只在Chat需要时加载这些使用说明，不增加权限，也不计入学习成果。关闭后不再新加载；原生授权始终优先。',
              'Chat loads these guides only when needed. They neither grant tools nor count as learned experience. Turning one off prevents new loading; host authorization still applies.',
            ),
            style: text.bodySmall,
          ),
          for (final skill in draft.skills) ...[
            const Divider(height: 16),
            SwitchListTile.adaptive(
              key: ValueKey('owner-builtin-skill-${skill.id}'),
              contentPadding: EdgeInsets.zero,
              title: Text(skill.label, style: text.titleSmall),
              subtitle: Text(
                '${skill.hint}\nv${skill.version} · ${_s('内置', 'Built-in')}',
                style: text.bodySmall,
              ),
              value: !draft.disabled.contains(skill.id),
              onChanged: (value) {
                draft.setEnabled(skill.id, value);
                changed();
              },
            ),
          ],
        ],
      ),
    );
  }
}
