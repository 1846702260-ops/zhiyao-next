// A loopback zy-life/1 host for app tests: serves the same routes and shapes
// as D's bridge (`/dsh-go/v1/zy/...`) so page tests exercise the real
// ZyLifeApi + Riverpod providers + widgets over HTTP.

import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:dsh_app/state/connection_state.dart';
import 'package:dsh_client/dsh_client.dart';

import '../../../tooling/companion/offline_http.dart';

typedef ZyCall = ({String method, String path, Map<String, dynamic>? body, Map<String, String> query});

Map<String, dynamic> sampleFeedItem({
  String id = 'feed-0001',
  String title = '阳江今日天气与出行提示',
  String summary = '受冷空气影响，今日气温下降并有阵雨。',
  String whyCreated = '你关注本地天气与出行',
  String verification = 'verified',
  String freshness = 'fresh',
  String? timeNotice,
  String? linkedIdeaId,
}) => {
  'id': id,
  'title': title,
  'summary': summary,
  'whyCreated': whyCreated,
  'verification': verification,
  'freshness': freshness,
  'timeNotice': ?timeNotice,
  'source': {'url': 'https://example.com/news/$id', 'title': '示例来源'},
  'createdAt': '2026-12-26T01:00:00.000Z',
  'updatedAt': '2026-12-26T01:00:00.000Z',
  'status': <String, Object?>{'read': false, 'feedback': null, 'discussed': false},
  'linkedIdeaId': linkedIdeaId,
  'linkedGoalIds': <String>[],
  'linkedTaskIds': <String>[],
  'updates': <Object>[],
};

Map<String, dynamic> sampleIdea({
  String id = 'idea-0001',
  String title = '整理一份本地出行清单',
  String description = '结合天气与交通信息整理可执行的出行建议。',
  String status = 'open',
  String sourceKind = 'manual',
  String? convertedKind,
  String? convertedId,
}) => {
  'id': id,
  'title': title,
  'description': description,
  'source': {'kind': sourceKind},
  'status': status,
  if (convertedKind != null) 'convertedTo': {'kind': convertedKind, 'id': convertedId},
  'relatedFeedId': null,
  'createdAt': '2026-12-26T01:05:00.000Z',
  'updatedAt': '2026-12-26T01:05:00.000Z',
};

Map<String, dynamic> sampleGoal({
  String id = 'goal-0001',
  String title = '每周跑步三次',
  String description = '坚持有氧运动。',
  String category = 'health',
  String phase = 'active',
  String stage = 'in_progress',
  String nextStep = '预约周三傍晚的 5 公里',
  bool important = false,
  String sourceKind = 'manual',
  int evidenceCount = 1,
  String? latestEvidence = '已完成第一次 5 公里',
  String? workTaskId,
  Map<String, dynamic>? autonomy,
}) => {
  'id': id,
  'title': title,
  'description': description,
  'category': category,
  'phase': phase,
  'stage': stage,
  'nextStep': nextStep,
  'important': important,
  'source': {'kind': sourceKind},
  'autonomy': ?autonomy,
  'evidence': [
    if (latestEvidence != null)
      {'id': 'ev-1', 'kind': 'owner', 'text': latestEvidence, 'at': '2026-12-26T01:10:00.000Z'},
  ],
  'progress': {'evidenceCount': evidenceCount, 'lastEvidenceAt': '2026-12-26T01:10:00.000Z'},
  'works': [
    if (workTaskId != null) {'linkId': 'link-1', 'taskId': workTaskId, 'status': 'running'},
  ],
  'createdAt': '2026-12-26T01:07:00.000Z',
  'updatedAt': '2026-12-26T01:10:00.000Z',
};

class FakeZyHost {
  FakeZyHost._();

  static Future<FakeZyHost> start({
    List<Map<String, dynamic>>? feedItems,
    List<Map<String, dynamic>>? ideas,
    List<Map<String, dynamic>>? goals,
    String instructionText = '关注阳江近期新闻与本地热点',
  }) async {
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    final http = CompanionOfflineHttpOverrides().createHttpClient(null);
    final host = FakeZyHost._()
      .._server = server
      .._http = http
      .._seed(feedItems: feedItems, ideas: ideas, goals: goals, instructionText: instructionText);
    final uri = Uri.parse('http://127.0.0.1:${server.port}');
    host.connection = DshConnection(
      uri,
      httpClient: http,
      hostHeader: uri.authority,
      cookie: DshCookie(name: 'dsh-auth-test', value: 'fixture-cookie', authority: uri.authority),
    );
    host.client = DshClient(host.connection);
    server.listen(host._handle);
    return host;
  }

