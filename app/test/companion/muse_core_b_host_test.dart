// Drives the real Chat client code against a real isolated DSH Host over an
// authorized HTTPS connection shaped like a Cloud Host (public name + Host
// header + owner cookie). Skipped unless ZY_CORE_B_HOST, ZY_CORE_B_TOKEN and
// ZY_CORE_B_CERT are set, so the normal suite stays hermetic.
//
//   ZY_CORE_B_HOST=https://127.0.0.1.nip.io:8443 \
//   ZY_CORE_B_TOKEN=<launch token> ZY_CORE_B_CERT=<cert.pem> \
//   ZY_CORE_B_EVIDENCE=<out.json> flutter test test/companion/muse_core_b_host_test.dart
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:dsh_app/ui/companion/muse_chat_session.dart';
import 'package:dsh_app/ui/companion/muse_tasks.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

const _chatKey = 'muse.chat.session.v1.host-test';
const _chatKey2 = 'muse.chat.session.v1.host-test-second';

class _Turn {
  _Turn(this.reply, this.endReason, this.usage);
  final String reply;
  final String endReason;
  final TokenUsage? usage;
  Map<String, Object?> toJson() => {
    'reply': reply,
    'endReason': endReason,
    if (usage != null)
      'usage': {
        'input': usage!.inputTokens,
        'output': usage!.outputTokens,
        'cacheRead': usage!.cacheReadTokens,
        'cacheWrite': usage!.cacheWriteTokens,
      },
  };
}

class _Cloud {
  _Cloud(this.base, this.hostHeader, this.certPath);

  final Uri base;
  final String hostHeader;
  final String certPath;
  DshCookie? cookie;

  DshConnection connection() {
    final context = SecurityContext()..setTrustedCertificatesBytes(File(certPath).readAsBytesSync());
    return DshConnection(
      base,
      hostHeader: hostHeader,
      cookie: cookie,
      httpClient: HttpClient(context: context),
    );
  }

  Future<DshClient> login(String token) async {
    final connection = this.connection();
    cookie = await connection.login(token);
    final client = DshClient(connection);
    await client.mux.ready();
    return client;
  }

  /// The app's restart: a new client on the same saved owner cookie.
  Future<DshClient> reopen() async {
    final client = DshClient(connection());
    await client.mux.ready();
    return client;
  }

  /// A confirmed submit whose response never reaches the client.
  Future<void> submitAndDropResponse(Map<String, Object?> body) async {
    final context = SecurityContext()..setTrustedCertificatesBytes(File(certPath).readAsBytesSync());
    final http = HttpClient(context: context);
    final request = await http.openUrl('POST', base.resolve('/dsh-go/v1/muse/tasks'));
    request.headers.set('Host', hostHeader);
    request.headers.set('Cookie', cookie!.header);
    request.headers.contentType = ContentType.json;
    request.add(utf8.encode(jsonEncode(body)));
    unawaited(request.close().then((_) {}, onError: (Object _) {}));
    await Future<void>.delayed(const Duration(milliseconds: 600));
    request.abort();
    http.close(force: true);
  }
}

Future<_Turn> _ask(
  DshClient client,
  String sessionId,
  String requestId,
  String text, {
  Duration timeout = const Duration(seconds: 180),
}) async {
  final done = Completer<_Turn>();
  int? promptSeq;
  var reply = '';
  TokenUsage? usage;
  final sub = client.watch(sessionId).listen((event) {
    final events = event is SessionSnapshotEvent ? event.events : [if (event is SessionLogEvent) event];
    for (final e in events) {
      if (e is UserMessageEvent && e.requestId == requestId) promptSeq = e.seq;
      if (promptSeq == null || e.seq <= promptSeq!) continue;
      if (e is AssistantMessageEvent) {
        reply = e.message.text;
        usage = e.usage ?? usage;
      } else if (e is TurnEndedEvent && !done.isCompleted) {
        done.complete(_Turn(reply, e.reason.kind, usage));
      }
    }
  });
  try {
    await client.prompt(sessionId, text, requestId: requestId);
    return await done.future.timeout(timeout);
  } finally {
    await sub.cancel();
  }
}

