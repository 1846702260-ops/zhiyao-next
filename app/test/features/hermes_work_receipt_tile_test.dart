import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:dsh_app/state/hermes_work_receipt.dart';
import 'package:dsh_app/ui/features/hermes_work_receipt_tile.dart';

const String _taskId = 'task-secret-7724368202';
const String _sessionId = 'session-secret-7724368202';

Map<String, Object?> _record({
  Object? schema = hermesWorkReceiptSchema,
  Object? taskId = _taskId,
  Object? sessionId = _sessionId,
  Object? outcome = 'succeeded',
  Object? delivery = 'confirmed',
}) {
  return <String, Object?>{
    'schema': schema,
    'taskId': taskId,
    'sessionId': sessionId,
    'outcome': outcome,
    'delivery': delivery,
  };
}

HermesWorkStatusProjection _project(
  Object? record, {
  String expectedSessionId = _sessionId,
  String expectedTaskId = _taskId,
}) {
  return const HermesWorkReceiptProjector().projectRecord(
    record: record,
    expectedSessionId: expectedSessionId,
    expectedTaskId: expectedTaskId,
  );
}

Future<void> _pumpTile(
  WidgetTester tester,
  HermesWorkStatusProjection projection,
) {
  return tester.pumpWidget(
    MaterialApp(
      home: Scaffold(
        body: Center(child: HermesWorkReceiptTile(projection: projection)),
      ),
    ),
  );
}

void _expectNoInternalIds() {
  expect(find.textContaining(_taskId), findsNothing);
  expect(find.textContaining(_sessionId), findsNothing);
  expect(find.textContaining('SECRET'), findsNothing);
}

void _expectNoCompletedOrDeliveredWording() {
  expect(find.textContaining('已完成'), findsNothing);
  expect(find.textContaining('已交付'), findsNothing);
}

Future<void> _expectNothingRendered(WidgetTester tester) async {
  expect(find.byKey(HermesWorkReceiptTile.tileKey), findsNothing);
  expect(
    find.descendant(
      of: find.byType(HermesWorkReceiptTile),
      matching: find.byType(Text),
    ),
    findsNothing,
  );
  _expectNoCompletedOrDeliveredWording();
  expect(tester.takeException(), isNull);
}

