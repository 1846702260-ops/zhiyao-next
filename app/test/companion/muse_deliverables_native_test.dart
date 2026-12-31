// Opt-in REAL isolated host; no model API, no production connection.
import 'dart:convert';
import 'dart:io';
import 'dart:ui' as ui;
import 'package:crypto/crypto.dart';
import 'package:dsh_app/pets/pet_overlay_bridge.dart';
import 'package:dsh_app/pets/pet_mood.dart';
import 'package:dsh_app/pets/pet_page_pet.dart';
import 'package:dsh_app/pets/pet_signals.dart';
import 'package:dsh_app/state/artifacts.dart';
import 'package:dsh_app/state/artifact_files.dart';
import 'package:dsh_app/state/connection_state.dart';
import 'package:dsh_app/state/sessions_state.dart';
import 'package:dsh_app/state/settings_state.dart';
import 'package:dsh_app/ui/chat/artifact_preview.dart';
import 'package:dsh_app/ui/spaces/library_page.dart';
import 'package:dsh_app/ui/chat/widgets/artifact_card.dart';
import 'package:dsh_app/ui/companion/muse_chat.dart';
import 'package:dsh_app/ui/companion/muse_main_chat_api.dart';
import 'package:dsh_app/ui/companion/muse_models.dart';
import 'package:dsh_app/ui/companion/companion_home_page.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import '../../../tooling/companion/offline_http.dart';
import '../chat/support/harness.dart';

class _NativeBinding extends LiveTestWidgetsFlutterBinding {
  @override
  bool get overrideHttpClient => false;
}
Future<void> _wait(WidgetTester t,bool Function() ready,String label) async {
  final deadline=DateTime.now().add(const Duration(seconds:45));
  while (DateTime.now().isBefore(deadline)) {
    await t.pump(const Duration(milliseconds:100));
    if (ready()) return;
    await Future<void>.delayed(const Duration(milliseconds:60));
  }
  fail('Timed out: $label');
}

