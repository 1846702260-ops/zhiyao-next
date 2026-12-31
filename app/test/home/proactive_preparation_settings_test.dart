import 'dart:async';
import 'dart:convert';

import 'package:dsh_app/state/balance_state.dart';
import 'package:dsh_app/state/connection_state.dart';
import 'package:dsh_app/state/hosts_state.dart';
import 'package:dsh_app/state/models_state.dart';
import 'package:dsh_app/state/read_list_cache.dart';
import 'package:dsh_app/state/read_list_identity.dart';
import 'package:dsh_app/ui/home/feed_settings.dart';
import 'package:dsh_app/zy_life/zy_life_api.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_riverpod/misc.dart' show Override;
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../chat/support/harness.dart';
import '../support/companion_notes_peer.dart';

const _path = '/dsh-go/v1/zy/schedule';
const _switchKey = ValueKey('settings-proactive-preparation-enabled');
const _saveKey = ValueKey('growth-settings-save');
const _ideasKey = ValueKey('settings-ideas-enabled');
const _model = ModelSelection(provider: 'deepseek-official', model: 'deepseek-v4-pro', reasoningEffort: 'high');

/// Same HTTP envelope and setting-specific CAS as the native host. No model
/// calls or external requests; the widget uses real ZyLifeApi/DshConnection.
class _PreparationPeer extends HostModelRoute {
  bool supported = true, badVersion = false, stopped = false, conflict = false;
  bool enabled = false, readbackMismatch = false;
  int version = 0, reads = 0, errorStatus = 0;
  Completer<void>? holdPut;
  final puts = <Map<String, Object?>>[];
  final methods = <String>[];

  Map<String, Object?> snapshot({bool readback = false}) => {
    'mode': 'off', 'enabled': false, 'emergencyStopped': stopped,
    'timeWindow': {'startHour': 8, 'endHour': 23},
    'budget': {'maxModelUnitsPerDay': 8, 'maxRunsPerDay': 6, 'maxItemsPerRun': 5},
    'custom': {'intervalMinutes': 120},
    'approvals': {'paidModel': false, 'unknownCost': false, 'unattendedRun': false},
    'growthModelSelection': _model.toJson(),
    'growthModelStatus': {'available': true, 'costClass': 'unknown'},
    'ideas': {'enabled': false, 'refreshMinutes': 360},
    'goals': {'enabled': false},
    if (supported) 'proactivePreparation': {
      'enabled': readback && readbackMismatch && puts.isNotEmpty ? !enabled : enabled,
      'version': badVersion ? 'unknown' : readback && readbackMismatch && puts.isNotEmpty ? version - 1 : version,
    },
  };

  ({int status, String contentType, Stream<List<int>> body}) _json(Object value, {int status = 200, Completer<void>? hold}) {
    final bytes = utf8.encode(jsonEncode(value));
    return (status: status, contentType: 'application/json',
      body: hold == null ? Stream.value(bytes) : Stream.fromFuture(hold.future.then((_) => bytes)));
  }

  @override
  ({int status, String contentType, Stream<List<int>> body}) answerUri(String method, Uri uri, MemoryRow? body) {
    if (uri.path != _path) return super.answerUri(method, uri, body);
    methods.add(method);
    if (method == 'GET') {
      reads++;
      return _json({'v': 1, 'schedule': snapshot(readback: true)});
    }
    if (method == 'PUT' && body != null) {
      puts.add(Map.of(body));
      if (errorStatus != 0) return _json({'v': 1, 'error': {'code': 'zy/conflict', 'message': 'fixture error'}}, status: errorStatus);
      final setting = body['proactivePreparation'];
      if (setting is Map) {
        if (!supported || conflict || setting['expectedVersion'] != version) {
          return _json({'v': 1, 'error': {'code': 'zy/conflict', 'message': 'setting changed'}}, status: 409);
        }
        enabled = setting['enabled'] as bool;
        version++;
      }
      return _json({'v': 1, 'schedule': snapshot()}, hold: holdPut);
    }
    return _json({'v': 1}, status: 400);
  }
}

