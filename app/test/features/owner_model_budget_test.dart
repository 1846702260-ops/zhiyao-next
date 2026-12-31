import 'dart:async';
import 'dart:convert';

import 'package:dsh_app/state/connection_state.dart';
import 'package:dsh_app/state/balance_state.dart';
import 'package:dsh_app/state/hosts_state.dart';
import 'package:dsh_app/state/models_state.dart';
import 'package:dsh_app/state/read_list_cache.dart';
import 'package:dsh_app/state/read_list_identity.dart';
import 'package:dsh_app/ui/features/owner_model_budget_page.dart';
import 'package:dsh_app/ui/features/owner_policy_page.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_riverpod/misc.dart' show Override;
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../chat/support/harness.dart';
import '../support/companion_notes_peer.dart';
import '../plugins/support/fake_plugin_host.dart' show FakeMuxLink;

const _path='/dsh-go/v1/owner-budget';
const _savedDefault=ModelSelection(provider:'deepseek-official',model:'deepseek-v4-pro',reasoningEffort:'high');
const _pick=ValueKey('owner-budget-pick');
const _save=ValueKey('owner-budget-save');
const _cap=ValueKey('owner-budget-cap-confirm');

class _BudgetPeer extends HostModelRoute {
  int revision=0, reads=0, error=0;
  bool conflict=false, missingReadback=false, stopped=false;
  Completer<void>? holdPost;
  final posts=<Map<String,Object?>>[];
  final grants=<Map<String,Object?>>[];
  final paths=<String>[];

  Map<String,Object?> snapshot({bool readback=false}) => {
    'v':1,'revision':revision,
    'legacy':{'provider':'legacy-provider','model':'legacy-model','efforts':['low'],'costClass':'legacy-metered'},
    'grants':readback && missingReadback ? [] : grants.map((g)=>Map.of(g)).toList(),
    'stopped':stopped,'available':true,
  };

  ({int status,String contentType,Stream<List<int>> body}) _json(Object value,{int status=200,Completer<void>? hold}) {
    final bytes=utf8.encode(jsonEncode(value));
    return (status:status,contentType:'application/json',body:hold==null ? Stream.value(bytes) : Stream.fromFuture(hold.future.then((_)=>bytes)));
  }

  @override
  ({int status,String contentType,Stream<List<int>> body}) answerUri(String method,Uri uri,MemoryRow? body) {
    paths.add('$method ${uri.path}');
    if(uri.path=='/dsh-go/v1/owner-policy') {
      return _json({'revision':0,'mode':'configured','disabled':[],'browserAvailable':true,'sites':[],'rules':''});
    }
    if(uri.path!=_path) return _json({},status:404);
    if(method=='GET') {
      reads++;
      return error==0 ? _json(snapshot(readback:true)) : _json({},status:error);
    }
    if(method!='POST'||body==null) return _json({},status:400);
    posts.add(Map.of(body));
    if(conflict || body['revision']!=revision) return _json({},status:409);
    revision++;
    if(body['action']=='grant') {
      grants.add({
        'id':'grant-$revision','selection':body['selection'],'purpose':body['purpose'],'status':'approved',
        'expiresAt':DateTime.utc(2027,1,1).millisecondsSinceEpoch,'maxCallsPerDay':body['maxCallsPerDay'],
        'callsToday':0,'costClass':'owner-approved-metered','verifiedProviderBalance':false,
      });
    } else {
      grants.singleWhere((g)=>g['id']==body['grantId'])['status']='revoked';
    }
    return _json(snapshot(),hold:holdPost);
  }
}

HostConnection _connection(_BudgetPeer peer) => HostConnection(client:DshClient(hostModelConnection(peer)),isLocal:true);
class _HttpMuxCarrier extends DshHttpCarrier {
  _HttpMuxCarrier(super.connection);
  @override
  Future<DshMuxLink> openLink(MuxOptions options) async=>FakeMuxLink();
}

