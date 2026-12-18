import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../companion/hermes_endpoint.dart';
import '../../l10n/l10n.dart';
import '../../state/hermes_settings.dart';

Future<void> showHermesChatModelDialog(BuildContext context, HermesEndpoint endpoint) =>
    showDialog<void>(context: context, builder: (_) => _HermesChatModelDialog(endpoint));

class _HermesChatModelDialog extends ConsumerStatefulWidget {
  const _HermesChatModelDialog(this.endpoint);
  final HermesEndpoint endpoint;

  @override
  ConsumerState<_HermesChatModelDialog> createState() => _HermesChatModelDialogState();
}

class _HermesChatModelDialogState extends ConsumerState<_HermesChatModelDialog> {
  late final Future<List<String>> _routes;

  @override
  void initState() {
    super.initState();
    _routes = widget.endpoint.modelRoutes(ref.read(hermesClientProvider)());
  }

  void _pick(String? route) {
    ref.read(hermesChatModelProvider.notifier).select(widget.endpoint, route);
    Navigator.of(context).pop();
  }

  @override
  Widget build(BuildContext context) {
    final l = context.l10n;
    final selected = ref.watch(hermesChatModelProvider);
    return SimpleDialog(
      title: Text(l.hermesChatModel),
      children: [
        SimpleDialogOption(
          key: const ValueKey('hermes-model-default'),
          onPressed: () => _pick(null),
          child: Text(selected == null ? '✓ ${l.hermesModelDefault}' : l.hermesModelDefault),
        ),
        FutureBuilder<List<String>>(
          future: _routes,
          builder: (context, snap) {
            if (snap.connectionState != ConnectionState.done) {
              return ListTile(title: Text(l.hermesLoading), trailing: const CircularProgressIndicator());
            }
            if (snap.hasError || snap.data!.isEmpty) {
              return ListTile(title: Text(snap.hasError ? l.hermesModelListError : l.hermesModelNoRoutes));
            }
            return Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                for (final route in snap.data!)
                  SimpleDialogOption(
                    key: ValueKey('hermes-model-route-$route'),
                    onPressed: () => _pick(route),
                    child: Text(selected == route ? '✓ $route' : route),
                  ),
              ],
            );
          },
        ),
      ],
    );
  }
}