HostConnection _connection(_PreparationPeer peer) => HostConnection(client: DshClient(hostModelConnection(peer)), isLocal: true);
List<Override> _overrides(HostConnection conn, Object scope) => [
  activeConnectionProvider.overrideWithValue(AsyncData(conn)),
  readListLiveConnectionProvider.overrideWithValue(conn),
  modelCatalogProvider.overrideWith((ref) async => testCatalog),
  modelListViewProvider.overrideWithValue(ReadListView(value: testCatalog)),
  modelSelectionScopeProvider.overrideWithValue(scope),
];

Future<void> _settle(WidgetTester tester) async {
  await pumpFrames(tester, 8);
  await tester.pump(const Duration(milliseconds: 300));
  await pumpFrames(tester, 5);
}

Future<ProviderContainer> _open(WidgetTester tester, HostConnection conn, Object scope) async {
  usePhoneView(tester);
  await tester.pumpWidget(testApp(FeedSettings(api: ZyLifeApi(conn.client)), overrides: _overrides(conn, scope)));
  await _settle(tester);
  return ProviderScope.containerOf(tester.element(find.byType(FeedSettings)));
}

Future<void> _reveal(WidgetTester tester, Finder finder) async {
  if (finder.evaluate().isEmpty) {
    final scroll = find.byType(Scrollable).first;
    final state = tester.state<ScrollableState>(scroll);
    state.position.jumpTo(state.position.minScrollExtent);
    await _settle(tester);
    await tester.scrollUntilVisible(finder, 180, scrollable: scroll);
  }
  await tester.ensureVisible(finder);
  await _settle(tester);
}

Future<void> _tap(WidgetTester tester, Finder finder) async {
  await _reveal(tester, finder);
  await tester.tap(finder);
  await _settle(tester);
}
Future<SwitchListTile> _prep(WidgetTester tester) async {
  final finder = find.byKey(_switchKey);
  await _reveal(tester, finder);
  return tester.widget<SwitchListTile>(finder);
}
Finder _toggle() => find.descendant(of: find.byKey(_switchKey), matching: find.byType(Switch));

