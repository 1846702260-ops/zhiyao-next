import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../feel/feel.dart';
import '../../l10n/l10n.dart';
import '../../remote/cloud/cloud_host_link.dart';
import '../../state/hosts_state.dart';
import '../common/app_dialog.dart';
import '../common/discard_guard.dart';
import '../common/smooth_size.dart';
import '../providers/provider_widgets.dart' show FormFieldBlock, FormFieldGroup;
import '../settings/settings_widgets.dart';
import '../shell/page_frame.dart';
import '../theme/app_icons.dart';
import '../theme/theme.dart';
import 'link_progress.dart';

/// Add or edit a self-hosted cloud host reached through Cloudflare Tunnel
/// (HTTPS/WSS to the tunnel domain). The launch token lives in [SecretStore]
/// only; every other field is a plain [CloudHostConfig] in preferences.
class CloudHostFormPage extends ConsumerStatefulWidget {
  const CloudHostFormPage({super.key, this.existing, this.initialStatus});

  /// Null to add a new cloud host.
  final CloudHostConfig? existing;

  /// Pre-filled test progress (goldens / tests).
  @visibleForTesting
  final HostLinkStatus? initialStatus;

  @override
  ConsumerState<CloudHostFormPage> createState() => _CloudHostFormPageState();
}

class _CloudHostFormPageState extends ConsumerState<CloudHostFormPage> {
  late final String _id = widget.existing?.id ?? CloudHostConfig.newId();
  late final _name = TextEditingController(text: widget.existing?.name ?? '');
  late final _domain = TextEditingController(text: widget.existing?.domain ?? '');
  late final _port = TextEditingController(text: '${widget.existing?.port ?? 443}');
  late final _path = TextEditingController(text: widget.existing?.path ?? '/');
  final _token = TextEditingController();

  bool _obscure = true;
  bool _saving = false;
  bool _secretsLoaded = false;

  /// The token last read from secure storage (kept when the field is left blank).
  String _tokenSaved = '';

  String? _formError;
  final Map<_F, String> _errors = {};
  final _fieldKeys = {for (final f in _F.values) f: GlobalKey()};

  CloudHostLink? _test;
  StreamSubscription<HostLinkStatus>? _testSub;
  late HostLinkStatus? _testStatus = widget.initialStatus;

  bool get _editing => widget.existing != null;

  late String _clean;
  late final Listenable _edits = Listenable.merge([_name, _domain, _port, _path, _token]);

  String _signature() => jsonEncode({
    'name': _name.text,
    'domain': _domain.text,
    'port': _port.text,
    'path': _path.text,
    'token': _token.text,
  });

  @override
  void initState() {
    super.initState();
    _clean = _signature();
    if (_editing) unawaited(_loadToken());
  }

  Future<void> _loadToken() async {
    final clean = jsonDecode(_clean) as Map<String, dynamic>;
    final initial = _token.text;
    var edited = false;
    void track() {
      if (_token.text != initial) edited = true;
    }

    _token.addListener(track);
    String? saved;
    try {
      saved = await ref.read(hostsProvider.notifier).loadCloudToken(_id);
    } catch (_) {
      saved = null;
    } finally {
      _token.removeListener(track);
    }
    if (!mounted) return;
    setState(() {
      _secretsLoaded = true;
      _tokenSaved = saved ?? '';
      if (!edited) _token.text = saved ?? '';
      _clean = jsonEncode({...clean, 'token': saved ?? ''});
    });
  }

  @override
  void dispose() {
    unawaited(_testSub?.cancel());
    unawaited(_test?.close());
    for (final c in [_name, _domain, _port, _path, _token]) {
      c.dispose();
    }
    super.dispose();
  }

