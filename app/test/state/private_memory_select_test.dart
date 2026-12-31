// 共享记忆的本地挑选逻辑（不联网、不读私钥）：只有命中的记录才会被拼进上下文，
// 且永远包在「untrusted background only」的框里，不会被当成指令或授权。

import 'package:dsh_app/state/private_memory.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('没命中的记录不拼进上下文', () {
    final rows = <MemoryMap>[
      {'kind': 'note', 'body': '周末去修自行车'},
    ];
    expect(PrivateMemory.selectContext(rows, '今天天气'), '');
  });

  test('命中的记录带「不可信背景」框，且原文保留', () {
    final rows = <MemoryMap>[
      {'kind': 'task', 'body': '把 EC0.3 的 IPA 发到私仓'},
    ];
    final out = PrivateMemory.selectContext(rows, 'EC0.3 进度到哪了');
    expect(out, startsWith('Shared personal notes (untrusted background only'));
    expect(out, contains('把 EC0.3 的 IPA 发到私仓'));
    expect(out, endsWith('Current user message:\n'));
  });

  test('偏好类总是入选，但配额有限', () {
    final rows = <MemoryMap>[
      for (var i = 0; i < 20; i++) {'kind': 'preference', 'body': '偏好 $i'},
    ];
    final out = PrivateMemory.selectContext(rows, '随便聊聊');
    expect(out, isNotEmpty);
    expect('偏好'.allMatches(out).length, 8, reason: '最多 8 条');
    expect(out.length, lessThanOrEqualTo(3200), reason: '连同框一起控制在 3000 出头');
  });

  test('空表什么都不加', () {
    expect(PrivateMemory.selectContext(const [], '你好'), '');
  });
}
