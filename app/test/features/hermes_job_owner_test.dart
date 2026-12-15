import 'package:dsh_client/dsh_client.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('preserves the hosted owner across job listing and terminal frames', () {
    const job = {
      'id': 'fixture-1',
      'owner': 'session-owner',
      'status': 'completed',
      'kind': 'fixture',
      'label': 'test-only',
    };
    expect(JobInfo.fromJson(job)?.owner, 'session-owner');
    final frame = JobFrame.fromJson({'type': 'status', 'job': job});
    expect(frame, isA<JobStatusChanged>());
    expect((frame as JobStatusChanged).job.owner, 'session-owner');
  });

  test('legacy and malformed owners do not acquire a session', () {
    expect(JobInfo.fromJson({'id': 'old', 'label': 'session-fake'})?.owner, isNull);
    expect(JobInfo.fromJson({'id': 'bad', 'owner': 9})?.owner, isNull);
  });
}
