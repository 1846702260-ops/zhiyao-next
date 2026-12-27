import 'package:dsh_app/zy_life/zy_life_api.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('assistant idea parses opportunity fields and stays compatible with legacy ideas', () {
    final legacy = ZyIdea.tryParse({'id': 'idea-0001', 'title': '手写点子', 'status': 'open', 'source': {'kind': 'manual'}})!;
    expect(legacy.proposalVersion, 1);
    expect(legacy.sourceKind, 'manual');
    expect(legacy.evidenceRefs, isEmpty);
    expect(legacy.feedbackDecision, isNull);
    expect(legacy.unreadUpdate, isFalse);

    final idea = ZyIdea.tryParse({
      'id': 'idea-0002',
      'title': '把宿主升级验收清单做成可复用模板',
      'description': '根据近期聊天中的重复工作和目标整理模板。',
      'status': 'open',
      'source': {'kind': 'assistant', 'feedItemId': 'feed-0001'},
      'proposalVersion': 2,
      'proposalType': 'work',
      'category': '工程',
      'topic': '宿主升级',
      'deliverable': '升级验收清单模板',
      'firstStep': '汇总每次必查项',
      'whyRelevant': '聊天中提到每次升级都重复整理',
      'whyNow': '近期重复出现同一项工作',
      'constraints': ['只读整理'],
      'requiredCapabilities': ['work'],
      'capabilityGaps': [
        {'id': 'browser', 'reason': 'requires-explicit-grant'},
      ],
      'evidenceRefs': [
        {'kind': 'chat', 'id': 'ctx-01-aaaa1111', 'version': 1, 'observedAt': '2026-12-27T16:00:00Z'},
        {'kind': 'goal', 'id': 'goal-0001', 'version': '2026-12-27T16:00:00Z'},
      ],
      'feasibility': 'needs-permission',
      'relatedGoalId': 'goal-0001',
      'generationRunId': 'run-0001',
      'feedback': {'decision': 'rejected', 'scope': 'topic', 'version': 3},
      'conversionState': 'idle',
      'unreadUpdate': true,
      'result': {'status': 'completed', 'summary': '已交付模板'},
      'chatWriteback': {'state': 'delivered'},
      'expiresAt': '2027-01-10T00:00:00Z',
      'discussed': true,
      'chatSessionId': 'session-6b7eb254-78e3-45a4-951e-e118b9807107',
    })!;
    expect(idea.sourceKind, 'assistant');
    expect(idea.proposalVersion, 2);
    expect(idea.proposalType, 'work');
    expect(idea.deliverable, '升级验收清单模板');
    expect(idea.constraints, ['只读整理']);
    expect(idea.capabilityGaps, ['browser']);
    expect(idea.evidenceRefs.length, 2);
    expect(idea.evidenceRefs.first.kind, 'chat');
    expect(idea.feasibility, 'needs-permission');
    expect(idea.relatedGoalId, 'goal-0001');
    expect(idea.generationRunId, 'run-0001');
    expect(idea.feedbackDecision, 'rejected');
    expect(idea.feedbackVersion, 3);
    expect(idea.unreadUpdate, isTrue);
    expect(idea.resultStatus, 'completed');
    expect(idea.resultSummary, '已交付模板');
    expect(idea.chatWritebackState, 'delivered');
    expect(idea.expiresAt, isNotNull);
    expect(idea.discussed, isTrue);
  });

  test('idea generation result parses run counts, skipped reason and drops malformed cards', () {
    final result = ZyIdeaGenerateResult.tryParse({
      'v': 1,
      'run': {
        'id': 'run-0001',
        'kind': 'ideas',
        'result': 'ok',
        'produced': 1,
        'updated': 0,
        'duplicates': 2,
        'suppressed': 1,
        'usage': {'calls': 1, 'totalTokens': 3323},
      },
      'ideas': [
        {'id': 'idea-0001', 'title': '有效点子', 'status': 'open', 'source': {'kind': 'assistant'}},
        {'title': '缺少 id 的坏条目'},
      ],
      'deduplicated': false,
    })!;
    expect(result.runId, 'run-0001');
    expect(result.result, 'ok');
    expect(result.ideas.length, 1);
    expect(result.duplicates, 2);
    expect(result.suppressed, 1);
    expect(result.deduplicated, isFalse);

    final skipped = ZyIdeaGenerateResult.tryParse({
      'v': 1,
      'run': {'id': 'run-0002', 'result': 'skipped', 'reason': 'no-new-signal'},
      'ideas': [],
      'skipped': 'no-new-signal',
    })!;
    expect(skipped.skipped, 'no-new-signal');
    expect(skipped.ideas, isEmpty);
  });
}