List<Override> _overrides(HostConnection conn,Object? scope) => [
  activeConnectionProvider.overrideWithValue(AsyncData(conn)),
  readListLiveConnectionProvider.overrideWithValue(conn),
  modelCatalogProvider.overrideWith((ref) async=>testCatalog),
  modelListViewProvider.overrideWithValue(ReadListView(value:testCatalog)),
  if(scope!=null) modelSelectionScopeProvider.overrideWithValue(scope),
];

Future<void> _settle(WidgetTester tester) async {
  await pumpFrames(tester,8);
  await tester.pump(const Duration(milliseconds:300));
  await pumpFrames(tester,5);
}

Future<void> _reveal(WidgetTester tester,Finder finder) async {
  if(finder.evaluate().isEmpty) {
    await tester.scrollUntilVisible(finder,180,scrollable:find.byType(Scrollable).first);
  }
  await tester.ensureVisible(finder);
  await _settle(tester);
}

Future<void> _tap(WidgetTester tester,Finder finder) async {
  await _reveal(tester,finder);
  await tester.tap(finder);
  await _settle(tester);
}

Future<ProviderContainer> _open(WidgetTester tester,HostConnection conn,Object? scope,{Widget page=const OwnerModelBudgetPage()}) async {
  usePhoneView(tester);
  await tester.pumpWidget(testApp(page,overrides:_overrides(conn,scope)));
  await _settle(tester);
  return ProviderScope.containerOf(tester.element(find.byType(page.runtimeType)));
}

Future<void> _choose(WidgetTester tester) async {
  await _tap(tester,find.byKey(_pick));
  await _tap(tester,find.text('V41 Flash'));
  await _tap(tester,find.text('低'));
  await _tap(tester,find.text('保存'));
}

Future<void> _form(WidgetTester tester,{bool check=true}) async {
  await _choose(tester);
  if(check) await _tap(tester,find.byKey(_cap));
}