  /// Widget tests run under FakeAsync, where real sockets never progress;
  /// this serves the same routes through an in-memory HttpClient.
  static Future<FakeZyHost> inMemory({
    List<Map<String, dynamic>>? feedItems,
    List<Map<String, dynamic>>? ideas,
    List<Map<String, dynamic>>? goals,
    String instructionText = '关注阳江近期新闻与本地热点',
  }) async {
    final host = FakeZyHost._()
      .._memory = true
      .._seed(feedItems: feedItems, ideas: ideas, goals: goals, instructionText: instructionText);
    const base = 'http://127.0.0.1:9';
    host.connection = DshConnection(
      Uri.parse(base),
      httpClient: _ZyMemoryClient(host),
      hostHeader: '127.0.0.1:9',
      cookie: DshCookie(name: 'dsh-auth-test', value: 'fixture-cookie', authority: '127.0.0.1:9'),
    );
    host.client = DshClient(host.connection);
    return host;
  }

  void _seed({
    List<Map<String, dynamic>>? feedItems,
    List<Map<String, dynamic>>? ideas,
    List<Map<String, dynamic>>? goals,
    required String instructionText,
  }) {
    if (feedItems != null) this.feedItems.addAll(feedItems.map((e) => Map<String, dynamic>.from(e)));
    if (ideas != null) this.ideas.addAll(ideas.map((e) => Map<String, dynamic>.from(e)));
    if (goals != null) this.goals.addAll(goals.map((e) => Map<String, dynamic>.from(e)));
    instruction['text'] = instructionText;
  }

  HttpServer? _server;
  HttpClient? _http;
  bool _memory = false;
  late final DshConnection connection;
  late final DshClient client;

  HostConnection get hostConnection => HostConnection(client: client, isLocal: true);

  // Test switches (flipped between steps to model failures).
  bool catalogMissing = false;
  String catalogContract = 'zy-life/1';
  int? feedListErrorStatus;
  Uint8List? feedImage;
  int exploreUpdated = 0;
  bool exploreConflict = false;
  String? exploreBlockedCode;
  bool exploreFail = false;
  bool saveInstructionConflict = false;
  int newItemsOnExplore = 0;
  Duration? exploreDelay;
  bool ideaAuthRequired = false;
  bool ideaDropFirstResponse = false;
  bool ideaWorkDropFirstResponse = false;
  int ideaGeneratePosts = 0;
  int ideaWorkPosts = 0;
  int ideaWorkTasksCreated = 0;
  final ideaGenerations = <String, Map<String, dynamic>>{};
  final ideaWorkRequests = <String, Map<String, dynamic>>{};
  bool goalDropFirstCreateResponse = false;
  bool goalDropFirstReadResponse = false;
  int? goalCreateErrorStatus;
  int? goalsListErrorStatus;
  Duration? goalCreateDelay;
  final goalCreateRequests = <String, Map<String, dynamic>>{};

  final instruction = <String, dynamic>{'text': '关注阳江近期新闻与本地热点', 'version': 1, 'updatedAt': '2026-12-25T10:00:00.000Z'};
  final feedItems = <Map<String, dynamic>>[];
  final ideas = <Map<String, dynamic>>[];
  final goals = <Map<String, dynamic>>[];
  final calls = <ZyCall>[];
  final growthSchedule = <String,dynamic>{
    'mode':'off','emergencyStopped':false,'approvals':<String,dynamic>{},
    'timeWindow':{'startHour':8,'endHour':23},
    'budget':{'maxModelUnitsPerDay':0,'maxRunsPerDay':6,'maxItemsPerRun':5},
    'custom':{'intervalMinutes':120},'growthModelSelection':null,
    'ideas':{'enabled':false,'refreshMinutes':360},'goals':{'enabled':false},
  };
  bool growthModelAvailable = true;
  String growthCostClass = 'unknown';

  int _feedCounter = 100;
  int _ideaCounter = 100;
  int _goalCounter = 100;

  Future<void> close() async {
    await client.close();
    if (!_memory) _http?.close(force: true);
    await _server?.close(force: true);
  }