void main(){
  final enabled=Platform.environment['ZY_B29_FILE_TEST_LAUNCH_URL']!=null;
  if(enabled){_NativeBinding();setUpAll(loadTestFonts);}
  testWidgets('B29 authentic Chat/Work present files, native retrieval and visible preview recover',
    (t) async {
    final env=Platform.environment;
    final launch=Uri.parse(env['ZY_B29_FILE_TEST_LAUNCH_URL']!);
    expect(launch.host,'127.0.0.1');
    final expected=(jsonDecode(env['ZY_B29_FILE_TEST_MANIFEST']!) as List).cast<Map>();
    expect(expected.length,greaterThanOrEqualTo(2));
    final chat=env['ZY_B29_FILE_TEST_CHAT_ID']!;
    final old=HttpOverrides.current; HttpOverrides.global=CompanionOfflineHttpOverrides();
    SharedPreferences.setMockInitialValues({'pet.pack':'none'});
    await t.binding.setSurfaceSize(const Size(390,844));
    final cache=await Directory.systemTemp.createTemp('a1-native-files-');
    final capture=GlobalKey();
    final action=ValueNotifier((CompanionDrawerAction.newChat,0));
    var client=await DshClient.connect(launchUrl:launch.toString());
    Widget page(DshClient c, {bool library=false}){
      // Native remote file transport, never an Android filesystem mock.
      final host=HostConnection(client:c,isLocal:false);
      return RepaintBoundary(key:capture,child:testApp(Scaffold(
        body:library ? const LibraryPage() : MuseChat(onOpenLeft:(){},onOpenRight:(){},drawerAction:action),
      ),overrides:[
        activeConnectionProvider.overrideWithValue(AsyncData(host)),
        settingsProvider.overrideWith(()=>TestSettings(const AppSettings(loaded:true))),
        petOverlayBridgeProvider.overrideWith((ref){}),
        petSignalsProvider.overrideWith((ref)=>PetSignals(lastInteraction:DateTime.now())),
        petPagePackProvider(petPageChat).overrideWithValue(null),
        currentSessionProvider.overrideWith(()=>FixedSession(null)),
        artifactFilesProvider.overrideWithValue(ArtifactFiles(connection:host,channel:const FilesChannel(),cacheRoot:()async=>cache)),
      ]));
    }
    Iterable<ArtifactTile> tiles()=>find.byType(ArtifactTile).evaluate().map((e)=>e.widget as ArtifactTile);
    bool has(Map x)=>tiles().any((w)=>w.sessionId==x['sessionId']&&w.artifact.name==x['name']);
    Future<void> bringIntoView(Map x) async {
      final deadline=DateTime.now().add(const Duration(seconds:45));
      double offset=0;
      while(DateTime.now().isBefore(deadline)) {
        await t.pump(const Duration(milliseconds:100));
        if(has(x)) return;
        final scrolls=find.byType(Scrollable).evaluate()
          .map((e)=>(e as StatefulElement).state).whereType<ScrollableState>()
          .where((s)=> s.position.hasContentDimensions && s.position.axisDirection==AxisDirection.up);
        if(scrolls.isNotEmpty) {
          final pos=scrolls.first.position;
          offset=offset>=pos.maxScrollExtent ? 0 : (offset+280).clamp(0.0,pos.maxScrollExtent).toDouble();
          pos.jumpTo(offset);
        }
        await Future<void>.delayed(const Duration(milliseconds:100));
      }
      fail('Missing authentic file entry: ${x['name']}');
    }
    Future<void> showFiles() async{
      await t.pumpWidget(page(client));
      await _wait(t,()=>tiles().isNotEmpty,'actual native file in Chronological Chat');
      for(final x in expected){
        await bringIntoView(x);
        final got=tiles().where((w)=>w.sessionId==x['sessionId']&&w.artifact.name==x['name']);
        expect(got,hasLength(1),reason:'Native file must not duplicate or attach another session');
        final a=got.single;
        final chunks=<int>[];
        await client.readFile(a.sessionId,a.artifact.path,maxBytes:2*1024*1024,onChunk:(c)async{chunks.addAll(c);});
        expect(chunks,isNotEmpty);
        if(x['sha256'] is String) expect(sha256.convert(chunks).toString(),x['sha256']);
      }
    }
    try{
      final main=MuseMainChatApi(client), pointer=await main.read();
      expect(pointer,isNotNull);
      if(pointer!.status!=MuseMainChatStatus.bound){expect((await main.bind(pointer,chat)).sessionId,chat);}
      else{expect(pointer.sessionId,chat);}
      await showFiles();
      final png=expected.firstWhere((x)=>(x['name'] as String).toLowerCase().endsWith('.png'));
      await bringIntoView(png);
      final tile=find.byWidgetPredicate((w)=>w is ArtifactTile&&w.sessionId==png['sessionId']&&w.artifact.name==png['name']);
      await t.ensureVisible(tile);await t.pump();await t.tap(tile);
      await _wait(t,()=>find.byType(ArtifactPreviewPage).evaluate().isNotEmpty,'opened actual image preview');
      await _wait(t,()=>find.descendant(of:find.byType(ArtifactPreviewPage),matching:find.byType(RawImage)).evaluate()
        .any((e)=>(e.widget as RawImage).image!=null),'decoded actual native PNG');
      if(env['ZY_B29_FILE_SCREENSHOT_DIR'] case final dir?){
        final box=t.renderObject<RenderRepaintBoundary>(find.byKey(capture));
        final image=await box.toImage(); final bytes=await image.toByteData(format:ui.ImageByteFormat.png);
        Directory(dir).createSync(recursive:true);
        File('$dir/chat-native-file.png').writeAsBytesSync(bytes!.buffer.asUint8List());image.dispose();
      }
      debugPrint('B29 PASS native present links and actual Flutter decoded PNG from same authenticated host');
      // Completely detach UI and native transport; reconstruct Chat from the
      // actual host transcript. No sending a message to force the restore.
      await t.pumpWidget(const SizedBox());await t.pump();await client.close();
      client=await DshClient.connect(launchUrl:launch.toString());
      await showFiles();
      debugPrint('B29 PASS full Chat remount + native reconnect recovers the same real files without duplicates');
      // No visible Chat, local Work selection, or saved list. The Library must
      // read the authenticated main pointer and the host's native task index.
      await t.pumpWidget(const SizedBox()); await t.pump();
      await t.pumpWidget(page(client,library:true));
      final fileRows=expected.where((x)=>(x['name'] as String).endsWith('.html'));
      await _wait(t,()=>fileRows.every(has),'cold Library restores direct and delegated files');
      final mediaTab=find.byWidgetPredicate((w)=>w is Text && ['影音内容','Media'].contains(w.data));
      await t.tap(mediaTab); await t.pump();
      final mediaRows=expected.where((x)=>!(x['name'] as String).endsWith('.html'));
      await _wait(t,()=>mediaRows.every(has),'real image/video deliveries visible in media grid');
      expect(fileRows.any(has),isFalse);
      debugPrint('PASS cold Library reads direct Chat and delegated Work artifacts, separates files and media');
      final policyRoute='/dsh-go/v1/owner-policy';
      final before=await client.connection.get(policyRoute);
      expect(before.statusCode,200);
      final prior=jsonDecode(utf8.decode(before.body)) as Map;
      expect(prior['chatAutoReasoning'],isA<bool>());
      final keys=['revision','mode','rules','disabled','sites'];
      final auto=await client.connection.postJson(policyRoute,{
        for(final k in keys)k:prior[k],
        'chatAutoReasoning':true,
      });
      expect(auto.statusCode,200);
      await pinMuseManualEffort(client,
        const ModelSelection(provider:'synthetic',model:'synthetic',reasoningEffort:'high'),()=>true);
      final pinned=jsonDecode(utf8.decode((await client.connection.get(policyRoute)).body)) as Map;
      expect(pinned['chatAutoReasoning'],isFalse);
      for(final k in keys.where((k)=>k!='revision')){expect(pinned[k],prior[k]);}
      debugPrint('B29 PASS actual client manual effort selection closes auto via owner CAS without changing other fields');
    } finally {
      await t.pumpWidget(const SizedBox()); await t.pump();
      await client.close();action.dispose();HttpOverrides.global=old;
      await t.binding.setSurfaceSize(null);
      await cache.delete(recursive:true);
    }
  },skip:!enabled);
}
