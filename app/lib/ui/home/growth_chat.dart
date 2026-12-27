import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../state/work_session_source_state.dart';
import '../../state/connection_state.dart';
import '../../state/hosts_state.dart';
import '../../zy_life/zy_life_api.dart';
import '../companion/muse_chat_session.dart';

Future<({String host, String chatId, bool Function() current})> growthChat(WidgetRef ref) async {
  final host = workSessionHostKey(ref.read(activeHostProvider));
  final connection = ref.read(activeConnectionProvider).asData?.value;
  if (connection == null) throw const ZyLifeException('zy/offline', '请先连接宿主');
  bool current() =>
      ref.context.mounted &&
      identical(connection, ref.read(activeConnectionProvider).asData?.value) &&
      host == workSessionHostKey(ref.read(activeHostProvider));
  final chatId = await ensureMuseChatSession(
    connection.client,
    storageKey: 'muse.chat.session.v1.$host',
    current: current,
    preserveSaved: true,
  );
  if (!current()) throw const ZyLifeException('zy/recovery', '宿主已切换');
  return (host: host, chatId: chatId, current: current);
}
