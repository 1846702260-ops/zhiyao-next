import 'dart:convert';

import 'package:dsh_app/ui/chat/render/interactive_deliverable.dart';
import 'package:dsh_app/ui/chat/render/surface_document.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

Map<String, dynamic> sample(bool calc) => {
  'format': 'zy/1',
  'title': '采购',
  'summary': '样例',
  'messages': [
    {
      'version': 'v0.9',
      'createSurface': {'surfaceId': 'main', 'catalogId': surfaceCatalog},
    },
    {
      'version': 'v0.9',
      'updateComponents': {
        'surfaceId': 'main',
        'components': [
          {
            'id': 'root',
            'component': calc ? 'Calculator' : 'Comparison',
            'source': {'path': '/source'},
          },
        ],
      },
    },
    {
      'version': 'v0.9',
      'updateDataModel': {
        'surfaceId': 'main',
        'path': '/',
        'value': {
          'source': '模拟报价单',
          if (!calc) 'columns': ['价格', '容量', '颜色'],
          'rows': calc
              ? [
                  {'name': '甲', 'cents': 12050, 'count': 2},
                  {'name': '乙', 'cents': 1990, 'count': 3},
                ]
              : [
                  {
                    'name': '甲',
                    'values': ['10', '5L', '红色'],
                  },
                  {
                    'name': '乙',
                    'values': ['15', '7L', '蓝色'],
                  },
                ],
        },
      },
    },
  ],
};
SurfaceDocument parse(Object input) => SurfaceDocument.parse(utf8.encode(jsonEncode(input)));
void main() {
  testWidgets('large Chinese type and accessible quantity input', (tester) async {
    SharedPreferences.setMockInitialValues({});
    final prefs = await SharedPreferences.getInstance();
    final semantics = tester.ensureSemantics();
    tester.view.physicalSize = const Size(360, 800);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: MediaQuery(
            data: const MediaQueryData(textScaler: TextScaler.linear(2)),
            child: InteractiveDeliverable(document: parse(sample(true)), revision: 'large', store: prefs),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.bySemanticsLabel(RegExp('甲数量')), findsWidgets);
    semantics.dispose();
    expect(tester.takeException(), isNull);
  });
  for (final calc in [true, false]) {
    testWidgets('local surface calc=$calc', (tester) async {
      SharedPreferences.setMockInitialValues({});
      final prefs = await SharedPreferences.getInstance();
      Future<void> open(String revision) async {
        await tester.pumpWidget(
          MaterialApp(
            home: Scaffold(
              body: InteractiveDeliverable(
                key: UniqueKey(),
                document: parse(sample(calc)),
                revision: revision,
                store: prefs,
              ),
            ),
          ),
        );
        await tester.pumpAndSettle();
        expect(find.textContaining('模拟报价单'), findsOneWidget);
      }

      await open('one');
      if (calc) {
        expect(find.textContaining('300.70'), findsOneWidget);
        await tester.enterText(find.byType(TextFormField).first, '-2');
        await tester.pump();
        expect(find.text('请检查数量'), findsOneWidget);
        await tester.enterText(find.byType(TextFormField).first, '3');
        await tester.pump();
        expect(find.textContaining('421.20'), findsOneWidget);
      } else {
        await tester.tap(find.byType(FilterChip).first);
        await tester.pumpAndSettle();
        expect(find.text('红色'), findsNothing);
        expect(find.text('蓝色'), findsOneWidget);
      }
      await open('two');
      expect(find.textContaining(calc ? '300.70' : '红色'), findsOneWidget);
      await open('one');
      expect(find.textContaining(calc ? '421.20' : '红色'), calc ? findsOneWidget : findsNothing);
      await tester.tap(find.text('重置'));
      await tester.pumpAndSettle();
      expect(find.textContaining(calc ? '300.70' : '红色'), findsOneWidget);
    });
  }
}
