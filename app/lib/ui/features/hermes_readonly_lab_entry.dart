import 'dart:convert';

import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../secrets/secure_storage.dart';
import '../../state/connection_state.dart';
import '../../state/hermes_dispatch_consent.dart';
import '../../state/hermes_lab_device_key.dart';
import '../../state/hermes_rpc_dispatch.dart';
import '../../state/hermes_work_event_adapter.dart';
import '../../state/hermes_work_jobs_provider.dart';
import '../../state/sessions_state.dart';
import 'hermes_dispatch_consent_prompt.dart';

final _labKeyStorageProvider = Provider<AppSecureStorage>((_) => const AppSecureStorage());

/// An explicit lab-only entry. Merely rendering Jobs never contacts the lab.
class HermesReadonlyLabEntry extends ConsumerWidget {
  const HermesReadonlyLabEntry({super.key, required this.sessionId});

  final String sessionId;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final host = ref.watch(activeConnectionProvider).value;
    if (!_eligible(host) || ref.watch(currentSessionProvider) != sessionId) return const SizedBox.shrink();
    return TextButton(
      key: const ValueKey('hermes-readonly-lab'),
      onPressed: () => showDialog<void>(
        context: context,
        builder: (_) => _LabDialog(host: host!, sessionId: sessionId),
      ),
      child: const Text('Hermes 固定只读测试'),
    );
  }
}

bool _eligible(HostConnection? host) {
  final client = host?.client;
  if (host?.hostId == null || client == null || client.carrier is! DshHttpCarrier) return false;
  return client.connection.baseUri.scheme == 'https' && client.carrier.tracer == null;
}

class _LabDialog extends ConsumerStatefulWidget {
  const _LabDialog({required this.host, required this.sessionId});
  final HostConnection host;
  final String sessionId;

  @override
  ConsumerState<_LabDialog> createState() => _LabDialogState();
}

class _LabDialogState extends ConsumerState<_LabDialog> {
  HermesLabDeviceKey? _key;
  HermesRpcDispatchTransport? _transport;
  HermesDispatchConsentController? _consent;
  bool _loading = false;
  String? _notice;
  bool _scopeAlive() {
    if (!mounted) return false;
    final current = ref.read(activeConnectionProvider).value;
    return _eligible(current) &&
        identical(current, widget.host) &&
        ref.read(currentSessionProvider) == widget.sessionId;
  }

  Future<void> _prepare({required bool readProposal}) async {
    if (_loading || !_scopeAlive()) return;
    _transport?.handleDisconnect();
    _consent?.updateEnabled(false);
    setState(() {
      _consent = null;
      _notice = null;
      _loading = true;
    });
    try {
      final key = _key ?? await HermesLabDeviceKey.open(ref.read(_labKeyStorageProvider));
      if (!_scopeAlive()) return;
      _key = key;
      if (!readProposal) return;
      final client = widget.host.client;
      await client.mux.ready(timeout: const Duration(seconds: 8));
      if (!_scopeAlive()) return;
      final generation = client.mux.generation;
      if (generation == null) throw StateError('No active connection');
      final connection = HermesWorkConnection(
        hostId: widget.host.hostId!,
        connectionId: generation.clientId,
        generation: generation.number,
      );
      bool alive() => _scopeAlive() && identical(client.mux.generation, generation);
      final transport = HermesRpcDispatchTransport(
        rpcCall: (endpoint, args) {
          if (!alive()) throw StateError('Scope changed');
          return client.rpc.call(endpoint, args, const Duration(seconds: 8));
        },
        isActiveScope: (candidate, session) =>
            alive() && identical(candidate, connection) && session == widget.sessionId,
        deviceSigner: key.sign,
        enabledForManualTest: true,
      );
      _transport = transport;
      final advertises = await transport.refreshCapabilities(connection: connection, sessionId: widget.sessionId);
      if (!alive()) return;
      final proposal = transport.proposal;
      if (!advertises || proposal == null) {
        setState(() => _notice = '当前测试主机没有开放此会话的只读测试。');
        return;
      }
      final wire = ref.read(hermesWorkJobsWireProvider.notifier);
      final consent = HermesDispatchConsentController(
        transport: transport,
        connection: connection,
        sessionId: widget.sessionId,
        enabled: true,
        onAuthorizedJob: ({required scope, required jobId, required taskId}) {
          if (!alive()) return false;
          if (!wire.activateTrustedScope(connection: connection, currentSessionId: widget.sessionId).isAccepted) {
            return false;
          }
          return wire
              .bindAuthorizedJob(scope: ref.read(hermesWorkJobsWireProvider).activeScope!, jobId: jobId, taskId: taskId)
              .isAccepted;
        },
      );
      if (consent.offerProposal(proposal)) setState(() => _consent = consent);
    } on Object {
      if (mounted) setState(() => _notice = '无法读取设备授权或主机测试能力。没有发单。');
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  @override
  void dispose() {
    _transport?.handleDisconnect();
    _consent?.updateEnabled(false);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final current = ref.watch(activeConnectionProvider).value;
    final session = ref.watch(currentSessionProvider);
    final matching = _eligible(current) && identical(current, widget.host) && widget.sessionId == session;
    final key = _key;
    final consent = _consent;
    return AlertDialog(
      title: const Text('Hermes 固定只读测试'),
      content: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Text('仅隔离测试主机可用。普通聊天不会发单。'),
            if (key != null)
              SelectableText(
                jsonEncode({'hostId': widget.host.hostId, 'sessionId': widget.sessionId, 'publicKey': key.publicKey}),
              ),
            if (_notice != null) Text(_notice!),
            if (!matching) const Text('已换连接或会话。请关闭后重开。'),
            if (_loading) const LinearProgressIndicator(),
            if (consent != null && matching)
              HermesDispatchConsentPrompt(
                controller: consent,
                hostLabel: widget.host.label,
                sessionLabel: widget.sessionId,
                onResult: (result) {
                  if (!mounted) return;
                  setState(() {
                    _consent = null;
                    _notice = result == HermesDispatchDecision.approved
                        ? '已登记。返回工作页查看后台任务与回执。'
                        : '未确认登记。未自动重试，请先核对后台任务。';
                  });
                },
              ),
          ],
        ),
      ),
      actions: [
        TextButton(
          onPressed: _loading || !matching || consent != null ? null : () => _prepare(readProposal: false),
          child: const Text('显示设备公钥'),
        ),
        TextButton(
          onPressed: _loading || !matching || consent != null ? null : () => _prepare(readProposal: true),
          child: const Text('读取待确认任务'),
        ),
        TextButton(onPressed: () => Navigator.of(context).pop(), child: const Text('关闭')),
      ],
    );
  }
}