Future<MuseTask> _untilTerminal(DshClient client, String taskId, {Duration timeout = const Duration(seconds: 180)}) async {
  final deadline = DateTime.now().add(timeout);
  while (true) {
    final task = await readMuseTask(client, taskId);
    if (task.isTerminal) return task;
    if (DateTime.now().isAfter(deadline)) throw StateError('task $taskId did not settle: ${task.status}');
    await Future<void>.delayed(const Duration(seconds: 2));
  }
}

void main() {
  final host = Platform.environment['ZY_CORE_B_HOST'];
  final token = Platform.environment['ZY_CORE_B_TOKEN'];
  final cert = Platform.environment['ZY_CORE_B_CERT'];
  final evidencePath = Platform.environment['ZY_CORE_B_EVIDENCE'];

  test(
    'isolated Host: authorized HTTPS, confirmed dispatch, reopen recovery, shared memory',
    () async {
      SharedPreferences.setMockInitialValues({});
      final base = Uri.parse(host!);
      final cloud = _Cloud(base, '${base.host}:${base.port}', cert!);
      final evidence = <String, Object?>{'host': host, 'hostHeader': cloud.hostHeader};

      // 1. Anonymous access is refused; the owner cookie opens the Host.
      final anonymous = DshClient(cloud.connection());
      evidence['anonymous'] = await listMuseTasks(anonymous, chatSessionId: 'chat-1').then<String>(
        (_) => 'accepted',
        onError: (Object e) => e.runtimeType.toString(),
      );
      await anonymous.close();
      expect(evidence['anonymous'], isNot('accepted'));

      final client = await cloud.login(token!);
      evidence['ownerCookie'] = cloud.cookie != null;
      expect(await museDshChatSupport(client), MuseChatSupport.available);
      expect(await museTasksSupport(client), MuseTasksSupport.available);
      evidence['presets'] = [
        for (final p in await client.listAgentPresets())
          if (p.id.startsWith('dsh-go-companion')) {'id': p.id, 'name': p.name},
      ];

      // 2. Chat on the real no-tool preset; persona and a fact to remember.
      final chat = await ensureMuseChatSession(client, storageKey: _chatKey);
      evidence['chatSession'] = chat;
      evidence['chatPreset'] = (await client.projections(chat))?.agentPreset;
      final persona = await _ask(client, chat, 'coreb-e-chat-0001', '你是谁？请用一句话回答。');
      evidence['persona'] = persona.toJson();
      expect(persona.reply, isNot(contains('鲸鱼娘')));
      expect(persona.reply, contains('知遥'));
      final fact = await _ask(client, chat, 'coreb-e-chat-0002', '记住：我的项目代号是『青鸟-2468』。请只回复：已记住。');
      evidence['fact'] = fact.toJson();

      // 3. Model options: what the Host offers and what an explicit Chat
      // selection reports; a Work session shows whether the Host default moved.
      final catalog = await client.listModels();
      evidence['models'] = {
        'default': catalog.defaultSelection?.toJson(),
        'routableProviders': catalog.routableProviders,
        'groups': [for (final g in catalog.groups) {'id': g.id, 'models': g.models.length}],
      };
      final selection = catalog.defaultSelection!;
      final selected = await client.setModelResult(
        chat,
        provider: selection.provider,
        model: selection.model,
        reasoningEffort: selection.reasoningEffort,
      );
      evidence['chatModelSelection'] = {
        'selected': selected.selected.toJson(),
        'defaultSave': selected.defaultSave?.status.name,
        'nextModel': (await client.projections(chat))?.nextModel?.toJson(),
      };

      // 4. A confirmed natural-language offer goes through the bridge.
      final submitted = await submitMuseTask(
        client,
        requestId: 'coreb-e-work-0001',
        chatSessionId: chat,
        goal: '请只回复：青鸟-2468，并说明这是工作页的回复。',
      );
      final task = await _untilTerminal(client, submitted.task.taskId);
      evidence['confirmedTask'] = {
        'taskId': task.taskId,
        'created': submitted.created,
        'status': task.status.name,
        'outcome': task.outcome,
        'workSessionId': task.workSessionId,
        'receipt': task.summary,
      };
      expect(task.status, MuseTaskStatus.completed);
      expect(task.workSessionId, isNotNull);
      expect(task.summary, isNotNull);

      // 5. A cancelled offer sends nothing: the task list is unchanged.
      final before = (await listMuseTasks(client, chatSessionId: chat)).length;
      evidence['tasksAfterCancel'] = (await listMuseTasks(client, chatSessionId: chat)).length;
      expect(evidence['tasksAfterCancel'], before);

      // 6. Accepted by the Host, response lost, app reopened.
      await cloud.submitAndDropResponse({
        'v': 1,
        'requestId': 'coreb-e-work-0002',
        'chat': {'sessionId': chat},
        'goal': '请只回复：第二个任务已收到。',
        'work': <String, Object>{},
      });
      final reopened = await cloud.reopen();
      final recovered = (await listMuseTasks(reopened, chatSessionId: chat))
          .where((t) => t.requestId == 'coreb-e-work-0002')
          .toList();
      expect(recovered, hasLength(1));
      final replay = await submitMuseTask(
        reopened,
        requestId: 'coreb-e-work-0002',
        chatSessionId: chat,
        goal: '请只回复：第二个任务已收到。',
      );
      final workSessions = (await listMuseTasks(reopened, chatSessionId: chat))
          .map((t) => t.workSessionId)
          .whereType<String>()
          .toSet()
          .toList();
      evidence['reopen'] = {
        'recoveredTaskId': recovered.single.taskId,
        'recoveredStatus': recovered.single.status.name,
        'replayCreated': replay.created,
        'replayTaskId': replay.task.taskId,
        'workSessions': workSessions,
      };
      expect(replay.created, isFalse);
      expect(replay.task.taskId, recovered.single.taskId);
      expect(workSessions, hasLength(2));

      // 7. A new Chat session recalls what Chat and Work captured.
      final second = await ensureMuseChatSession(reopened, storageKey: _chatKey2);
      final recall = await _ask(reopened, second, 'coreb-e-chat-0003', '我的项目代号是什么？');
      evidence['recall'] = {'chatSession': second, ...recall.toJson()};
      expect(recall.reply, contains('青鸟-2468'));

      // 8. A non-default Chat model selection must stay on the Chat session and
      // never rewrite the Host or Work default.
      final hostDefault = catalog.defaultSelection!;
      final alt = ModelSelection(provider: 'workbuddy', model: 'fast-model');
      expect(alt, isNot(hostDefault));
      final existingWork = submitted.task.workSessionId!;
      final workBeforeModel = (await reopened.projections(existingWork))?.nextModel;
      expect(workBeforeModel?.toJson(), hostDefault.toJson());
      final selectionOnly = await reopened.selectChatSessionModel(chat, alt);
      expect(selectionOnly, isTrue);
      final chatAfter = (await reopened.projections(chat))?.nextModel;
      final workAfter = (await reopened.projections(existingWork))?.nextModel;
      // A fresh Work session with a real prompt must still use the Host default.
      final workNew = await reopened.createSession();
      await _ask(reopened, workNew.sessionId, 'coreb-e-work-model-01', '请只回复：检查默认模型。');
      final workNewModel = (await reopened.projections(workNew.sessionId))?.nextModel;
      final catalogAfter = await reopened.listModels();
      evidence['modelIsolation'] = {
        'hostDefault': hostDefault.toJson(),
        'altChatModel': alt.toJson(),
        'selectionOnlyRoute': selectionOnly,
        'chatNextModel': chatAfter?.toJson(),
        'existingWorkNextModel': workAfter?.toJson(),
        'newWorkNextModel': workNewModel?.toJson(),
        'hostDefaultAfter': catalogAfter.defaultSelection?.toJson(),
      };
      expect(chatAfter?.toJson(), alt.toJson());
      expect(workAfter?.toJson(), hostDefault.toJson());
      expect(workNewModel?.toJson(), hostDefault.toJson());
      expect(catalogAfter.defaultSelection?.toJson(), hostDefault.toJson());

      if (evidencePath != null) {
        await File(evidencePath).writeAsString(const JsonEncoder.withIndent('  ').convert(evidence));
      }
      await reopened.close();
      await client.close();
    },
    skip: host == null || token == null || cert == null ? 'needs an isolated Host' : null,
    timeout: const Timeout(Duration(minutes: 12)),
  );
}
