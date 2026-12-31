import 'package:dsh_client/dsh_client.dart' show MediaItem;
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../media/video.dart';
import '../../state/artifact_files.dart';
import '../../state/artifacts.dart';
import '../../state/connection_state.dart';
import '../../state/hosts_state.dart';
import '../../state/notify_state.dart' show nativeChatSurfaceProvider;
import '../../state/sessions_state.dart';
import '../chat/widgets/artifact_card.dart';
import '../common/header_action.dart';
import '../companion/muse_tasks.dart';
import '../companion/muse_main_chat_api.dart';
import '../shell/home_header.dart';
import '../theme/app_icons.dart';
import 'space_api.dart';
import 'spaces_page.dart';

typedef LibraryFile = ({String session, Artifact file});

// Use the same Host generation as Spaces. Never subscribe to every chat just
// to populate a grid or infer downloadable paths from assistant markdown.
final librarySpacesProvider = FutureProvider.autoDispose((ref) => ref.watch(spacesApiProvider).list());
final libraryTasksProvider = FutureProvider.autoDispose((ref) async {
  ref.watch(spacesApiProvider);
  final connection = ref.watch(activeConnectionProvider).asData?.value;
  if (connection == null) throw StateError('offline');
  final tasks = await listOwnerMuseTasks(connection.client);
  return <LibraryFile>[
    for (final task in tasks)
      if (task.isTerminal && task.workSessionId != null && task.nativeTurn != null && task.nativeEndSeq != null)
        for (final item in task.deliverables) (session: task.workSessionId!, file: item.artifact),
  ];
});

// Opening the Library from Work or after a cold start must not depend on the
// main Chat widget having mounted. Never bind/create a session just to list it.
final libraryMainChatProvider = FutureProvider.autoDispose<String?>((ref) async {
  final host = ref.watch(activeHostProvider);
  ref.watch(spacesApiProvider);
  final connection = ref.watch(activeConnectionProvider).asData?.value;
  if (connection == null) return null;
  final surface = ref.watch(nativeChatSurfaceProvider);
  if (surface?.host == host && surface?.sessionId != null) return surface!.sessionId;
  final main = await MuseMainChatApi(connection.client).read();
  return main?.status == MuseMainChatStatus.bound ? main!.sessionId : null;
});

final libraryFilesProvider = Provider.autoDispose((ref) {
  final main = ref.watch(libraryMainChatProvider).asData?.value;
  final work = ref.watch(currentSessionProvider);
  // The same path may be delivered in several turns. Keep each turn bound to
  // its own evidence; within one turn prefer the authenticated task receipt.
  final files = <(String, int, String), LibraryFile>{};
  void add(LibraryFile entry) {
    files.putIfAbsent((entry.session, entry.file.turn, entry.file.path), () => entry);
  }

  if (ref.watch(activeConnectionProvider).asData?.value == null) return <LibraryFile>[];
  for (final item in ref.watch(libraryTasksProvider).asData?.value ?? const <LibraryFile>[]) {
    add(item);
  }
  for (final session in {main, work}.nonNulls) {
    for (final group in ref.watch(sessionArtifactsProvider(session)).reversed) {
      for (final file in group.files) {
        add((session: session, file: file.withImageSnapshot()));
      }
    }
  }
  return files.values.toList();
});

bool _media(Artifact file) => const {ArtifactKind.video, ArtifactKind.audio, ArtifactKind.image}.contains(file.kind);

class LibraryPage extends ConsumerStatefulWidget {
  const LibraryPage({super.key});
  @override
  ConsumerState<LibraryPage> createState() => _LibraryPageState();
}

class _LibraryPageState extends ConsumerState<LibraryPage> {
  bool media = false;

