// 「＋」里的模型入口：顶栏撤掉模型胶囊之后，模型必须仍然从这里到得了。
//
// 只验可达性：点开面板、看到「模型」、选它、拿到 ModelChoice（由 ChatScreen
// 转成同一张模型面板）。真正的换模型逻辑仍由原有的模型面板测试覆盖。

import 'package:dsh_app/ui/chat/widgets/plus_panel.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'support/harness.dart';

void main() {
  testWidgets('＋ 面板里有「模型」，点它得到 ModelChoice', (tester) async {
    usePhoneView(tester);
    PlusChoice? picked;
    await tester.pumpWidget(
      testApp(
        Builder(
          builder: (context) => Center(
            child: TextButton(
              onPressed: () async => picked = await showPlusPanel(context, model: true),
              child: const Text('open'),
            ),
          ),
        ),
      ),
    );
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();

    expect(find.byKey(const ValueKey('plus-model')), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('plus-model')));
    await tester.pumpAndSettle();
    expect(picked, isA<ModelChoice>());
  });

  testWidgets('不传 model 时没有这一项（其它调用方不受影响）', (tester) async {
    usePhoneView(tester);
    await tester.pumpWidget(
      testApp(
        Builder(
          builder: (context) => Center(
            child: TextButton(
              onPressed: () => showPlusPanel(context),
              child: const Text('open'),
            ),
          ),
        ),
      ),
    );
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('plus-model')), findsNothing);
  });
}
