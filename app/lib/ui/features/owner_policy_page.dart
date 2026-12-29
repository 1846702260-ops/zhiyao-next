import 'dart:convert';

import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../l10n/l10n.dart';
import '../../state/connection_state.dart';
import 'owner_model_budget_page.dart';

const _path = '/dsh-go/v1/owner-policy';

class OwnerPolicyPage extends ConsumerWidget {
  const OwnerPolicyPage({super.key});
  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final client = ref.watch(activeConnectionProvider).asData?.value?.client;
    return Scaffold(
      appBar: AppBar(
        title: Text(context.l10n.featuresOwnerTitle),
        actions: [
          TextButton.icon(
            key: const ValueKey('owner-model-budget-entry'),
            onPressed: () => Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => const OwnerModelBudgetPage())),
            icon: const Icon(Icons.manage_accounts_outlined),
            label: Text(ownerModelBudgetTitle),
          ),
        ],
      ),
      body: SafeArea(
        child: client == null
            ? Center(child: Text(context.l10n.commonNotConnected))
            : _Editor(key: ObjectKey(client), client: client),
      ),
    );
  }
}

class _Editor extends StatefulWidget {
  const _Editor({super.key, required this.client});
  final DshClient client;
  @override
  State<_Editor> createState() => _EditorState();
}

class _EditorState extends State<_Editor> {
  final rules = TextEditingController();
  final sites = TextEditingController();
  var disabled = <String>{};
  String mode = 'configured';
  int? revision;
  bool busy = false, available = false, failed = false, stale = false;
  bool? chatAutoReasoning;

  @override
  void initState() {
    super.initState();
    sync();
  }

  @override
  void dispose() {
    rules.dispose();
    sites.dispose();
    super.dispose();
  }

  Future<void> sync({bool save = false}) async {
    if (busy) return;
    setState(() {
      busy = true;
      failed = false;
    });
    try {
      final c = widget.client.connection;
      if (!widget.client.canReachDshGo ||
          (!['127.0.0.1', '::1'].contains(c.baseUri.host) && (c.baseUri.scheme != 'https' || !c.hasCookie))) {
        throw StateError('scope');
      }
      final response = save
          ? await c.postJson(_path, {
              'revision': revision,
              if (chatAutoReasoning != null) 'chatAutoReasoning': chatAutoReasoning,
              'mode': mode,
              'rules': rules.text,
              'disabled': disabled.toList(),
              'sites': sites.text.split('\n').map((s) => s.trim()).where((s) => s.isNotEmpty).toList(),
            }, timeout: const Duration(seconds: 15))
          : await c.get(_path, timeout: const Duration(seconds: 15));
      if (!mounted) return;
      if (response.statusCode == 409) {
        stale = true;
        return;
      }
      if (response.statusCode != 200) throw StateError('policy');
      final data = jsonDecode(utf8.decode(response.body)) as Map<String, dynamic>;
      revision = data['revision'] as int;
      mode = data['mode'] as String;
      chatAutoReasoning = data['chatAutoReasoning'] is bool ? data['chatAutoReasoning'] as bool : null;
      disabled = (data['disabled'] as List).cast<String>().toSet();
      available = data['browserAvailable'] == true;
      sites.text = (data['sites'] as List).join('\n');
      rules.text = data['rules'] as String;
      if (save) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(context.l10n.commonSaved)));
    } on Object {
      failed = true;
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = context.l10n;
    final title = Theme.of(context).textTheme.titleMedium;
    final actions = {
      'search': l.featuresOwnerSearch,
      'read': l.featuresOwnerRead,
      'weather': l.featuresOwnerWeather,
      'env': l.featuresOwnerEnv,
      'applications': l.featuresOwnerApps,
      'memory-search': l.featuresOwnerMemory,
      'research': l.featuresOwnerResearch,
      'standard-work': l.featuresOwnerWork,
    };
    final modes = {
      'off': l.featuresOwnerOff,
      'configured': l.featuresOwnerConfigured,
      'custom': l.featuresOwnerCustom,
      'public': l.featuresOwnerPublic,
    };
    if (revision == null && busy) return const Center(child: CircularProgressIndicator());
    return Column(
      children: [
        if (revision != null)
          Expanded(
            child: AbsorbPointer(
              absorbing: busy || stale,
              child: ListView(
                padding: const EdgeInsets.fromLTRB(20, 12, 20, 24),
                children: [
                  Text(l.featuresOwnerScope),
                  const SizedBox(height: 20),
                  Text(l.featuresOwnerBrowser, style: title),
                  if (!available)
                    Text(l.featuresOwnerUnavailable)
                  else ...[
                    DropdownButton<String>(
                      isExpanded: true,
                      value: mode,
                      items: [for (final m in modes.entries) DropdownMenuItem(value: m.key, child: Text(m.value))],
                      onChanged: (v) => setState(() => mode = v!),
                    ),
                    if (mode == 'custom')
                      TextField(
                        controller: sites,
                        minLines: 2,
                        maxLines: 6,
                        autocorrect: false,
                        decoration: InputDecoration(hintText: l.featuresOwnerDomains),
                      ),
                    Text(l.featuresOwnerHint, style: Theme.of(context).textTheme.bodySmall),
                  ],
                  const SizedBox(height: 20),
                  Text(l.featuresOwnerAccess, style: title),
                  for (final a in actions.entries)
                    SwitchListTile.adaptive(
                      contentPadding: EdgeInsets.zero,
                      title: Text(a.value),
                      value: !disabled.contains(a.key),
                      onChanged: (v) => setState(() {
                        if (v) {
                          disabled.remove(a.key);
                        } else {
                          disabled.add(a.key);
                        }
                      }),
                    ),
                  if (chatAutoReasoning != null)
                    SwitchListTile(
                      contentPadding: EdgeInsets.zero,
                      title: const Text('Chat 自动思考档位'),
                      subtitle: const Text('关闭时主人手动档位优先；开启只在已选模型支持的档位内自主选择。实际档位以宿主请求为准。'),
                      value: chatAutoReasoning!,
                      onChanged: busy ? null : (v) => setState(() => chatAutoReasoning = v),
                    ),
                  Text(l.featuresOwnerRules, style: title),
                  Text(l.featuresOwnerPrivacy, style: Theme.of(context).textTheme.bodySmall),
                  TextField(
                    controller: rules,
                    minLines: 4,
                    maxLines: 10,
                    maxLength: 8000,
                    autocorrect: false,
                    enableSuggestions: false,
                  ),
                ],
              ),
            ),
          ),
        if (revision == null) const Spacer(),
        if (failed || stale)
          Padding(
            padding: const EdgeInsets.all(16),
            child: Text(stale ? l.featuresOwnerConflict : l.featuresOwnerFailure),
          ),
        if (busy) const LinearProgressIndicator(),
        Padding(
          padding: const EdgeInsets.all(12),
          child: FilledButton(
            onPressed: busy || stale ? null : () => sync(save: revision != null),
            child: Text(revision == null ? l.commonRetry : l.commonSave),
          ),
        ),
        if (revision == null) const Spacer(),
      ],
    );
  }
}