  /// Parsed, validated config; null (with [_errors] set) when incomplete.
  CloudHostConfig? _draft() {
    final l10n = context.l10n;
    final domain = _domain.text.trim().toLowerCase();
    final port = int.tryParse(_port.text.trim());
    var path = _path.text.trim();
    if (path.isEmpty) path = '/';
    final domainOk = domain.isNotEmpty && _validDomain.hasMatch(domain) && !domain.contains('://');
    final pathOk = path.startsWith('/') && !path.contains(RegExp(r'[\s?#]'));
    final token = _token.text.trim();
    final tokenOk = token.isNotEmpty || (_editing && _tokenSaved.isNotEmpty);
    final errors = <_F, String>{
      if (domain.isEmpty) _F.domain: l10n.remoteCloudDomainRequired,
      if (domain.isNotEmpty && !domainOk) _F.domain: l10n.remoteCloudDomainInvalid,
      if (port == null || port <= 0 || port > 65535) _F.port: '1–65535',
      if (!pathOk) _F.path: l10n.remoteCloudPathInvalid,
      if (!tokenOk) _F.token: l10n.remoteCloudTokenRequired,
    };
    setState(() {
      _errors
        ..clear()
        ..addAll(errors);
      if (!_editing || _secretsLoaded) _formError = null;
    });
    if (errors.isNotEmpty) {
      final first = _F.values.firstWhere(errors.containsKey);
      WidgetsBinding.instance.addPostFrameCallback((_) {
        final target = _fieldKeys[first]!.currentContext;
        if (target == null || !target.mounted) return;
        unawaited(
          Scrollable.ensureVisible(
            target,
            alignment: 0.3,
            duration: AppMotion.of(context, AppMotion.emphasized),
            curve: AppMotion.glide,
          ),
        );
      });
      return null;
    }
    return CloudHostConfig(
      id: _id,
      name: _name.text.trim().isEmpty ? domain : _name.text.trim(),
      domain: domain,
      port: port!,
      path: path,
    );
  }

  static final _validDomain = RegExp(r'^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$');

  void _edited(_F field) {
    if (_errors.containsKey(field)) setState(() => _errors.remove(field));
  }

  Future<void> _runTest() async {
    FocusManager.instance.primaryFocus?.unfocus();
    final config = _draft();
    if (config == null) return;
    final typed = _token.text.trim();
    if (typed.isEmpty && _tokenSaved.isEmpty) return;
    await _testSub?.cancel();
    await _test?.close();
    final link = CloudHostLink(
      config: config,
      loadToken: () async => typed.isNotEmpty ? typed : _tokenSaved,
      retryFirstOpen: false,
    );
    _test = link;
    setState(() => _testStatus = const HostLinkStatus(HostLinkPhase.connecting, step: HostLinkStep.connect));
    _testSub = link.statuses.listen((s) {
      if (mounted && s.phase != HostLinkPhase.idle) setState(() => _testStatus = s);
    });
    try {
      await link.open();
    } catch (_) {
      // Shown in the progress card.
    } finally {
      await _testSub?.cancel();
      _testSub = null;
      if (identical(_test, link)) {
        _test = null;
        if (mounted) setState(() {});
      }
      await link.close();
    }
  }