void main() {
  testWidgets('screen reader gets one status label without identifiers', (
    WidgetTester tester,
  ) async {
    final semantics = tester.ensureSemantics();
    try {
      await _pumpTile(tester, _project(_record()));
      expect(
        find.bySemanticsLabel(HermesWorkReceiptTile.completedDeliveredLabel),
        findsOneWidget,
      );
      expect(find.bySemanticsLabel(RegExp(_taskId)), findsNothing);
      expect(find.bySemanticsLabel(RegExp(_sessionId)), findsNothing);
    } finally {
      semantics.dispose();
    }
  });

  testWidgets('succeeded and confirmed shows completion and delivery', (
    WidgetTester tester,
  ) async {
    final HermesWorkStatusProjection projection = _project(
      _record(outcome: 'succeeded', delivery: 'confirmed'),
    );

    expect(projection.status, HermesWorkStatus.completedDelivered);
    expect(projection.isCompletedAndDelivered, isTrue);

    await _pumpTile(tester, projection);

    expect(find.byKey(HermesWorkReceiptTile.tileKey), findsOneWidget);
    expect(
      find.text(HermesWorkReceiptTile.completedDeliveredLabel),
      findsOneWidget,
    );
    expect(find.textContaining('交付未确认'), findsNothing);
    expect(find.textContaining('失败'), findsNothing);
    expect(find.textContaining('取消'), findsNothing);
    expect(find.textContaining('未知'), findsNothing);
    expect(find.textContaining('已完成'), findsNothing);
    expect(find.textContaining('已交付'), findsOneWidget);
    _expectNoInternalIds();
  });

  testWidgets('succeeded with unconfirmed delivery is not shown as delivered', (
    WidgetTester tester,
  ) async {
    final HermesWorkStatusProjection projection = _project(
      _record(outcome: 'succeeded', delivery: 'unconfirmed'),
    );

    expect(projection.status, HermesWorkStatus.completedUnconfirmed);
    expect(projection.isCompletedAndDelivered, isFalse);

    await _pumpTile(tester, projection);

    expect(find.byKey(HermesWorkReceiptTile.tileKey), findsOneWidget);
    expect(
      find.text(HermesWorkReceiptTile.completedUnconfirmedLabel),
      findsOneWidget,
    );
    expect(find.textContaining('已完成'), findsNothing);
    expect(find.textContaining('已交付'), findsNothing);
    expect(find.textContaining('交付未确认'), findsOneWidget);
    expect(find.textContaining('失败'), findsNothing);
    expect(find.textContaining('取消'), findsNothing);
    expect(find.textContaining('未知'), findsNothing);
    _expectNoInternalIds();
  });

  testWidgets('failed remains failed for both delivery values', (
    WidgetTester tester,
  ) async {
    for (final String delivery in <String>['confirmed', 'unconfirmed']) {
      final HermesWorkStatusProjection projection = _project(
        _record(outcome: 'failed', delivery: delivery),
      );

      expect(projection.status, HermesWorkStatus.failed);
      expect(projection.isCompletedAndDelivered, isFalse);

      await _pumpTile(tester, projection);

      expect(find.byKey(HermesWorkReceiptTile.tileKey), findsOneWidget);
      expect(find.text(HermesWorkReceiptTile.failedLabel), findsOneWidget);
      expect(find.textContaining('完成'), findsNothing);
      _expectNoCompletedOrDeliveredWording();
      expect(find.textContaining('取消'), findsNothing);
      expect(find.textContaining('未知'), findsNothing);
      _expectNoInternalIds();
    }
  });

  testWidgets('cancelled remains cancelled for both delivery values', (
    WidgetTester tester,
  ) async {
    for (final String delivery in <String>['confirmed', 'unconfirmed']) {
      final HermesWorkStatusProjection projection = _project(
        _record(outcome: 'cancelled', delivery: delivery),
      );

      expect(projection.status, HermesWorkStatus.cancelled);
      expect(projection.isCompletedAndDelivered, isFalse);

      await _pumpTile(tester, projection);

      expect(find.byKey(HermesWorkReceiptTile.tileKey), findsOneWidget);
      expect(find.text(HermesWorkReceiptTile.cancelledLabel), findsOneWidget);
      expect(find.textContaining('完成'), findsNothing);
      _expectNoCompletedOrDeliveredWording();
      expect(find.textContaining('失败'), findsNothing);
      expect(find.textContaining('未知'), findsNothing);
      _expectNoInternalIds();
    }
  });

  testWidgets('unknown remains unknown for both delivery values', (
    WidgetTester tester,
  ) async {
    for (final String delivery in <String>['confirmed', 'unconfirmed']) {
      final HermesWorkStatusProjection projection = _project(
        _record(outcome: 'unknown', delivery: delivery),
      );

      expect(projection.status, HermesWorkStatus.unknown);
      expect(projection.isCompletedAndDelivered, isFalse);

      await _pumpTile(tester, projection);

      expect(find.byKey(HermesWorkReceiptTile.tileKey), findsOneWidget);
      expect(find.text(HermesWorkReceiptTile.unknownLabel), findsOneWidget);
      expect(find.textContaining('完成'), findsNothing);
      _expectNoCompletedOrDeliveredWording();
      expect(find.textContaining('失败'), findsNothing);
      expect(find.textContaining('取消'), findsNothing);
      _expectNoInternalIds();
    }
  });

  testWidgets('no receipt renders nothing', (WidgetTester tester) async {
    final HermesWorkStatusProjection projection = _project(null);

    expect(projection.status, HermesWorkStatus.noReceipt);

    await _pumpTile(tester, projection);
    await _expectNothingRendered(tester);
  });

  testWidgets('wrong session renders nothing', (WidgetTester tester) async {
    final HermesWorkStatusProjection projection = _project(
      _record(sessionId: 'session-other'),
    );

    expect(projection.status, HermesWorkStatus.rejected);
    expect(projection.problem, HermesWorkReceiptProblem.sessionMismatch);

    await _pumpTile(tester, projection);
    await _expectNothingRendered(tester);
  });

  testWidgets('wrong task renders nothing', (WidgetTester tester) async {
    final HermesWorkStatusProjection projection = _project(
      _record(taskId: 'task-other'),
    );

    expect(projection.status, HermesWorkStatus.rejected);
    expect(projection.problem, HermesWorkReceiptProblem.taskMismatch);

    await _pumpTile(tester, projection);
    await _expectNothingRendered(tester);
  });

  testWidgets('unsupported schema renders nothing', (
    WidgetTester tester,
  ) async {
    final HermesWorkStatusProjection projection = _project(
      _record(schema: 'zhiyao.hermes-work-receipt/v2'),
    );

    expect(projection.status, HermesWorkStatus.rejected);
    expect(projection.problem, HermesWorkReceiptProblem.unsupportedSchema);

    await _pumpTile(tester, projection);
    await _expectNothingRendered(tester);
  });

  testWidgets('malformed record renders nothing', (WidgetTester tester) async {
    final HermesWorkStatusProjection projection = _project(<String, Object?>{});

    expect(projection.status, HermesWorkStatus.rejected);
    expect(projection.problem, HermesWorkReceiptProblem.malformedRecord);

    await _pumpTile(tester, projection);
    await _expectNothingRendered(tester);
  });

  testWidgets('raw transport fields and internal ids are never rendered', (
    WidgetTester tester,
  ) async {
    final Map<String, Object?> record = _record();
    record['modelText'] = 'SECRET_MODEL_TEXT';
    record['command'] = 'SECRET_COMMAND';
    record['rawLog'] = 'SECRET_RAW_LOG';
    record['credential'] = 'SECRET_CREDENTIAL';

    final HermesWorkStatusProjection projection = _project(record);

    expect(projection.status, HermesWorkStatus.completedDelivered);
    expect(projection.isCompletedAndDelivered, isTrue);

    await _pumpTile(tester, projection);

    expect(
      find.text(HermesWorkReceiptTile.completedDeliveredLabel),
      findsOneWidget,
    );
    _expectNoInternalIds();
    expect(find.textContaining('SECRET'), findsNothing);
    expect(find.textContaining('modelText'), findsNothing);
    expect(find.textContaining('rawLog'), findsNothing);
    expect(find.textContaining('command'), findsNothing);
  });

  testWidgets('rendering is stateless across successive projections', (
    WidgetTester tester,
  ) async {
    final HermesWorkStatusProjection delivered = _project(
      _record(outcome: 'succeeded', delivery: 'confirmed'),
    );
    final HermesWorkStatusProjection failed = _project(
      _record(outcome: 'failed', delivery: 'unconfirmed'),
    );
    final HermesWorkStatusProjection deliveredAgain = _project(
      _record(outcome: 'succeeded', delivery: 'confirmed'),
    );

    await _pumpTile(tester, delivered);
    expect(
      find.text(HermesWorkReceiptTile.completedDeliveredLabel),
      findsOneWidget,
    );

    await _pumpTile(tester, failed);
    expect(find.text(HermesWorkReceiptTile.failedLabel), findsOneWidget);
    expect(
      find.text(HermesWorkReceiptTile.completedDeliveredLabel),
      findsNothing,
    );

    await _pumpTile(tester, deliveredAgain);
    expect(
      find.text(HermesWorkReceiptTile.completedDeliveredLabel),
      findsOneWidget,
    );
  });
}
