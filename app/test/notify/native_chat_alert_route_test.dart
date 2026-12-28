import 'dart:async';

import 'package:dsh_app/state/connection_state.dart';
import 'package:dsh_app/state/home_tabs_state.dart';
import 'package:dsh_app/state/hosts_state.dart';
import 'package:dsh_app/state/notify_state.dart';
import 'package:dsh_app/state/sessions_state.dart';
import 'package:dsh_app/state/work_session_source_state.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../plugins/support/fake_plugin_host.dart';
import 'support.dart';

class _Connection extends Notifier<HostConnection?> {
  _Connection(this.initial);
  final HostConnection? initial;
  @override
  HostConnection? build() => initial;
  void set(HostConnection? value) => state=value;
}

class _Local extends LocalConnectionController {
  _Local(this.connection);
  final HostConnection connection;
  @override
  Future<HostConnection?> build() async => connection;
}

SessionLogEvent _ev(int seq, String type, Map<String, Object?> data) =>
    SessionLogEvent.fromJson({'seq':seq,'type':type,'time':1798484123000+seq,'data':data});

List<SessionLogEvent> _scheduleEvents() => [
  _ev(9,'turn/start',{'turn':2}),
  _ev(10,'user/message',{
    'id':'scheduler-trigger','role':'user','content':[{'type':'text','text':'TRIGGER_INTERNAL'}],
    'source':{'kind':'schedule'},
  }),
  _ev(11,'assistant/message',{
    'turn':2,'step':1,'message':{
      'id':'assistant-reply','role':'assistant','content':[{'type':'text','text':'合成提醒：时间到了'}],
      'source':{'kind':'model'},
    }
  }),
  _ev(12,'turn/end',{'turn':2,'reason':{'kind':'completed'}}),
];

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  late FakePluginCarrier carrier;
  late DshClient client;
  late FakeAlertSource source;
  late FakeNotifyChannel channel;
  late ProviderContainer c;
  late NotifierProvider<_Connection,HostConnection?> connectionSource;
  late HostConnection connection;

  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    carrier = FakePluginCarrier();
    carrier.handlers['session/projections'] = (args) {
      final id = (args['request'] as Map)['sessionId'];
      if (id == 'missing') return null;
      return {'asOfSeq':12,'values':{'agentPreset':id=='work-session'?'standard':'dsh-go-companion','title':id}};
    };
    client = DshClient.withCarrier(carrier);
    await client.mux.ready();
    connection = HostConnection(client:client,isLocal:true);
    connectionSource=NotifierProvider<_Connection,HostConnection?>(()=>_Connection(connection));
    source = FakeAlertSource()..sessions=[session('native-chat',title:'Chat · fixture'),session('work-session')];
    channel = FakeNotifyChannel();
    c = ProviderContainer(overrides:[
      notifyChannelProvider.overrideWithValue(channel),
      localConnectionProvider.overrideWith(() => _Local(connection)),
      activeConnectionProvider.overrideWith((ref)=>AsyncData(ref.watch(connectionSource))),
      alertSourceFactoryProvider.overrideWithValue((_)=>source),
      alertTimingProvider.overrideWithValue((announce:Duration.zero,reconcile:Duration.zero)),
    ]);
    c.listen(chatAlertsProvider,(_,_) {});
    c.read(currentSessionProvider.notifier).select('work-session');
    await settle();
  });
  tearDown(() async {
    c.dispose();
    await client.close();
  });

  test('native scheduled completion tap returns original Chat and preserves Work', () async {
    final log = _scheduleEvents();
    final outcome=outcomeFromEvents(log);
    expect(outcome?.reply,'合成提醒：时间到了');
    final transcript=ChatTranscript();
    for(final event in log) {transcript.apply(event);}
    expect(transcript.items.whereType<UserChatItem>(),isEmpty,reason:'schedule trigger never masquerades as owner');
    expect(transcript.items.whereType<AssistantChatItem>().single.text,'合成提醒：时间到了');

    c.read(nativeChatSurfaceProvider.notifier).attach(Object(),HostRef.local,'native-chat');
    c.read(appForegroundProvider.notifier).set(false);
    await settle();
    source.outcomes['native-chat']=outcome;
    source.emit(const SessionStatusEvent('native-chat',true));
    source.emit(const SessionStatusEvent('native-chat',false));
    await settle();
    expect(channel.shown.single.sessionId,'native-chat');
    expect(channel.shown.single.text,contains('合成提醒'));
    expect(channel.shown.single.text,isNot(contains('TRIGGER_INTERNAL')));
    expect(await c.read(chatAlertsProvider.notifier).open(HostRef.local,'native-chat'),isTrue);
    expect(c.read(currentSessionProvider),'work-session');
    expect(c.read(museChatOpenProvider)?.chatSessionId,'native-chat');
    expect(c.read(museChatOpenProvider)?.hostKey,workSessionHostKey(HostRef.local));
    expect(c.read(homeTabProvider),HomeTab.companion);
    expect(carrier.argsOf('session/create'),isEmpty);
  });

  test('visible native Chat uses real attached id; Work and other pages remain distinct', () async {
    final view=c.read(nativeChatSurfaceProvider.notifier);
    final old=Object(),fresh=Object();
    view.attach(old,HostRef.local,null);
    expect(c.read(viewedChatProvider),isNull,reason:'a new Chat never borrows the Work id');
    view.attach(fresh,HostRef.local,'native-chat');
    view.detach(old);
    expect(c.read(viewedChatProvider),(host:HostRef.local,sessionId:'native-chat'));
    source.outcomes['native-chat']=outcomeFromEvents(_scheduleEvents());
    source.emit(const SessionStatusEvent('native-chat',true));
    source.emit(const SessionStatusEvent('native-chat',false));
    await settle();
    expect(c.read(chatAlertsProvider),isNull,reason:'no banner over reminder already visible');
    expect(channel.shown,isEmpty);
    c.read(homeTabProvider.notifier).select(HomeTab.chat);
    expect(c.read(viewedChatProvider),(host:HostRef.local,sessionId:'work-session'));
    c.read(homeTabProvider.notifier).select(HomeTab.ideas);
    expect(c.read(viewedChatProvider),isNull);
    c.read(homeTabProvider.notifier).select(HomeTab.companion);
    c.read(chatOnScreenProvider.notifier).set(false);
    expect(c.read(viewedChatProvider),isNull);
    c.read(chatOnScreenProvider.notifier).set(true);
    c.read(activeHostProvider.notifier).select(const HostRef.ssh('other'));
    expect(c.read(viewedChatProvider),isNull,reason:'old host id never counts as current Chat');
  });

  test('native result tap cannot silently change hosts or activate unknown sessions; Work remains usable', () async {
    c.read(nativeChatSurfaceProvider.notifier).attach(Object(),HostRef.local,'native-chat');
    final alerts=c.read(chatAlertsProvider.notifier);
    expect(await alerts.open(HostRef.local,'missing'),isFalse);
    expect(c.read(currentSessionProvider),'work-session');
    c.read(activeHostProvider.notifier).select(const HostRef.ssh('other'));
    expect(await alerts.open(HostRef.local,'native-chat'),isFalse);
    expect(c.read(activeHostProvider),const HostRef.ssh('other'));
    expect(c.read(museChatOpenProvider),isNull);
    c.read(activeHostProvider.notifier).select(HostRef.local);
    expect(await alerts.open(HostRef.local,'work-session'),isTrue);
    expect(c.read(homeTabProvider),HomeTab.chat);
    expect(c.read(currentSessionProvider),'work-session');
  });

  test('a cold-start tap waits for same-host connection without creating or changing Work', () async {
    c.read(nativeChatSurfaceProvider.notifier).attach(Object(),HostRef.local,null);
    c.read(connectionSource.notifier).set(null);
    final tap=c.read(chatAlertsProvider.notifier).open(HostRef.local,'native-chat');
    await Future<void>.delayed(const Duration(milliseconds:30));
    expect(c.read(museChatOpenProvider),isNull);
    c.read(connectionSource.notifier).set(connection);
    expect(await tap,isTrue);
    expect(c.read(museChatOpenProvider)?.chatSessionId,'native-chat');
    expect(c.read(currentSessionProvider),'work-session');
    expect(carrier.argsOf('session/create'),isEmpty);
  });

  test('stale same-host generation cannot consume a notification tap', () async {
    c.read(nativeChatSurfaceProvider.notifier).attach(Object(),HostRef.local,'native-chat');
    final held=Completer<Object?>();
    carrier.handlers['session/projections']=(_)=>held.future;
    final originalGeneration=client.mux.generation;
    final tap=c.read(chatAlertsProvider.notifier).open(HostRef.local,'native-chat');
    await settle();
    client.mux.reconnect();
    await client.mux.ready();
    expect(client.mux.generation,isNot(same(originalGeneration)));
    held.complete({'asOfSeq':12,'values':{'agentPreset':'dsh-go-companion'}});
    expect(await tap,isFalse);
    expect(c.read(museChatOpenProvider),isNull);
    expect(c.read(currentSessionProvider),'work-session');
    expect(carrier.argsOf('session/create'),isEmpty);
  });
}
