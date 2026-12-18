// Headless integration entry point for the temporary DSH lab only.
import 'dart:convert';
import 'dart:io';

import 'package:cryptography/cryptography.dart';
import 'package:dsh_app/state/hermes_dispatch_consent.dart';
import 'package:dsh_app/state/hermes_rpc_dispatch.dart';
import 'package:dsh_app/state/hermes_work_event_adapter.dart';
import 'package:dsh_app/state/hermes_work_jobs_wire.dart';
import 'package:dsh_client/dsh_client.dart';

void check(bool condition, String step) {
  if (!condition) throw StateError(step);
}

Future<void> main() async {
  final grant = jsonDecode(stdin.readLineSync()!) as Map<String, dynamic>;
  final origin = DshLaunchUrl.tryParse(grant['url'] as String)!.baseUri;
  check(origin.host == '127.0.0.1' || origin.host == '::1', 'only local fixture');
  final key = await Ed25519().newKeyPairFromSeed(base64Url.decode(grant['seed'] as String));
  final client = await DshClient.connect(launchUrl: grant['url'] as String);
  try {
    final g = client.mux.generation!;
    final sessionId = grant['sessionId'] as String;
    final connection = HermesWorkConnection(
      hostId: grant['hostId'] as String,
      connectionId: g.clientId,
      generation: g.number,
    );
    final wire = HermesWorkJobsWire();
    final transport = HermesRpcDispatchTransport(
      deviceSigner: (data) async =>
          base64Url.encode((await Ed25519().sign(data, keyPair: key)).bytes).replaceAll('=', ''),
      rpcCall: (endpoint, args) => client.rpc.call(endpoint, args, const Duration(seconds: 8)),
      isActiveScope: (c, s) => identical(c, connection) && s == sessionId && identical(g, client.mux.generation),
      enabledForManualTest: true,
    );
    check(await transport.refreshCapabilities(connection: connection, sessionId: sessionId), 'capability');
    final proposal = transport.proposal!;
    String? jobId;
    final consent = HermesDispatchConsentController(
      transport: transport,
      connection: connection,
      sessionId: sessionId,
      enabled: true,
      onAuthorizedJob: ({required scope, required jobId, required taskId}) {
        check(wire.activateTrustedScope(connection: connection, currentSessionId: sessionId).isAccepted, 'scope');
        return wire.bindAuthorizedJob(scope: wire.state.activeScope!, jobId: jobId, taskId: taskId).isAccepted;
      },
    );
    check(consent.offerProposal(proposal), 'trusted proposal');
    check((await client.watchJobs(sessionId).first.timeout(const Duration(seconds: 8))).isEmpty, 'no early dispatch');
    check(await consent.approve(displayedProposal: proposal) == HermesDispatchDecision.approved, 'approval');
    final jobs = await client
        .watchJobs(sessionId)
        .firstWhere((jobs) => jobs.isNotEmpty)
        .timeout(const Duration(seconds: 8));
    check(jobs.length == 1 && jobs.single.owner == sessionId, 'owned host job');
    jobId = jobs.single.id;
    final scope = wire.state.activeScope!;
    final frames = client.followJob(sessionId, jobId).timeout(const Duration(seconds: 8));
    JobInfo? terminal;
    await for (final frame in frames) {
      if (frame case JobStatusChanged(:final job) when job.status == 'completed') {
        terminal = job;
        break;
      }
    }
    check(terminal != null && terminal.id == jobId && terminal.owner == sessionId, 'terminal host event');
    final identity = [HermesWorkJobIdentity(id: terminal!.id, owner: terminal.owner)];
    final result = wire.receiveOfficialTerminalFrame(
      scope: scope,
      frame: HermesWorkOfficialTerminalFrame(
        connection: connection,
        sessionId: sessionId,
        jobId: terminal.id,
        owner: terminal.owner,
        state: HermesHostJobState.completed,
      ),
      jobs: identity,
    );
    check(
      result.isAccepted && wire.state.visibleReceipts(sessionId: sessionId, jobs: identity).containsKey(jobId),
      'same receipt is visible to Work',
    );
    check(await consent.approve(displayedProposal: proposal) != HermesDispatchDecision.approved, 'no double approval');
    stdout.writeln(jsonEncode({'pass': true, 'jobId': jobId, 'status': terminal.status}));
  } finally {
    await client.close();
  }
}