  Future<void> _handle(HttpRequest request) async {
    final path = request.uri.path;
    final method = request.method;
    Map<String, dynamic>? body;
    final text = await utf8.decoder.bind(request).join();
    if (text.trim().isNotEmpty) {
      final decoded = jsonDecode(text);
      if (decoded is Map) body = Map<String, dynamic>.from(decoded);
    }
    calls.add((method: method, path: path, body: body, query: Map<String, String>.from(request.uri.queryParameters)));
    try {
      await _route(request, method, path, body);
    } catch (error) {
      await _json(request, 500, {
        'v': 1,
        'error': {'code': 'zy/internal', 'message': '$error'},
      });
    }
  }

  Future<void> _route(HttpRequest request, String method, String path, Map<String, dynamic>? body) async {
    const root = '/dsh-go/v1/zy';
    if (!path.startsWith(root)) {
      return _json(request, 404, {
        'v': 1,
        'error': {'code': 'route-not-found', 'message': 'not found'},
      });
    }
    final sub = path.substring(root.length);
    if(sub=='/schedule'||sub=='/schedule/stop'||sub=='/schedule/resume'){
      if(sub=='/schedule/stop') growthSchedule['emergencyStopped']=true;
      if(sub=='/schedule/resume') growthSchedule['emergencyStopped']=false;
      if(method=='PUT'&&body!=null){
        for(final entry in body.entries){
          final old=growthSchedule[entry.key];
          growthSchedule[entry.key]=old is Map&&entry.value is Map
              ? {...old,...entry.value as Map} : entry.value;
        }
      }
      final selection=growthSchedule['growthModelSelection'];
      return _json(request,200,{'v':1,'schedule':{
        ...growthSchedule,
        'growthModelStatus':{
          'configured':selection!=null,'selection':selection,
          'available':selection!=null&&growthModelAvailable,
          'costClass':growthCostClass,
        },
      }});
    }
    if (sub == '' || sub == '/catalog') {
      if (catalogMissing) {
        return _json(request, 404, {
          'v': 1,
          'error': {'code': 'zy/route-not-found', 'message': 'not found'},
        });
      }
      return _json(request, 200, {
        'v': 1,
        'contract': catalogContract,
        'capabilities': [
          'feed-instruction',
          'feed-explore',
          'feed-items',
          'feed-feedback',
          'feed-to-idea',
          'ideas',
          'ideas-to-goal',
          'goals',
          'goals-evidence',
          'goals-to-work',
          'goals-autonomy',
          'schedule',
        ],
        'media': {'supported': false},
      });
    }
    if (sub == '/feed/instruction') {
      if (method == 'GET') return _json(request, 200, {'v': 1, 'instruction': instruction});
      if (method == 'PUT') {
        if (saveInstructionConflict) {
          return _json(request, 409, {
            'v': 1,
            'error': {'code': 'zy/conflict', 'message': 'feedInstruction 版本冲突'},
          });
        }
        instruction['text'] = '${body?['text'] ?? ''}'.trim();
        instruction['version'] = (instruction['version'] as int) + 1;
        instruction['updatedAt'] = '2026-12-26T02:00:00.000Z';
        return _json(request, 200, {'v': 1, 'instruction': instruction, 'note': '更改已保存，将在下一版动态生效'});
      }
    }
    if (method == 'GET' && sub.contains('/photos/')) {
      if (feedImage == null) return _json(request, 404, {'v': 1, 'error': {'code': 'zy/not-found', 'message': '配图已失效'}});
      return _json(request, 200, {'v': 1, 'data': base64Encode(feedImage!)});
    }
    if (sub == '/feed/items' && method == 'GET') {
      if (feedListErrorStatus case final status?) {
        return _json(request, status, {
          'v': 1,
          'error': {'code': 'zy/internal', 'message': '动态服务暂时不可用'},
        });
      }
      return _json(request, 200, {'v': 1, ..._page(feedItems, request.uri.queryParameters)});
    }
    if (sub == '/feed/explore' && method == 'GET') {
      return _json(request, 200, {
        'v': 1,
        'state': 'done',
        'run': {'id': 'recovered', 'status': 'done', 'result': 'ok', 'produced': 1, 'updated': exploreUpdated},
        'items': [],
        'deduplicated': true,
      });
    }
    if (sub == '/feed/explore' && method == 'POST') {
      if (exploreDelay != null) await Future<void>.delayed(exploreDelay!);
      if (exploreBlockedCode != null) {
        return _json(request, 409, {
          'v': 1,
          'error': {'code': exploreBlockedCode, 'message': 'fixture blocked'},
        });
      }
      if (exploreConflict) {
        return _json(request, 409, {
          'v': 1,
          'error': {'code': 'zy/conflict', 'message': '已有探索正在运行'},
        });
      }
      if (exploreFail) {
        return _json(request, 502, {
          'v': 1,
          'error': {'code': 'zy/explore-failed', 'message': '探索生成失败：模型不可用'},
        });
      }
      final produced = <Map<String, dynamic>>[];
      for (var i = 0; i < newItemsOnExplore; i++) {
        _feedCounter += 1;
        final item = sampleFeedItem(
          id: 'feed-0$_feedCounter',
          title: '新发现动态 $_feedCounter',
          summary: '由手动探索生成。',
          whyCreated: '依据当前指令探索',
        );
        feedItems.insert(0, item);
        produced.add(item);
      }
      return _json(request, 201, {
        'v': 1,
        'run': {'id': 'run-0001', 'result': 'ok', 'produced': produced.length, 'updated': exploreUpdated, 'duplicates': 0, 'invalid': 0},
        'items': produced,
        'deduplicated': false,
      });
    }
    final feedMatch = RegExp(r'^/feed/items/([^/]+)/(feedback|to-idea)$').firstMatch(sub);
    if (feedMatch != null && method == 'POST') {
      final id = Uri.decodeComponent(feedMatch.group(1)!);
      final action = feedMatch.group(2)!;
      final index = feedItems.indexWhere((item) => item['id'] == id);
      if (index < 0) {
        return _json(request, 404, {
          'v': 1,
          'error': {'code': 'zy/not-found', 'message': '动态不存在'},
        });
      }
      final item = feedItems[index];
      if (action == 'feedback') {
        final status = item['status'] as Map<String, dynamic>;
        final act = body?['action'];
        if (act == 'like') {
          status['feedback'] = status['feedback'] == 'like' ? null : 'like';
          status['read'] = true;
        } else if (act == 'dislike') {
          status['feedback'] = status['feedback'] == 'dislike' ? null : 'dislike';
          status['read'] = true;
        } else if (act == 'read') {
          status['read'] = true;
        }
        return _json(request, 200, {'v': 1, 'item': item});
      }
      // to-idea
      if (item['linkedIdeaId'] case final String linkedId) {
        final existing = ideas.firstWhere((idea) => idea['id'] == linkedId);
        return _json(request, 200, {'v': 1, 'idea': existing, 'deduplicated': true});
      }
      _ideaCounter += 1;
      final idea = sampleIdea(
        id: 'idea-0$_ideaCounter',
        title: item['title'] as String,
        description: item['summary'] as String? ?? '',
        sourceKind: 'feed',
      );
      idea['source'] = {'kind': 'feed', 'feedItemId': id};
      idea['relatedFeedId'] = id;
      ideas.insert(0, idea);
      item['linkedIdeaId'] = idea['id'];
      return _json(request, 201, {'v': 1, 'idea': idea, 'deduplicated': false});
    }
    if (sub == '/ideas/generate' && method == 'GET') {
      final rid = request.uri.queryParameters['requestId'] ?? '';
      final saved = ideaGenerations[rid];
      if (saved == null) return _json(request, 200, {'v': 1, 'state': 'absent'});
      return _json(request, 200, {
        'v': 1,
        'state': 'done',
        'run': saved['run'],
        'ideas': saved['ideas'],
        'deduplicated': true,
      });
    }
    if (sub == '/ideas/generate' && method == 'POST') {
      ideaGeneratePosts += 1;
      final rid = '${body?['requestId'] ?? ''}';
      final existing = ideaGenerations[rid];
      if (existing != null) {
        return _json(request, 200, {...existing, 'deduplicated': true});
      }
      if (ideaAuthRequired && body?['approvalScope'] == null) {
        return _json(request, 409, {
          'v': 1,
          'error': {
            'code': 'zy/model-authorization-required',
            'message': '该后台模型为付费/计量模型，需本次显式授权',
            'details': {
              'selection': {'provider': 'fixture', 'model': 'demo', 'reasoningEffort': 'low'},
              'costClass': 'paid',
              'costSource': 'fixture',
            },
          },
        });
      }
      _ideaCounter += 1;
      final idea = sampleIdea(
        id: 'idea-0$_ideaCounter',
        title: '把重复的升级验收整理成清单',
        description: '根据近期对话整理可复用的升级验收清单。',
        sourceKind: 'assistant',
      );
      idea['proposalVersion'] = 1;
      idea['proposalType'] = 'work';
      idea['conversionState'] = 'idle';
      idea['unreadUpdate'] = true;
      ideas.insert(0, idea);
      final generated = <String, dynamic>{
        'v': 1,
        'run': {
          'id': 'run-gen-1', 'kind': 'ideas', 'result': 'ok', 'produced': 1,
          'usage': {'calls': 1, 'totalTokens': 123},
        },
        'ideas': [idea],
        'deduplicated': false,
      };
      ideaGenerations[rid] = generated;
      if (ideaDropFirstResponse) {
        ideaDropFirstResponse = false;
        return _json(request, 500, {
          'v': 1,
          'error': {'code': 'zy/internal', 'message': 'response lost'},
        });
      }
      return _json(request, 201, generated);
    }
    if (sub == '/ideas' && method == 'GET') {
      return _json(request, 200, {'v': 1, ..._page(ideas, request.uri.queryParameters)});
    }
    if (sub == '/ideas' && method == 'POST') {
      _ideaCounter += 1;
      final idea = sampleIdea(
        id: 'idea-0$_ideaCounter',
        title: '${body?['title'] ?? ''}',
        description: '${body?['description'] ?? ''}',
      );
      ideas.insert(0, idea);
      return _json(request, 201, {'v': 1, 'idea': idea, 'deduplicated': false});
    }
    final ideaFeedbackMatch = RegExp(r'^/ideas/([^/]+)/feedback$').firstMatch(sub);
    if (ideaFeedbackMatch != null && method == 'POST') {
      final id = Uri.decodeComponent(ideaFeedbackMatch.group(1)!);
      final index = ideas.indexWhere((idea) => idea['id'] == id);
      if (index < 0) {
        return _json(request, 404, {'v': 1, 'error': {'code': 'zy/not-found', 'message': '点子不存在'}});
      }
      final idea = ideas[index];
      idea['feedback'] = {'decision': body?['action'], 'version': 1, 'at': '2026-12-27T00:00:00.000Z', 'scope': body?['scope']};
      if (body?['action'] == 'not-interested') idea['status'] = 'archived';
      return _json(request, 200, {
        'v': 1, 'idea': idea, 'feedback': idea['feedback'],
        'preferences': {'version': 1, 'rejectedTopics': [], 'moreLike': []},
        'deduplicated': false,
      });
    }
    final ideaWorkMatch = RegExp(r'^/ideas/([^/]+)/to-work$').firstMatch(sub);
    if (ideaWorkMatch != null && method == 'POST') {
      ideaWorkPosts += 1;
      final id = Uri.decodeComponent(ideaWorkMatch.group(1)!);
      final rid = '${body?['requestId'] ?? ''}';
      final existing = ideaWorkRequests[rid];
      if (existing != null) return _json(request, 200, {...existing, 'deduplicated': true});
      final index = ideas.indexWhere((idea) => idea['id'] == id);
      if (index < 0) {
        return _json(request, 404, {'v': 1, 'error': {'code': 'zy/not-found', 'message': '点子不存在'}});
      }
      ideaWorkTasksCreated += 1;
      final taskId = 'muse-task-$ideaWorkTasksCreated';
      final work = <String, dynamic>{
        'id': 'work-0$ideaWorkTasksCreated', 'kind': 'idea', 'refId': id,
        'taskId': taskId, 'status': 'submitted', 'chatSessionId': body?['chatSessionId'],
      };
      final result = <String, dynamic>{'v': 1, 'work': work, 'deduplicated': false};
      ideaWorkRequests[rid] = result;
      final idea = ideas[index];
      idea['status'] = 'converted';
      idea['convertedTo'] = {'kind': 'work', 'id': work['id'], 'taskId': taskId};
      if (ideaWorkDropFirstResponse) {
        ideaWorkDropFirstResponse = false;
        return _json(request, 500, {'v': 1, 'error': {'code': 'zy/internal', 'message': 'response lost'}});
      }
      return _json(request, 201, result);
    }
    final ideaMatch = RegExp(r'^/ideas/([^/]+)/to-goal$').firstMatch(sub);
    if (ideaMatch != null && method == 'POST') {
      final id = Uri.decodeComponent(ideaMatch.group(1)!);
      final index = ideas.indexWhere((idea) => idea['id'] == id);
      if (index < 0) {
        return _json(request, 404, {
          'v': 1,
          'error': {'code': 'zy/not-found', 'message': '点子不存在'},
        });
      }
      final idea = ideas[index];
      _goalCounter += 1;
      final goal = sampleGoal(
        id: 'goal-0$_goalCounter',
        title: idea['title'] as String,
        description: idea['description'] as String? ?? '',
        category: 'other',
        stage: 'planned',
        nextStep: '',
        sourceKind: 'idea',
        evidenceCount: 0,
        latestEvidence: null,
      );
      goals.insert(0, goal);
      idea['status'] = 'converted';
      idea['convertedTo'] = {'kind': 'goal', 'id': goal['id']};
      return _json(request, 201, {'v': 1, 'goal': goal, 'deduplicated': false});
    }
    if (sub == '/goals' && method == 'GET') {
      if (goalsListErrorStatus != null) {
        return _json(request, goalsListErrorStatus!, {'v': 1, 'error': {'code': 'zy/fixture-list', 'message': '示例目标列表暂不可读取'}});
      }
      return _json(request, 200, {'v': 1, ..._page(goals, request.uri.queryParameters)});
    }
    if (sub == '/goals' && method == 'POST') {
      if (goalCreateDelay != null) await Future<void>.delayed(goalCreateDelay!);
      if (goalCreateErrorStatus != null) {
        return _json(request, goalCreateErrorStatus!, {
          'v': 1, 'error': {'code': 'zy/fixture-create-refused', 'message': '示例宿主拒绝创建'},
        });
      }
      final id = body?['requestId'] as String? ?? '';
      final existing = goalCreateRequests[id];
      if (existing != null && id.isNotEmpty) {
        return _json(request, 200, {'v': 1, 'goal': existing, 'deduplicated': true});
      }
      _goalCounter += 1;
      final goal = sampleGoal(
        id: 'goal-0$_goalCounter',
        title: '${body?['title'] ?? ''}',
        description: '',
        category: '${body?['category'] ?? 'other'}',
        stage: 'planned',
        nextStep: '',
        evidenceCount: 0,
        latestEvidence: null,
      );
      goals.insert(0, goal);
      if (id.isNotEmpty) goalCreateRequests[id] = goal;
      if (goalDropFirstCreateResponse) {
        goalDropFirstCreateResponse = false;
        return _json(request, 500, {'v': 1, 'error': {'code': 'zy/internal', 'message': 'response lost'}});
      }
      return _json(request, 201, {'v': 1, 'goal': goal, 'deduplicated': false});
    }
    final goalReadMatch = RegExp(r'^/goals/([^/]+)$').firstMatch(sub);
    if (goalReadMatch != null && method == 'GET') {
      if (goalDropFirstReadResponse) {
        goalDropFirstReadResponse = false;
        return _json(request, 503, {'v': 1, 'error': {'code': 'zy/internal', 'message': 'receipt temporarily unavailable'}});
      }
      final id = Uri.decodeComponent(goalReadMatch.group(1)!);
      final goal = goals.where((g) => g['id'] == id).firstOrNull;
      if (goal == null) {
        return _json(request, 404, {'v': 1, 'error': {'code': 'zy/not-found', 'message': '目标不存在'}});
      }
      return _json(request, 200, {'v': 1, 'goal': goal});
    }
    if (goalReadMatch != null && method == 'PUT') {
      final id = Uri.decodeComponent(goalReadMatch.group(1)!);
      final goal = goals.where((g) => g['id'] == id).firstOrNull;
      if (goal == null) {
        return _json(request, 404, {
          'v': 1,
          'error': {'code': 'zy/not-found', 'message': '目标不存在'},
        });
      }
      if (body?['expectedUpdatedAt'] != goal['updatedAt']) {
        return _json(request, 409, {
          'v': 1,
          'error': {'code': 'zy/conflict', 'message': '目标已被更新，请先刷新'},
        });
      }
      for (final field in ['title', 'description', 'nextStep']) {
        if (body?.containsKey(field) == true) goal[field] = (body![field] as String).trim();
      }
      goal['updatedAt'] = DateTime.parse(goal['updatedAt'] as String).add(const Duration(seconds: 1)).toIso8601String();
      if (goal['autonomy'] is Map && goal['autonomy']['enabled'] == true) {
        goal['autonomy'] = {
          ...goal['autonomy'] as Map,
          'state': 'paused',
          'blockedReason': 'goal-updated-reapproval-required',
          'nextEvaluateAt': null,
          'policyVersion': (goal['autonomy']['policyVersion'] as int? ?? 0) + 1,
        };
        if (goal['followup'] is Map) {
          goal['followup'] = {
            ...goal['followup'] as Map,
            'state': 'paused',
            'reason': 'goal-updated-reapproval-required',
            'nextEvaluateAt': null,
          };
        }
      }
      return _json(request, 200, {'v': 1, 'goal': goal});
    }
    final autonomyMatch = RegExp(r'^/goals/([^/]+)/autonomy$').firstMatch(sub);
    if (autonomyMatch != null && method == 'POST') {
      final id = Uri.decodeComponent(autonomyMatch.group(1)!);
      final index = goals.indexWhere((goal) => goal['id'] == id);
      if (index < 0) {
        return _json(request, 404, {
          'v': 1,
          'error': {'code': 'zy/not-found', 'message': '目标不存在'},
        });
      }
      final goal = goals[index];
      final current = Map<String, dynamic>.from(
        goal['autonomy'] is Map ? goal['autonomy'] as Map : const <String, dynamic>{},
      );
      final version = current['policyVersion'] is int ? current['policyVersion'] as int : 0;
      final expected = body?['expectedPolicyVersion'];
      if (expected is int && expected != version) {
        return _json(request, 409, {
          'v': 1,
          'error': {'code': 'zy/goal-policy-stale', 'message': '目标自主策略版本已变化，请刷新后再操作'},
        });
      }
      final action = '${body?['action'] ?? ''}';
      final autonomy = <String, dynamic>{
        ...current,
        'protocol': 'zy-goal-autonomy/1',
        'enabled': current['enabled'] == true,
        'autoComplete': current['autoComplete'] == true,
        'policyVersion': version + 1,
        'steps': current['steps'] is List ? current['steps'] : <dynamic>[],
      };
      switch (action) {
        case 'enable':
          autonomy['enabled'] = true;
          autonomy['autoComplete'] = body?['autoComplete'] == true;
          autonomy['state'] = 'idle';
          autonomy['blockedReason'] = null;
        case 'pause':
          autonomy['state'] = 'paused';
          autonomy['blockedReason'] = 'owner-paused';
        case 'resume':
          autonomy['state'] = 'idle';
          autonomy['blockedReason'] = null;
        case 'disable':
          autonomy['enabled'] = false;
          autonomy['autoComplete'] = false;
          autonomy['state'] = 'disabled';
          autonomy['blockedReason'] = 'owner-disabled';
        case 'revoke':
          autonomy['enabled'] = false;
          autonomy['autoComplete'] = false;
          autonomy['state'] = 'revoked';
          autonomy['blockedReason'] = 'owner-revoked';
        default:
          return _json(request, 400, {
            'v': 1,
            'error': {'code': 'zy/invalid', 'message': 'action 必须是 enable/disable/pause/resume/revoke'},
          });
      }
      goal['autonomy'] = autonomy;
      return _json(request, 200, {
        'v': 1,
        'goal': goal,
        'autonomy': autonomy,
        'cancellations': <dynamic>[],
      });
    }
    final goalMatch = RegExp(r'^/goals/([^/]+)/(pause|resume|complete)$').firstMatch(sub);
    if (goalMatch != null && method == 'POST') {
      final id = Uri.decodeComponent(goalMatch.group(1)!);
      final action = goalMatch.group(2)!;
      final index = goals.indexWhere((goal) => goal['id'] == id);
      if (index < 0) {
        return _json(request, 404, {
          'v': 1,
          'error': {'code': 'zy/not-found', 'message': '目标不存在'},
        });
      }
      final goal = goals[index];
      switch (action) {
        case 'pause':
          goal['phase'] = 'paused';
        case 'resume':
          goal['phase'] = 'active';
        case 'complete':
          goal['phase'] = 'completed';
          goal['stage'] = 'done';
      }
      return _json(request, 200, {'v': 1, 'goal': goal});
    }
    return _json(request, 404, {
      'v': 1,
      'error': {'code': 'zy/route-not-found', 'message': 'not found'},
    });
  }

