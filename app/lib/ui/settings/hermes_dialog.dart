import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../companion/hermes_endpoint.dart';
import '../../l10n/l10n.dart';
import '../../state/hermes_settings.dart';

Future<void> showHermesSettings(BuildContext context) =>
    showDialog<void>(context: context, builder: (_) => const _HermesDialog(), barrierDismissible: false);

class _HermesDialog extends ConsumerStatefulWidget {
  const _HermesDialog();

  @override
  ConsumerState<_HermesDialog> createState() => _HermesDialogState();
}

class _HermesDialogState extends ConsumerState<_HermesDialog> {
  late final address = TextEditingController(text: ref.read(hermesProvider).value?.origin);
  final secret = TextEditingController();
  HermesFailure? error;
  bool busy = false;

  @override
  void dispose() {
    address.dispose();
    secret.dispose();
    super.dispose();
  }

  Future<void> save(bool enable) async {
    if (busy) return;
    setState(() => busy = true);
    try {
      final endpoint = enable ? HermesEndpoint(address.text, secret.text) : null;
      await ref.read(hermesProvider.notifier).save(endpoint);
      if (mounted) Navigator.of(context).pop();
    } on HermesFailure catch (failure) {
      if (mounted) {
        setState(() {
          busy = false;
          error = failure;
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = context.l10n;
    final config = ref.watch(hermesProvider);
    final disabled = busy || config.isLoading;
    return PopScope(
      canPop: !busy,
      child: AlertDialog(
        title: Text(l.hermesChat),
        scrollable: true,
        content: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(l.hermesHint),
            TextField(
              key: const ValueKey('hermes-address'),
              controller: address,
              enabled: !disabled,
              autocorrect: false,
              keyboardType: TextInputType.url,
              onChanged: (_) => secret.clear(),
              decoration: InputDecoration(labelText: l.hermesAddress),
            ),
            TextField(
              key: const ValueKey('hermes-secret'),
              controller: secret,
              enabled: !disabled,
              obscureText: true,
              autocorrect: false,
              enableSuggestions: false,
              enableIMEPersonalizedLearning: false,
              decoration: InputDecoration(labelText: l.hermesKey),
            ),
            if (error != null || config.hasError)
              Text(
                error == HermesFailure.config ? l.hermesInvalid : l.hermesStorage,
                style: TextStyle(color: Theme.of(context).colorScheme.error),
              ),
          ],
        ),
        actions: [
          TextButton(
            onPressed: busy ? null : () => Navigator.pop(context),
            child: Text(MaterialLocalizations.of(context).cancelButtonLabel),
          ),
          if (config.value != null || config.hasError)
            TextButton(
              key: const ValueKey('hermes-disable'),
              onPressed: disabled ? null : () => save(false),
              child: Text(l.hermesDisable),
            ),
          FilledButton(
            key: const ValueKey('hermes-enable'),
            onPressed: disabled ? null : () => save(true),
            child: Text(l.hermesEnable),
          ),
        ],
      ),
    );
  }
}