void main(){
  setUp(()=>SharedPreferences.setMockInitialValues({}));
  setUpAll(loadTestFonts);

  testWidgets('owner policy opens independent model authorization without saving the existing permissions', (tester) async {
    final peer=_BudgetPeer(),conn=_connection(peer);addTearDown(conn.client.close);
    await _open(tester,conn,Object(),page:const OwnerPolicyPage());
    await _tap(tester,find.byKey(const ValueKey('owner-model-budget-entry')));
    expect(find.byType(OwnerModelBudgetPage),findsOneWidget);
    expect(peer.reads,1);expect(peer.posts,isEmpty);
    expect(peer.paths.where((p)=>p.startsWith('POST')),isEmpty);
  });

  testWidgets('growth prefill only selects draft: exact route, purpose and explicit owner confirmation', (tester) async {
    final peer=_BudgetPeer(),conn=_connection(peer);addTearDown(conn.client.close);
    const selected=ModelSelection(provider:'deepseek-official',model:'deepseek-flash',reasoningEffort:'low');
    await _open(tester,conn,Object(),page:const OwnerModelBudgetPage(initialSelection:selected,initialPurpose:'growth'));
    expect(peer.posts,isEmpty);
    await _reveal(tester,find.byKey(_save));
    expect(tester.widget<FilledButton>(find.byKey(_save)).onPressed,isNull);
    expect(find.text('自主成长后台'),findsOneWidget);
    await _tap(tester,find.byKey(_cap));
    await _tap(tester,find.byKey(_save));
    expect(peer.posts.single['selection'],selected.toJson());
    expect(peer.posts.single['purpose'],'growth');
    expect(peer.posts.single['confirmProviderCap'],true);
    expect(peer.reads,2);
  });

  testWidgets('explicit selected model/effort and provider-cap confirmation grant only requested purpose then revoke after readback', (tester) async {
    final peer=_BudgetPeer(),conn=_connection(peer);addTearDown(conn.client.close);
    final c=await _open(tester,conn,Object());
    c.read(pendingModelProvider.notifier).select(_savedDefault);
    expect(peer.reads,1);expect(peer.posts,isEmpty);
    expect(find.textContaining('费用和余额未知'),findsOneWidget);
    await _form(tester,check:false);
    expect(peer.posts,isEmpty);
    // Model/scope is only a draft. Missing explicit quota confirmation cannot POST.
    await _reveal(tester,find.byKey(_save));
    expect(tester.widget<FilledButton>(find.byKey(_save)).onPressed,isNull);
    await _tap(tester,find.byKey(const ValueKey('owner-budget-purpose')));
    await _tap(tester,find.text('工作故障备选').last);
    await _tap(tester,find.byKey(_cap));
    await _reveal(tester,find.byKey(_save));
    expect(tester.widget<FilledButton>(find.byKey(_save)).onPressed,isNotNull);
    await _tap(tester,find.byKey(_save));
    expect(peer.posts.single,{
      'revision':0,'action':'grant','selection':{'provider':'deepseek-official','model':'deepseek-flash','reasoningEffort':'low'},
      'purpose':'work-fallback','maxCallsPerDay':5,'expiresInDays':7,'confirmProviderCap':true,
    });
    expect(peer.reads,2,reason:'confirmation comes from independent GET readback');
    expect(find.text('授权已保存并核实。'),findsOneWidget);
    expect(c.read(pendingModelProvider)?.toJson(),_savedDefault.toJson());
    expect(c.read(currentModelCatalogProvider)?.defaultSelection?.toJson(),_savedDefault.toJson());
    await _tap(tester,find.byKey(const ValueKey('owner-budget-revoke-grant-1')));
    await _tap(tester,find.text('取消'));
    expect(peer.posts,hasLength(1),reason:'cancel revoke is no-op');
    await _tap(tester,find.byKey(const ValueKey('owner-budget-revoke-grant-1')));
    await _tap(tester,find.byKey(const ValueKey('owner-budget-confirm-revoke')));
    expect(peer.posts.last,{'revision':1,'action':'revoke','grantId':'grant-1'});
    expect(peer.reads,3);
    expect(peer.grants.single['status'],'revoked');
    expect(peer.paths.where((p)=>p.startsWith('POST')).every((p)=>p=='POST $_path'),isTrue);
  });

  testWidgets('automatic work and growth scope explicitly includes natural reports, but fallback and manual Chat/Work remain separate', (tester) async {
    final peer=_BudgetPeer(),conn=_connection(peer);addTearDown(conn.client.close);
    await _open(tester,conn,Object());
    final meter=find.byKey(const ValueKey('owner-budget-meter-scope'));
    await _reveal(tester,meter);
    expect(tester.widget<Text>(meter).data,contains('不同档位分别授权、分别计次'));
    expect(tester.widget<Text>(meter).data,contains('手动 Chat/Work 不计入'));
    expect(find.textContaining('不是金额硬上限'),findsOneWidget);
    await _form(tester,check:false);
    final scope=find.byKey(const ValueKey('owner-budget-confirm-scope'));
    await _reveal(tester,scope);
    expect(tester.widget<Text>(scope).data,contains('自动工作执行及原 Chat 自然回报'));
    await _tap(tester,find.byKey(_cap));
    await _tap(tester,find.byKey(_save));
    await _tap(tester,find.byKey(_pick));
    // The sheet opens with the prior Flash route already selected.
    await _tap(tester,find.text('高'));
    await _tap(tester,find.text('保存'));
    await _reveal(tester,find.byKey(_cap));
    expect(tester.widget<CheckboxListTile>(find.byKey(_cap)).value,isFalse);
    await _tap(tester,find.byKey(_cap));
    await _tap(tester,find.byKey(_save));
    expect(peer.posts,hasLength(2));
    expect((peer.posts.first['selection'] as Map)['reasoningEffort'],'low');
    expect((peer.posts.last['selection'] as Map)['reasoningEffort'],'high');
    expect(peer.posts.every((p)=>p['purpose']=='work'&&p['maxCallsPerDay']==5),isTrue);
    final low=find.byKey(const ValueKey('owner-budget-revoke-grant-1'));
    final high=find.byKey(const ValueKey('owner-budget-revoke-grant-2'));
    for(final row in [low,high]){
      await _reveal(tester,row);
      final tile=tester.widget<ListTile>(find.ancestor(of:row,matching:find.byType(ListTile)).first);
      expect((tile.subtitle as Text).data,contains('原 Chat 自然回报'));
      expect((tile.subtitle as Text).data,contains('今日 0/5 次'));
    }
    await _tap(tester,find.byKey(const ValueKey('owner-budget-purpose')));
    await _tap(tester,find.text('自主成长后台').last);
    await _reveal(tester,scope);
    expect(tester.widget<Text>(scope).data,contains('后台成长执行及原 Chat 自然回报'));
    await _tap(tester,find.byKey(_cap));
    await _tap(tester,find.byKey(const ValueKey('owner-budget-purpose')));
    await _tap(tester,find.text('工作故障备选').last);
    await _reveal(tester,scope);
    expect(tester.widget<Text>(scope).data,contains('仅在工作失败后'));
    expect(tester.widget<Text>(scope).data,contains('不供原 Chat 回报调用'));
    await _reveal(tester,find.byKey(_cap));
    expect(tester.widget<CheckboxListTile>(find.byKey(_cap)).value,isFalse);
    expect(peer.posts,hasLength(2),reason:'purpose/draft disclosure never authorizes automatically');
  });

  testWidgets('quota fields and purpose changes reset confirmation; invalid calls cannot submit', (tester) async {
    final peer=_BudgetPeer(),conn=_connection(peer);addTearDown(conn.client.close);
    await _open(tester,conn,Object());
    await _form(tester);
    final field=find.byKey(const ValueKey('owner-budget-calls'));
    await _tap(tester,field);
    await tester.enterText(field,'101');await _settle(tester);
    await _reveal(tester,find.byKey(_cap));
    expect(tester.widget<CheckboxListTile>(find.byKey(_cap)).value,isFalse);
    await _tap(tester,find.byKey(_cap));
    await _reveal(tester,find.byKey(_save));
    expect(tester.widget<FilledButton>(find.byKey(_save)).onPressed,isNull);
    await tester.enterText(field,'12');await _settle(tester);
    await _reveal(tester,find.byKey(_cap));
    expect(tester.widget<CheckboxListTile>(find.byKey(_cap)).value,isFalse);
    expect(peer.posts,isEmpty);
  });

  for(final error in [404,503]) {
    testWidgets('old host $error explicitly unavailable without writes',(tester) async {
      final peer=_BudgetPeer()..error=error,conn=_connection(peer);addTearDown(conn.client.close);
      await _open(tester,conn,Object());
      expect(find.textContaining('不支持模型授权'),findsOneWidget);
      expect(find.byKey(_pick),findsNothing);
      expect(peer.posts,isEmpty);
    });
  }

  testWidgets('409 stale forces refresh and fresh confirmation, never retries automatically', (tester) async {
    final peer=_BudgetPeer()..conflict=true,conn=_connection(peer);addTearDown(conn.client.close);
    await _open(tester,conn,Object());
    await _form(tester);
    await _tap(tester,find.byKey(_save));
    expect(peer.posts,hasLength(1));
    expect(find.textContaining('其他会话更新'),findsOneWidget);
    await _reveal(tester,find.byKey(_save));
    expect(tester.widget<FilledButton>(find.byKey(_save)).onPressed,isNull);
    peer.conflict=false;
    await tester.fling(find.byType(Scrollable).first,const Offset(0,1800),2000);
    await _settle(tester);
    await _tap(tester,find.byKey(const ValueKey('owner-budget-refresh')));
    await _reveal(tester,find.byKey(_cap));
    expect(tester.widget<CheckboxListTile>(find.byKey(_cap)).value,isFalse);
    await _reveal(tester,find.byKey(_save));
    expect(tester.widget<FilledButton>(find.byKey(_save)).onPressed,isNull);
    expect(peer.posts,hasLength(1));
  });

  testWidgets('POST response alone never claims saved when independent GET cannot verify', (tester) async {
    final peer=_BudgetPeer()..missingReadback=true,conn=_connection(peer);addTearDown(conn.client.close);
    await _open(tester,conn,Object());
    await _form(tester);
    await _tap(tester,find.byKey(_save));
    expect(peer.posts,hasLength(1));expect(peer.reads,2);
    expect(find.textContaining('未能确认保存结果'),findsOneWidget);
    expect(find.text('授权已保存并核实。'),findsNothing);
    await _reveal(tester,find.byKey(_save));
    expect(tester.widget<FilledButton>(find.byKey(_save)).onPressed,isNull);
  });

  testWidgets('same-host generation/scope change clears draft and confirmation before any POST', (tester) async {
    final peer=_BudgetPeer(),conn=_connection(peer);addTearDown(conn.client.close);
    final c=await _open(tester,conn,Object());
    await _form(tester);
    c.updateOverrides([accountWalletBalanceProvider.overrideWithValue(null),..._overrides(conn,Object())]);
    await _settle(tester);
    await _reveal(tester,find.byKey(_cap));
    expect(tester.widget<CheckboxListTile>(find.byKey(_cap)).value,isFalse);
    await _reveal(tester,find.byKey(_save));
    expect(tester.widget<FilledButton>(find.byKey(_save)).onPressed,isNull);
    expect(peer.posts,isEmpty);
    expect(peer.reads,2);
  });

  testWidgets('actual same-client mux generation changes invalidate an admitted draft and stale response', (tester) async {
    final peer=_BudgetPeer()..holdPost=Completer<void>();
    final client=DshClient.withCarrier(_HttpMuxCarrier(hostModelConnection(peer)));
    addTearDown(client.close);
    await tester.runAsync(() async { await client.mux.ready(); });
    final conn=HostConnection(client:client,isLocal:true);
    final c=await _open(tester,conn,null);
    final generation=client.mux.generation,scope=c.read(modelSelectionScopeProvider);
    expect(generation,isNotNull);
    await _form(tester);
    await _tap(tester,find.byKey(_save));
    expect(peer.posts,hasLength(1));
    await tester.runAsync(() async { client.mux.reconnect(); await client.mux.ready(); });
    expect(client.mux.generation,isNot(same(generation)));
    await _settle(tester);
    expect(c.read(modelSelectionScopeProvider),isNot(same(scope)));
    peer.holdPost!.complete();await _settle(tester);
    expect(peer.posts,hasLength(1),reason:'no repeated authorization on a new generation');
    expect(find.text('授权已保存并核实。'),findsNothing,reason:'retired response is not a current success');
    await _reveal(tester,find.byKey(_cap));
    expect(tester.widget<CheckboxListTile>(find.byKey(_cap)).value,isFalse);
    expect(peer.reads,greaterThanOrEqualTo(2),reason:'new generation gets an independent ledger read');
  });

  testWidgets('host changes during confirmation or response never replay a grant on another host', (tester) async {
    final peer=_BudgetPeer()..holdPost=Completer<void>();
    final other=_BudgetPeer(),conn=_connection(peer),foreign=_connection(other);
    addTearDown(conn.client.close);addTearDown(foreign.client.close);
    final c=await _open(tester,conn,Object());
    await _form(tester);
    await _tap(tester,find.byKey(_save));
    expect(peer.posts,hasLength(1));
    c.read(activeHostProvider.notifier).select(const HostRef.ssh('other'));
    c.updateOverrides([accountWalletBalanceProvider.overrideWithValue(null),..._overrides(foreign,Object())]);
    await _settle(tester);
    peer.holdPost!.complete();await _settle(tester);
    expect(find.textContaining('宿主未连接或已切换'),findsOneWidget);
    expect(other.posts,isEmpty);
    expect(other.reads,0);
    expect(peer.reads,1,reason:'no stale readback or success after host changed');
  });
}