void main() {
  setUp(() => SharedPreferences.setMockInitialValues({}));
  setUpAll(loadTestFonts);

  testWidgets('off by default; only explicit preparation toggle updates its own version and independently reads back, preserving other drafts', (tester) async {
    final peer = _PreparationPeer(), conn = _connection(peer); addTearDown(conn.client.close);
    final container = await _open(tester, conn, Object());
    final initial = await _prep(tester);
    expect(initial.value, isFalse);
    expect(initial.onChanged, isNotNull);
    expect((initial.subtitle as Text).data, contains('每天最多 1 项'));
    expect((initial.subtitle as Text).data, contains('不会直接安装或执行'));
    expect((initial.subtitle as Text).data, contains('不会自动开启总调度'));
    expect(peer.puts, isEmpty);
    // A separate unsaved Idea preference must remain local when preparation is saved.
    await _tap(tester,find.descendant(of: find.byKey(_ideasKey), matching: find.byType(Switch)));
    expect(peer.puts, isEmpty);
    await _prep(tester);
    await _tap(tester,_toggle());
    expect(peer.puts.single, {'proactivePreparation': {'enabled': true, 'expectedVersion': 0}});
    expect(peer.methods, ['GET', 'PUT', 'GET']);
    expect((await _prep(tester)).value, isTrue);
    expect(peer.enabled, isTrue);
    expect(peer.version, 1);
    expect(peer.snapshot()['mode'], 'off');
    expect(peer.snapshot()['growthModelSelection'], _model.toJson());
    expect(peer.snapshot()['approvals'], {'paidModel': false, 'unknownCost': false, 'unattendedRun': false});
    expect(container.read(currentModelCatalogProvider)?.defaultSelection?.toJson(),_model.toJson());
    await _reveal(tester,find.byKey(_ideasKey));
    expect(tester.widget<SwitchListTile>(find.byKey(_ideasKey)).value,isTrue);
    // Existing save must not get a new preparation patch from this page.
    await _prep(tester);
    await _tap(tester,_toggle());
    expect(peer.puts.last,{'proactivePreparation':{'enabled':false,'expectedVersion':1}});
    expect((await _prep(tester)).value,isFalse);
    expect(peer.enabled,isFalse);
    expect(peer.version,2);
    expect(peer.methods,['GET','PUT','GET','PUT','GET']);
    await _tap(tester,find.byKey(_saveKey));
    expect(peer.puts.last.containsKey('proactivePreparation'),isFalse);
    expect(peer.puts.last['ideas'],{'enabled':true,'refreshMinutes':360});
  });

  for(final malformed in [false,true]) {
    testWidgets('unsupported or malformed host setting $malformed stays explicitly unavailable and unwritable', (tester) async {
      final peer=_PreparationPeer()..supported=malformed..badVersion=malformed;
      final conn=_connection(peer);addTearDown(conn.client.close);
      await _open(tester,conn,Object());
      final tile=await _prep(tester);
      expect(tile.value,isFalse);
      expect(tile.onChanged,isNull);
      expect((tile.subtitle as Text).data,contains('暂不可用'));
      expect(peer.puts,isEmpty);
      await _tap(tester,find.byKey(_saveKey));
      expect(peer.puts.last.containsKey('proactivePreparation'),isFalse);
    });
  }

  for(final status in [409,503]) {
    testWidgets('error $status cannot claim success or automatically replay; explicit refresh enables fresh CAS', (tester) async {
      final peer=_PreparationPeer()..errorStatus=status;
      final conn=_connection(peer);addTearDown(conn.client.close);
      await _open(tester,conn,Object());
      await _prep(tester);
      await _tap(tester,_toggle());
      expect(peer.puts,hasLength(1));
      final tile=await _prep(tester);
      expect(tile.value,isFalse);
      expect(tile.onChanged,isNull);
      expect((tile.subtitle as Text).data,contains('当前保存结果待确认'));
      expect(find.textContaining('已开启并核实'),findsNothing);
      await tester.pump(const Duration(seconds:2));
      expect(peer.puts,hasLength(1));
      peer.errorStatus=0;
      peer.version=9;
      await tester.tap(find.byTooltip('刷新状态'));
      await _settle(tester);
      expect((await _prep(tester)).onChanged,isNotNull);
      await _tap(tester,_toggle());
      expect(peer.puts.last,{'proactivePreparation':{'enabled':true,'expectedVersion':9}});
      expect((await _prep(tester)).value,isTrue);
    });
  }

  testWidgets('PUT success with different independent GET is unconfirmed, not optimistic success', (tester) async {
    final peer=_PreparationPeer()..readbackMismatch=true;
    final conn=_connection(peer);addTearDown(conn.client.close);
    await _open(tester,conn,Object());
    await _prep(tester);await _tap(tester,_toggle());
    expect(peer.methods,['GET','PUT','GET']);
    expect(peer.enabled,isTrue);
    final displayed=await _prep(tester);
    expect(displayed.value,isFalse);
    expect(displayed.onChanged,isNull);
    expect((displayed.subtitle as Text).data,contains('待确认'));
    expect(find.textContaining('已开启并核实'),findsNothing);
  });

  testWidgets('emergency stop keeps enabling disabled but permits explicit owner revocation', (tester) async {
    final peer=_PreparationPeer()..stopped=true..enabled=true;
    final conn=_connection(peer);addTearDown(conn.client.close);
    await _open(tester,conn,Object());
    expect((await _prep(tester)).onChanged,isNotNull);
    await _tap(tester,_toggle());
    final tile=await _prep(tester);
    expect(tile.value,isFalse);
    expect(tile.onChanged,isNull);
    expect(peer.puts.single,{'proactivePreparation':{'enabled':false,'expectedVersion':0}});
    expect(peer.stopped,isTrue);
  });

  testWidgets('stale host or connection scope retires in-flight response without reading/writing new host', (tester) async {
    final peer=_PreparationPeer()..holdPut=Completer<void>();
    final other=_PreparationPeer(),conn=_connection(peer),foreign=_connection(other);
    addTearDown(conn.client.close);addTearDown(foreign.client.close);
    final container=await _open(tester,conn,Object());
    await _prep(tester);
    await _tap(tester,_toggle());
    expect(peer.puts,hasLength(1));
    container.read(activeHostProvider.notifier).select(const HostRef.ssh('other'));
    container.updateOverrides([accountWalletBalanceProvider.overrideWithValue(null),..._overrides(foreign,Object())]);
    await _settle(tester);
    peer.holdPut!.complete();
    await _settle(tester);
    expect(peer.methods,['GET','PUT']);
    expect(other.methods,isEmpty);
    expect((await _prep(tester)).onChanged,isNull);
    expect(find.textContaining('已开启并核实'),findsNothing);
  });
}
