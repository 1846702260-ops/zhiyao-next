import 'package:dsh_app/state/artifacts.dart';
import 'package:dsh_app/ui/companion/muse_deliverables.dart';
import 'package:dsh_app/ui/companion/muse_tasks.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  final now = DateTime.utc(2026);
  Map<String,Object> file(String path,int index) => {
    'source':'native-present','readback':'verified','path':path,
    'turn':2,'endSeq':13,'seq':11,'index':index,'bytes':10,
    'sha256':'a'*64,'callId':'native-call',
  };
  test('exact Work file proof rejects malformed and stale/escape paths', () {
    final refs = MuseDeliveredFile.parse([
      file('out/one.png',0), file('out/one.png',0), file('../private',1),
      file('/etc/passwd',2), file('file:///secret',3), file('.zysurface',4),
      {...file('out/stale.png',5),'turn':1},
      {...file('out/new.png',6),'readback':'unknown'},
    ],2,13);
    expect(refs.map((x)=>x.path), ['out/one.png']);
    expect(MuseDeliveredFile.parse([file('out/one.png',0)],2,14), isEmpty);
  });
  test('direct native present exact turn, old reply does not attach to newer message', () {
    final items = <ChatItem>[
      UserChatItem(seq:2,time:now,text:'one',images:const [],files:const [],messageId:'owner1'),
      AssistantChatItem(id:'a4',seq:4,text:'old',reasoning:''),
      UserChatItem(seq:7,time:now,text:'two',images:const [],files:const [],messageId:'owner2'),
      AssistantChatItem(id:'a9',seq:9,text:'new',reasoning:''),
    ];
    final groups = museDeliveryGroups(chatId:'chat',items:items,
      turns:[TurnTrace(turn:1,startSeq:1,start:now,endSeq:6,end:now,spans:[])],
      direct:[const TurnArtifacts(turn:1,endSeq:6,files:[
        Artifact(path:'one.png',origin:ArtifactOrigin.delivered,turn:1,seq:5),
        Artifact(path:'internal.txt',origin:ArtifactOrigin.written,turn:1),
      ])], tasks:[], visible:{'u:owner1','a:a4','u:owner2','a:a9'});
    expect(groups.keys,['a:a4']);
    expect(groups['a:a4']!.single.group.files.single.path,'one.png');
  });
  test('independent work manifests share exact natural reply; no last message pollution', (){
    final refs = MuseDeliveredFile.parse([file('out/one.png',0)],2,13);
    MuseTask task(String id, String chat, String work, int seq) => MuseTask(
      taskId:id,requestId:'r$id',chatSessionId:chat,goal:'fixture',status:MuseTaskStatus.completed,
      workSessionId:work,nativeTurn:2,nativeEndSeq:13,deliverableReplySeq:seq,deliverables:refs,
    );
    final result = museDeliveryGroups(chatId:'chat',
      items:[const AssistantChatItem(id:'a20',seq:20,text:'result',reasoning:''),const AssistantChatItem(id:'a30',seq:30,text:'new',reasoning:'')],
      turns:[], direct:[],tasks:[task('T1','chat','w1',20),task('T2','chat','w2',20),
        task('old','chat','w3',3),task('foreign','other','w4',20)],
      visible:{'a:a20','a:a30'});
    expect(result.keys,['a:a20']);
    expect(result['a:a20']!.map((x)=>x.session), ['w1','w2']);
  });
  test('durable model delivery from deep history uses exact natural message seq', () {
    final e=SessionLogEvent.fromJson({'seq':40,'time':now.millisecondsSinceEpoch,
      'type':'plugin:dsh-go-bridge/task-receipt','data':{
        'taskId':'muse-old','requestId':'native-request','chatSessionId':'chat',
        'reviewId':'rcpt-muse-old','reviewMode':'model','originChatMessageId':'owner1',
        'nativeTurn':2,'nativeEndSeq':13,'deliverableReplySeq':20,
        'resultRef':{'workSessionId':'older-worker','link':'dsh-work://session/older-worker'},
        'deliverables':[file('out/one.png',0)],
      }});
    final rows=<ChatItem>[
      UserChatItem(seq:1,time:now,text:'request',images:const [],files:const [],messageId:'owner1'),
      const AssistantChatItem(id:'a20',seq:20,text:'actual delivery',reasoning:''),
      const AssistantChatItem(id:'a41',seq:41,text:'unrelated',reasoning:''),
    ];
    final result=museDeliveryGroups(chatId:'chat',items:rows,turns:[],direct:[],
      tasks:[],events:[e],visible:{'u:owner1','a:a20','a:a41'});
    expect(result.keys,['a:a20']); expect(result['a:a20']!.single.group.files.single.path,'out/one.png');
  });

}