  void refresh() {
    ref.invalidate(librarySpacesProvider);
    ref.invalidate(libraryTasksProvider);
    ref.invalidate(libraryMainChatProvider);
    ref.invalidate(libraryFilesProvider);
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final host = ref.watch(spacesApiProvider);
    final spaces = ref.watch(librarySpacesProvider);
    final tasks = ref.watch(libraryTasksProvider);
    final main = ref.watch(libraryMainChatProvider);
    final rows = ref.watch(libraryFilesProvider).where((item) => _media(item.file) == media).toList();
    final active = spaces.asData?.value.where((space) => !space.archived).toList() ?? const <OwnerSpace>[];
    final busy = main.isLoading || tasks.isLoading || (!media && spaces.isLoading);
    final failed = main.hasError || tasks.hasError || (!media && spaces.hasError);
    final empty = rows.isEmpty && (media || active.isEmpty);
    String t(String zh, String en) => spText(context, zh, en);
    return Scaffold(
      body: HomeHeader(
        height: HomeHeader.measure(context, ref),
        child: WorkPetStage(
          sessionId: null,
          child: SafeArea(
            child: Column(
              children: [
                HomePetBar(
                  child: Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      HeaderAction(
                        icon: AppIcons.back,
                        tooltip: MaterialLocalizations.of(context).backButtonTooltip,
                        onTap: () => Navigator.pop(context),
                      ),
                      HeaderAction(icon: AppIcons.refresh, tooltip: t('刷新资料库', 'Refresh library'), onTap: refresh),
                    ],
                  ),
                ),
                Padding(
                  padding: const EdgeInsets.fromLTRB(16, 8, 16, 14),
                  child: Column(
                    children: [
                      Text(
                        t('资料库', 'Library'),
                        style: Theme.of(context).textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w700),
                      ),
                      const SizedBox(height: 14),
                      DecoratedBox(
                        decoration: BoxDecoration(
                          borderRadius: BorderRadius.circular(26),
                          border: Border.all(color: scheme.outlineVariant),
                        ),
                        child: Padding(
                          padding: const EdgeInsets.all(4),
                          child: Row(
                            children: [
                              for (final tab in [false, true])
                                Expanded(
                                  child: Semantics(
                                    selected: media == tab,
                                    button: true,
                                    child: Material(
                                      color: media == tab ? scheme.primary.withValues(alpha: .12) : Colors.transparent,
                                      borderRadius: BorderRadius.circular(24),
                                      clipBehavior: Clip.antiAlias,
                                      child: InkWell(
                                        onTap: () => setState(() => media = tab),
                                        child: Padding(
                                          padding: const EdgeInsets.symmetric(vertical: 10),
                                          child: Text(
                                            tab ? t('影音内容', 'Media') : t('文件', 'Files'),
                                            textAlign: TextAlign.center,
                                            style: TextStyle(
                                              fontWeight: FontWeight.w600,
                                              color: media == tab ? scheme.primary : scheme.onSurfaceVariant,
                                            ),
                                          ),
                                        ),
                                      ),
                                    ),
                                  ),
                                ),
                            ],
                          ),
                        ),
                      ),
                    ],
                  ),
                ),
                if (busy) const LinearProgressIndicator(minHeight: 2),
                if (failed)
                  TextButton.icon(
                    onPressed: refresh,
                    icon: const Icon(AppIcons.refresh, size: 16),
                    label: Text(
                      main.hasError
                          ? t('部分资料未加载，重试', 'Retry unavailable library sources')
                          : tasks.hasError && !media && spaces.hasError
                          ? t('任务和空间加载失败，重试', 'Retry tasks and spaces')
                          : tasks.hasError
                          ? t('任务文件加载失败，重试', 'Retry task files')
                          : t('空间加载失败，重试', 'Retry spaces'),
                    ),
                  ),
                Expanded(
                  child: KeyedSubtree(
                    key: ObjectKey(host),
                    child: empty
                        ? Center(
                            child: busy || failed
                                ? const SizedBox.shrink()
                                : Text(media ? t('暂无影音内容', 'No media yet') : t('暂无文件或空间', 'No files or spaces yet')),
                          )
                        : media
                        ? GridView.builder(
                            key: const PageStorageKey('library-media'),
                            padding: const EdgeInsets.fromLTRB(14, 0, 14, 24),
                            gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(
                              crossAxisCount: 3,
                              mainAxisSpacing: 3,
                              crossAxisSpacing: 3,
                            ),
                            itemCount: rows.length,
                            itemBuilder: (_, i) => _tile(rows[i], cover: _Cover(entry: rows[i])),
                          )
                        : ListView.builder(
                            key: const PageStorageKey('library-files'),
                            padding: const EdgeInsets.only(bottom: 24),
                            itemCount: active.length + rows.length,
                            itemBuilder: (context, i) {
                              if (i >= active.length) return _tile(rows[i - active.length]);
                              final space = active[i];
                              return ListTile(
                                leading: CircleAvatar(
                                  backgroundColor: scheme.primary.withValues(alpha: .1),
                                  child: Icon(AppIcons.workspaceGroup, color: scheme.primary, size: 21),
                                ),
                                title: Text(space.title, maxLines: 1, overflow: TextOverflow.ellipsis),
                                subtitle: Text(t('空间', 'Space')),
                                trailing: const Icon(Icons.chevron_right_rounded),
                                onTap: () => openOwnerSpaces(context, spaceId: space.id),
                              );
                            },
                          ),
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }

  Widget _tile(LibraryFile entry, {Widget? cover}) => ArtifactTile(
    key: ValueKey((entry.session, entry.file.path, entry.file.turn, entry.file.presentedSha256)),
    sessionId: entry.session,
    artifact: entry.file,
    scoped: true,
    cover: cover,
  );
}

// Verified deliveries must pass the same length/digest check as a full open.
final _verifiedCover = FutureProvider.autoDispose.family<ImageProvider, LibraryFile>((ref, entry) async {
  final file = await ref.watch(artifactFilesProvider).materialize(entry.session, entry.file, maxBytes: 8 * 1024 * 1024);
  return MemoryImage(await file.readAsBytes());
});

final _poster = FutureProvider.autoDispose.family<ImageProvider?, (String, String)>((ref, key) {
  final (session, path) = key;
  return mediaVideoThumbnail(
    ref.watch(artifactFilesProvider),
    ref.watch(mediaVideoChannelProvider),
    session,
    MediaItem(path: path),
  );
});

class _Cover extends ConsumerWidget {
  const _Cover({required this.entry});
  final LibraryFile entry;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final file = entry.file;
    final audio = file.kind == ArtifactKind.audio;
    final video = file.kind == ArtifactKind.video;
    final fallback = ColoredBox(
      color: const Color(0xff1c1d24),
      child: Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(
              audio
                  ? Icons.graphic_eq_rounded
                  : video
                  ? Icons.play_circle_outline
                  : Icons.image_outlined,
              color: audio ? const Color(0xffff777b) : Colors.white,
              size: 28,
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(6, 6, 6, 0),
              child: Text(
                file.name,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: const TextStyle(color: Colors.white70, fontSize: 11),
              ),
            ),
          ],
        ),
      ),
    );
    if (audio) return fallback;
    if (video) {
      // Never substitute a path-only poster for a verified, versioned task file.
      if (file.presentedBytes != null) return fallback;
      final poster = ref.watch(_poster((entry.session, file.path))).asData?.value;
      if (poster == null) return fallback;
      return Stack(
        fit: StackFit.expand,
        children: [
          Image(image: poster, fit: BoxFit.cover, errorBuilder: (_, _, _) => fallback),
          const Center(child: Icon(Icons.play_circle_fill_rounded, color: Colors.white, size: 32)),
        ],
      );
    }
    final image = file.presentedBytes != null
        ? ref.watch(_verifiedCover(entry)).asData?.value
        : ref.watch(turnArtifactThumbnailProvider((entry.session, file.path, file.turn))).asData?.value;
    if (image == null) return fallback;
    return Image(image: ResizeImage(image, width: 360), fit: BoxFit.cover, errorBuilder: (_, _, _) => fallback);
  }
}
