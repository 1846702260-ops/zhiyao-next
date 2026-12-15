import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:http/http.dart' as http;

import '../companion/hermes_endpoint.dart';
import '../secrets/secure_storage.dart';

final hermesClientProvider = Provider<http.Client Function()>((_) => http.Client.new);
final hermesStorageProvider = Provider<AppSecureStorage>((_) => const AppSecureStorage());
final hermesProvider = AsyncNotifierProvider<HermesSettings, HermesEndpoint?>(
  HermesSettings.new,
  retry: (_, _) => null,
);

class HermesSettings extends AsyncNotifier<HermesEndpoint?> {
  static const key = 'zhiyao.chat.hermes.v1';

  @override
  Future<HermesEndpoint?> build() async {
    try {
      final raw = await ref.watch(hermesStorageProvider).read(key: key);
      return raw == null ? null : HermesEndpoint.decode(raw);
    } on Object {
      // Never route to the old backend on an unreadable vault.
      throw HermesFailure.storage;
    }
  }

  Future<void> save(HermesEndpoint? endpoint) async {
    if (state.isLoading) throw HermesFailure.storage;
    final storage = ref.read(hermesStorageProvider);
    state = const AsyncLoading();
    try {
      if (endpoint == null) {
        await storage.delete(key: key);
      } else {
        await storage.write(key: key, value: endpoint.encode());
      }
      state = AsyncData(endpoint);
    } on Object {
      state = AsyncError(HermesFailure.storage, StackTrace.current);
      throw HermesFailure.storage;
    }
  }
}

// Only the chat page can read or change this temporary preference. Changing the
// Hermes credentials (even for the same origin) resets it to server default.
final hermesChatModelProvider = NotifierProvider<HermesChatModel, String?>(HermesChatModel.new);

class HermesChatModel extends Notifier<String?> {
  @override
  String? build() {
    ref.watch(hermesProvider);
    return null;
  }

  void select(HermesEndpoint endpoint, String? value) {
    final current = ref.read(hermesProvider);
    if (current.hasValue && !current.isLoading && !current.hasError && identical(current.value, endpoint)) {
      state = value;
    }
  }
}