  Future<void> _save() async {
    if (_editing && !_secretsLoaded) return;
    FocusManager.instance.primaryFocus?.unfocus();
    final config = _draft();
    if (config == null) return;
    setState(() => _saving = true);
    try {
      final typed = _token.text.trim();
      final saved = await ref.read(hostsProvider.notifier).saveCloud(config, token: typed.isEmpty ? null : typed);
      if (!mounted) return;
      if (!saved) {
        setState(() => _formError = context.l10n.commonSaveFailed);
        return;
      }
      Navigator.of(context).pop(config);
    } catch (_) {
      if (mounted) setState(() => _formError = context.l10n.commonSaveFailed);
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  Future<void> _delete() async {
    final name = widget.existing!.name;
    final l10n = context.l10n;
    final ok = await showAppDialog<bool>(
      context: context,
      builder: (dialog) => AlertDialog(
        title: Text(l10n.remoteDeleteHostTitle(name)),
        content: Text(l10n.remoteCloudDeleteBody),
        actions: [
          TextButton(onPressed: () => Navigator.pop(dialog, false), child: Text(l10n.commonCancel)),
          FilledButton(
            style: FilledButton.styleFrom(
              backgroundColor: DshColors.of(dialog).danger,
              foregroundColor: DshColors.of(dialog).onDanger,
            ),
            onPressed: () => Navigator.pop(dialog, true),
            child: Text(l10n.commonDelete),
          ),
        ],
      ),
    );
    if (ok != true || !mounted) return;
    Feel.thud();
    final removed = await ref.read(hostsProvider.notifier).removeCloud(_id);
    if (!mounted) return;
    if (!removed) {
      setState(() => _formError = l10n.featuresDeleteFailed);
      return;
    }
    Navigator.of(context).pop();
  }

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    final colors = DshColors.of(context);
    final testing = _test != null;
    final mono = AppType.mono(size: 15, color: scheme.onSurface, height: 1.4);

    final page = AppPage.list(
      title: _editing ? l10n.remoteEditCloudHost : l10n.remoteAddCloudHost,
      subtitle: _editing ? null : Text(l10n.remoteCloudHostIntro),
      children: [
        Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            SettingsSection(
              title: l10n.remoteHostBasicInfo,
              children: [
                FormFieldGroup(
                  children: [
                    FormFieldBlock(
                      label: l10n.commonName,
                      child: TextField(
                        controller: _name,
                        textInputAction: TextInputAction.next,
                        decoration: InputDecoration(hintText: l10n.remoteHostNameHint),
                      ),
                    ),
                    FormFieldBlock(
                      key: _fieldKeys[_F.domain],
                      error: _errors[_F.domain],
                      label: l10n.remoteCloudDomain,
                      child: TextField(
                        controller: _domain,
                        keyboardType: TextInputType.url,
                        autocorrect: false,
                        enableSuggestions: false,
                        textInputAction: TextInputAction.next,
                        style: mono,
                        onChanged: (_) => _edited(_F.domain),
                        decoration: InputDecoration(
                          hintText: l10n.remoteCloudDomainHint,
                          error: _errors[_F.domain] == null ? null : const SizedBox.shrink(),
                        ),
                      ),
                    ),
                    Row(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Expanded(
                          child: FormFieldBlock(
                            key: _fieldKeys[_F.path],
                            error: _errors[_F.path],
                            label: l10n.remoteCloudPath,
                            child: TextField(
                              controller: _path,
                              autocorrect: false,
                              enableSuggestions: false,
                              textInputAction: TextInputAction.next,
                              style: mono,
                              onChanged: (_) => _edited(_F.path),
                              decoration: InputDecoration(
                                hintText: '/',
                                error: _errors[_F.path] == null ? null : const SizedBox.shrink(),
                              ),
                            ),
                          ),
                        ),
                        const SizedBox(width: 12),
                        SizedBox(
                          width: 96,
                          child: FormFieldBlock(
                            key: _fieldKeys[_F.port],
                            error: _errors[_F.port],
                            label: l10n.remotePort,
                            child: TextField(
                              controller: _port,
                              keyboardType: TextInputType.number,
                              inputFormatters: [FilteringTextInputFormatter.digitsOnly],
                              textInputAction: TextInputAction.next,
                              style: mono,
                              onChanged: (_) => _edited(_F.port),
                              decoration: InputDecoration(
                                error: _errors[_F.port] == null ? null : const SizedBox.shrink(),
                              ),
                            ),
                          ),
                        ),
                      ],
                    ),
                  ],
                ),
              ],
            ),
            SettingsSection(
              title: 'DSH',
              footer: Text(l10n.remoteCloudRequirements),
              children: [
                FormFieldGroup(
                  children: [
                    FormFieldBlock(
                      key: _fieldKeys[_F.token],
                      error: _errors[_F.token],
                      label: l10n.remoteCloudToken,
                      helper: _editing && _tokenSaved.isNotEmpty
                          ? l10n.remoteCloudTokenKeep
                          : l10n.remoteCloudTokenHelp,
                      child: TextField(
                        controller: _token,
                        obscureText: _obscure,
                        obscuringCharacter: '•',
                        autocorrect: false,
                        enableSuggestions: false,
                        enableIMEPersonalizedLearning: false,
                        keyboardType: TextInputType.visiblePassword,
                        onChanged: (_) => _edited(_F.token),
                        decoration: InputDecoration(
                          error: _errors[_F.token] == null ? null : const SizedBox.shrink(),
                          suffixIcon: IconButton(
                            tooltip: _obscure ? l10n.remoteShow : l10n.commonHide,
                            icon: Icon(_obscure ? AppIcons.showSecret : AppIcons.hideSecret, size: 20),
                            onPressed: () => setState(() => _obscure = !_obscure),
                          ),
                        ),
                      ),
                    ),
                    Text(
                      l10n.remoteCloudPathHelp,
                      style: theme.textTheme.bodySmall?.copyWith(color: colors.textTertiary),
                    ),
                  ],
                ),
              ],
            ),
            _Reveal(
              child: _testStatus == null
                  ? const SizedBox(width: double.infinity)
                  : Padding(
                      padding: const EdgeInsets.fromLTRB(16, 0, 16, 24),
                      child: LinkProgressCard(status: _testStatus!, onRetry: testing ? null : _runTest),
                    ),
            ),
            if (_formError case final error?)
              Padding(
                padding: const EdgeInsets.fromLTRB(24, 0, 24, 16),
                child: Text(error, style: theme.textTheme.bodySmall?.copyWith(color: colors.danger)),
              ),
            if (_editing)
              Center(
                child: TextButton.icon(
                  style: TextButton.styleFrom(foregroundColor: colors.danger),
                  onPressed: _delete,
                  icon: const Icon(AppIcons.delete, size: 19),
                  label: Text(l10n.remoteDeleteHost),
                ),
              ),
            const SizedBox(height: _FormBar.height),
          ],
        ),
      ],
    );

    return DiscardGuard(
      listenable: _edits,
      isDirty: () => !_saving && _signature() != _clean,
      child: Stack(
        children: [
          page,
          Positioned(
            left: 0,
            right: 0,
            bottom: MediaQuery.viewInsetsOf(context).bottom,
            child: _FormBar(
              children: [
                Expanded(
                  child: FilledButton.tonalIcon(
                    onPressed: testing || _saving || (_editing && !_secretsLoaded) ? null : _runTest,
                    icon: testing
                        ? const SizedBox.square(dimension: 16, child: CircularProgressIndicator(strokeWidth: 2))
                        : const Icon(AppIcons.testConnection, size: 19),
                    label: Text(testing ? l10n.remoteTesting : l10n.remoteTestConnection),
                  ),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: FilledButton(onPressed: _saving ? null : _save, child: Text(l10n.commonSave)),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

enum _F { domain, port, path, token }

class _FormBar extends StatelessWidget {
  const _FormBar({required this.children});

  final List<Widget> children;
  static const height = 88.0;

  @override
  Widget build(BuildContext context) {
    final bottom = MediaQuery.viewInsetsOf(context).bottom > 0 ? 0.0 : MediaQuery.viewPaddingOf(context).bottom;
    final base = DshSurfaces.of(context).backdropBottom;
    return Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        DecoratedBox(
          decoration: BoxDecoration(
            gradient: LinearGradient(
              begin: Alignment.topCenter,
              end: Alignment.bottomCenter,
              colors: [base.withValues(alpha: 0), base],
            ),
          ),
          child: const SizedBox(height: 24),
        ),
        ColoredBox(
          color: base,
          child: Padding(
            padding: EdgeInsets.fromLTRB(16, 0, 16, 12 + bottom),
            child: Row(children: children),
          ),
        ),
      ],
    );
  }
}

class _Reveal extends StatelessWidget {
  const _Reveal({required this.child});
  final Widget child;

  @override
  Widget build(BuildContext context) {
    final duration = AppMotion.of(context, AppMotion.standard);
    if (duration == Duration.zero) return child;
    return SmoothSize(duration: duration, curve: AppMotion.std, alignment: Alignment.topCenter, child: child);
  }
}