  Map<String, dynamic> _page(List<Map<String, dynamic>> all, Map<String, String> query) {
    final limit = int.tryParse(query['limit'] ?? '') ?? 20;
    final offset = int.tryParse(query['cursor'] ?? '') ?? 0;
    final end = (offset + limit).clamp(0, all.length);
    final slice = offset >= all.length ? <Map<String, dynamic>>[] : all.sublist(offset, end);
    return {'items': slice, 'nextCursor': end < all.length ? '$end' : null};
  }

  Future<void> _json(HttpRequest request, int status, Object body) async {
    request.response
      ..statusCode = status
      ..headers.contentType = ContentType.json
      ..write(jsonEncode(body));
    await request.response.close();
  }
}

class _ZyMemoryClient implements HttpClient {
  _ZyMemoryClient(this.host);
  final FakeZyHost host;

  @override
  Future<HttpClientRequest> openUrl(String method, Uri url) async => _ZyMemoryHttpClientRequest(host, method, url);

  @override
  void close({bool force = false}) {}

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class _ZyMemoryHttpClientRequest implements HttpClientRequest {
  _ZyMemoryHttpClientRequest(this.host, this.method, this.uri);
  final FakeZyHost host;
  @override
  final String method;
  @override
  final Uri uri;
  @override
  final HttpHeaders headers = _ZyMemoryHeaders();
  @override
  bool followRedirects = true;
  @override
  int contentLength = -1;
  final _bytes = BytesBuilder();
  final _done = Completer<HttpClientResponse>();

  @override
  void add(List<int> data) => _bytes.add(data);

  @override
  Future<HttpClientResponse> close() async {
    final text = utf8.decode(_bytes.takeBytes());
    Map<String, dynamic>? body;
    if (text.trim().isNotEmpty) {
      final decoded = jsonDecode(text);
      if (decoded is Map) body = Map<String, dynamic>.from(decoded);
    }
    host.calls.add((method: method, path: uri.path, body: body, query: Map<String, String>.from(uri.queryParameters)));
    final response = _ZyMemoryResponse();
    final request = _ZyMemoryRequest(method, uri, response);
    unawaited(host._route(request, method, uri.path, body));
    await response.finished;
    final clientResponse = _ZyMemoryClientResponse(response);
    if (!_done.isCompleted) _done.complete(clientResponse);
    return clientResponse;
  }

  @override
  Future<HttpClientResponse> get done => _done.future;

  @override
  void abort([Object? exception, StackTrace? stackTrace]) {}

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class _ZyMemoryRequest implements HttpRequest {
  _ZyMemoryRequest(this.method, this.uri, this.response);
  @override
  final String method;
  @override
  final Uri uri;
  @override
  final HttpResponse response;

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class _ZyMemoryResponse extends Stream<List<int>> implements HttpResponse {
  final _headers = _ZyMemoryHeaders();
  final _buffer = StringBuffer();
  final _done = Completer<void>();
  List<int> _bytes = const [];

  @override
  int statusCode = 200;

  @override
  HttpHeaders get headers => _headers;

  @override
  void write(Object? object) => _buffer.write(object);

  @override
  Future<void> close() async {
    _bytes = utf8.encode(_buffer.toString());
    if (!_done.isCompleted) _done.complete();
  }

  Future<void> get finished => _done.future;

  @override
  StreamSubscription<List<int>> listen(
    void Function(List<int>)? onData, {
    Function? onError,
    void Function()? onDone,
    bool? cancelOnError,
  }) => Stream<List<int>>.value(_bytes).listen(onData, onError: onError, onDone: onDone, cancelOnError: cancelOnError);

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class _ZyMemoryClientResponse extends Stream<List<int>> implements HttpClientResponse {
  _ZyMemoryClientResponse(this.source);
  final _ZyMemoryResponse source;

  @override
  int get statusCode => source.statusCode;

  @override
  HttpHeaders get headers => source.headers;

  @override
  StreamSubscription<List<int>> listen(
    void Function(List<int>)? onData, {
    Function? onError,
    void Function()? onDone,
    bool? cancelOnError,
  }) => source.listen(onData, onError: onError, onDone: onDone, cancelOnError: cancelOnError);

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class _ZyMemoryHeaders implements HttpHeaders {
  final _values = <String, List<String>>{};
  @override
  ContentType? contentType;
  @override
  String? host;
  @override
  int? port;

  @override
  void set(String name, Object value, {bool preserveHeaderCase = false}) {
    _values[name.toLowerCase()] = ['$value'];
    if (name.toLowerCase() == 'content-type') contentType = ContentType.parse('$value');
  }

  @override
  void add(String name, Object value, {bool preserveHeaderCase = false}) {
    (_values[name.toLowerCase()] ??= <String>[]).add('$value');
  }

  @override
  void forEach(void Function(String name, List<String> values) action) => _values.forEach(action);

  @override
  void removeAll(String name) => _values.remove(name.toLowerCase());

  @override
  List<String>? operator [](String name) => _values[name.toLowerCase()];

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}
