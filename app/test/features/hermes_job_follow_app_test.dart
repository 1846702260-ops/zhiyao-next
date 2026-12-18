import 'package:dsh_app/state/connection_state.dart';
import 'package:dsh_app/state/hermes_work_event_adapter.dart';
import 'package:dsh_app/state/hermes_work_jobs_provider.dart';
import 'package:dsh_app/state/hermes_work_jobs_wire.dart';
import 'package:dsh_app/ui/features/hermes_work_receipt_tile.dart';
import 'package:dsh_app/ui/features/jobs_page.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import '../chat/support/harness.dart';
import '../plugins/support/fake_plugin_host.dart';

class _ReceiptLink extends FakeMuxLink {
  DshMuxFrameHandler? _frames;
  String? _jobStream;

  @override
  void start({required DshMuxFrameHandler onFrame, required DshMuxLossHandler onLost}) {
    _frames = onFrame;
    super.start(onFrame: onFrame, onLost: onLost);
  }

  @override
  void open(String streamId, String endpoint, Map<String, Object?> payload) {
    if (endpoint == 'job/follow') {
      _jobStream = streamId;
    } else {
      super.open(streamId, endpoint, payload);
    }
  }

  void terminal(String owner) {
    _frames!({
      'type': 'item',
      'streamId': _jobStream!,
      'value': {
        'type': 'status',
        'job': {'id': 'job-1', 'kind': 'fixture', 'label': 'Synthetic job', 'owner': owner, 'status': 'completed'},
      },
    });
  }
}

class _ReceiptCarrier extends FakePluginCarrier {
  final receiptLink = _ReceiptLink();
  @override
  Future<DshMuxLink> openLink(MuxOptions options) async => receiptLink;
}

void main() {
  testWidgets('existing authenticated follow window updates only the owned Work row', (tester) async {
    final carrier = _ReceiptCarrier();
    final client = DshClient.withCarrier(carrier);
    addTearDown(client.close);
    final host = HostConnection(client: client, isLocal: true, hostId: 'trusted-host');
    const job = JobInfo(id: 'job-1', kind: 'fixture', label: 'Synthetic job', status: 'running', owner: 'session-A');
    usePhoneView(tester);
    await tester.pumpWidget(
      testApp(
        Scaffold(
          body: Consumer(
            builder: (context, ref, _) {
              final state = ref.watch(hermesWorkJobsWireProvider);
              return Column(
                children: [
                  FilledButton(
                    onPressed: () => openJobOutput(context, 'session-A', job),
                    child: const Text('Open approved job'),
                  ),
                  JobCards(
                    sessionId: 'session-A',
                    jobs: const [job],
                    hermesReceipts: state.visibleReceipts(
                      sessionId: 'session-A',
                      jobs: const [HermesWorkJobIdentity(id: 'job-1', owner: 'session-A')],
                    ),
                  ),
                ],
              );
            },
          ),
        ),
        overrides: [activeConnectionProvider.overrideWithValue(AsyncData(host))],
      ),
    );
    final el = tester.element(find.text('Open approved job'));
    final container = ProviderScope.containerOf(el, listen: false);
    final wire = container.read(hermesWorkJobsWireProvider.notifier);
    wire.activateTrustedScope(
      connection: const HermesWorkConnection(hostId: 'trusted-host', connectionId: 'conn-1', generation: 1),
      currentSessionId: 'session-A',
    );
    expect(
      wire
          .bindAuthorizedJob(
            scope: container.read(hermesWorkJobsWireProvider).activeScope!,
            jobId: 'job-1',
            taskId: 'logical-test',
          )
          .isAccepted,
      isTrue,
    );
    await tester.tap(find.text('Open approved job'));
    await pumpFrames(tester, 6);
    carrier.receiptLink.terminal('session-B');
    await tester.pump();
    expect(container.read(hermesWorkJobsWireProvider).receipts, isEmpty);
    carrier.receiptLink.terminal('session-A');
    await tester.pump();
    expect(container.read(hermesWorkJobsWireProvider).receipts['job-1']?.isCompletedAndDelivered, isTrue);
    Navigator.of(tester.element(find.byType(JobOutputPage))).pop();
    await tester.pump(const Duration(milliseconds: 400));
    await pumpFrames(tester, 12);
    expect(find.text(HermesWorkReceiptTile.completedDeliveredLabel), findsOneWidget);
  });
}
