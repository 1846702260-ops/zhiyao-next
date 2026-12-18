import 'package:flutter_test/flutter_test.dart';
import 'package:dsh_app/state/private_memory.dart';

void main() {
  test('cross-window selection', () {
    final rows = <MemoryMap>[
      {'kind': 'task', 'body': 'Finish report'},
      {'kind': 'preference', 'body': '中文回答'},
      {'kind': 'memory', 'body': '咖啡无糖'},
    ];
    final next = PrivateMemory.selectContext(rows, '继续上次任务');
    expect(next, contains('Finish report'));
    expect(next, contains('中文回答'));
    expect(next, isNot(contains('咖啡无糖')));
    expect(PrivateMemory.selectContext(rows, '我喝什么咖啡？'), contains('咖啡无糖'));
    expect(PrivateMemory.selectContext([], '继续'), isEmpty);
  });
}
