import 'package:dsh_app/state/zy_life_state.dart';
import 'package:dsh_app/zy_life/zy_life_api.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'fake_zy_host.dart';

void main() {
  test('browser confirmation only displays explicit frozen targets',(){
    final data={'id':'test-item','title':'test','description':'https://not-approved.invalid',
      'targetUrls':['https://example.org/public'],'proposalVersion':4};
    final idea=ZyIdea.tryParse(data)!;
    final goal=ZyGoal.tryParse({...data,'proposalBinding':data})!;
    expect(idea.targetUrls,['https://example.org/public']);
    expect(goal.targetUrls,idea.targetUrls);
    expect(goal.proposalVersion,4);
    expect(ZyGoal.tryParse(data)!.targetUrls,isEmpty);
  });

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

  test('idea refusal preserves actual native preflight facts and is not an empty success', () {
    final run = ZyIdeaGenerateResult.tryParse({'v':1,'run':{
      'id':'synthetic-run','result':'rejected-budget','reason':'model-budget-exhausted',
      'usage':{'budgetPreflight':{'ok':false,'purpose':'growth','requiredCalls':1,
        'remainingCalls':0,'reservedCalls':1,'code':'daily-limit',
        'resetAt':'2027-01-01T00:00:00Z','resetTimezone':'UTC'}},
    },'ideas':[]})!;
    expect(run.result,'rejected-budget');
    expect(run.budgetPreflight?['requiredCalls'],1);
    expect(run.budgetPreflight?['remainingCalls'],0);
    expect(run.budgetPreflight?['code'],'daily-limit');
  });

  group('Ideas persistent intent / explicit approval', () {
    Future<FakeZyHost> boot() => FakeZyHost.start(ideas: [
          {
            'id': 'idea-0001', 'title': '整理升级验收清单', 'description': '整理可复用的升级验收清单', 'status': 'open',
            'source': {'kind': 'assistant'}, 'proposalVersion': 1,
          },
        ]);

    ProviderContainer connect(FakeZyHost host) =>
        ProviderContainer(overrides: [zyLifeApiProvider.overrideWithValue(ZyLifeApi(host.client))]);

    test('paid/unknown discovery requires explicit one-time approval and resends the same requestId + scope', () async {
      SharedPreferences.setMockInitialValues({});
      final host = await boot();
      addTearDown(host.close);
      host.ideaAuthRequired = true;
      final container = connect(host);
      addTearDown(container.dispose);
      Map<String, Object?>? asked;
      final result = await container.read(zyLifeActionsProvider).generateIdeas(
            confirm: (scope) async {
              asked = scope;
              return true;
            },
          );
      expect(result.ideas, hasLength(1));
      expect(asked?['provider'], 'fixture');
      expect(asked?['model'], 'demo');
      expect(asked?['costClass'], 'paid');
      expect(asked?['budgetUnits'], 1);
      final posts = host.calls.where((c) => c.method == 'POST' && c.path.endsWith('/ideas/generate')).toList();
      expect(posts, hasLength(2));
      expect(posts[0].body?.containsKey('approvalScope'), false);
      expect(posts[1].body?['requestId'], posts[0].body?['requestId']);
      expect(posts[1].body?['approvalScope'], asked);
      expect(posts[1].body?['authorizePaidModel'], true);
      expect(posts[1].body?['budgetUnits'], 1);
      expect(posts[1].body?.containsKey('approvedAdditionalUnits'), false);
    });

    test('declining approval makes no second call and keeps nothing pending', () async {
      SharedPreferences.setMockInitialValues({});
      final host = await boot();
      addTearDown(host.close);
      host.ideaAuthRequired = true;
      final container = connect(host);
      addTearDown(container.dispose);
      await expectLater(
        container.read(zyLifeActionsProvider).generateIdeas(confirm: (_) async => false),
        throwsA(isA<ZyLifeException>().having((e) => e.code, 'code', 'zy/declined')),
      );
      final posts = host.calls.where((c) => c.method == 'POST' && c.path.endsWith('/ideas/generate')).toList();
      expect(posts, hasLength(1), reason: 'declined approval must not trigger another paid call');
    });

    test('lost discovery response resumes via lookup with the same requestId and no second POST', () async {
      SharedPreferences.setMockInitialValues({});
      final host = await boot();
      addTearDown(host.close);
      host.ideaDropFirstResponse = true;
      final first = connect(host);
      await expectLater(first.read(zyLifeActionsProvider).generateIdeas(), throwsA(isA<ZyLifeException>()));
      first.dispose();
      final second = connect(host);
      addTearDown(second.dispose);
      final result = await second.read(zyLifeActionsProvider).generateIdeas();
      expect(result.ideas, hasLength(1));
      final posts = host.calls.where((c) => c.method == 'POST' && c.path.endsWith('/ideas/generate')).toList();
      final lookups = host.calls.where((c) => c.method == 'GET' && c.path.endsWith('/ideas/generate')).toList();
      expect(posts, hasLength(1), reason: 'cold restart must not start a second paid generation');
      expect(lookups, hasLength(1));
      expect(lookups.single.query['requestId'], posts.single.body?['requestId']);
    });

    test('more-like records preference once, then resumes the same seed intent without duplicate paid call', () async {
      SharedPreferences.setMockInitialValues({});
      final host = await boot();
      addTearDown(host.close);
      host.ideaDropFirstResponse = true;
      final first = connect(host);
      await expectLater(
        first.read(zyLifeActionsProvider).moreLikeIdea('idea-0001', expectedVersion: 1),
        throwsA(isA<ZyLifeException>()),
      );
      first.dispose();
      final second = connect(host);
      addTearDown(second.dispose);
      final result = await second.read(zyLifeActionsProvider).moreLikeIdea('idea-0001', expectedVersion: 1);
      expect(result.ideas, hasLength(1));
      final feedbackPosts = host.calls.where((c) => c.method == 'POST' && c.path.endsWith('/ideas/idea-0001/feedback')).toList();
      final generatePosts = host.calls.where((c) => c.method == 'POST' && c.path.endsWith('/ideas/generate')).toList();
      expect(feedbackPosts, hasLength(1), reason: 'preference is persisted and not re-posted on resume');
      expect(feedbackPosts.single.body?['action'], 'more');
      expect(generatePosts, hasLength(1), reason: 'lost response resumes via lookup instead of a second paid generation');
      expect(generatePosts.single.body?['seedIdeaId'], 'idea-0001');
    });

    test('lost to-work response retries with the same requestId/version and never creates a second task', () async {
      SharedPreferences.setMockInitialValues({});
      final host = await boot();
      addTearDown(host.close);
      host.ideaWorkDropFirstResponse = true;
      final first = connect(host);
      await expectLater(
        first.read(zyLifeActionsProvider).ideaToWork('idea-0001', chatId: 'chat-real-1', expectedVersion: 1),
        throwsA(isA<ZyLifeException>()),
      );
      first.dispose();
      final second = connect(host);
      addTearDown(second.dispose);
      final taskId = await second.read(zyLifeActionsProvider).ideaToWork('idea-0001', chatId: 'chat-real-1', expectedVersion: 1);
      expect(taskId, 'muse-task-1');
      final posts = host.calls.where((c) => c.method == 'POST' && c.path.endsWith('/ideas/idea-0001/to-work')).toList();
      expect(posts, hasLength(2));
      expect(posts[1].body?['requestId'], posts[0].body?['requestId']);
      expect(posts[1].body?['expectedVersion'], 1);
      expect(posts[1].body?['chatSessionId'], 'chat-real-1');
      expect(host.ideaWorkTasksCreated, 1, reason: 'same requestId must never create a second native task');
    });
  });
}
