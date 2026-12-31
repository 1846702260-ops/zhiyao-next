import 'dart:async';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:photo_manager/photo_manager.dart';

enum MuseAction {
  camera(Icons.photo_camera, '相机'),
  gallery(Icons.photo_library_outlined, '相册'),
  files(Icons.attach_file, '文件'),
  call(Icons.phone, '打电话');

  const MuseAction(this.icon, this.label);
  final IconData icon;
  final String label;
}

/// One Chat instance owns at most one page. Never prompt during warm-up.
class RecentPhotos {
  RecentPhotos({this.list = _list, this.read = _read});

  final Future<List<AssetEntity>?> Function(bool request) list;
  final Future<Uint8List?> Function(AssetEntity asset) read;
  final _pending = <String, Future<Uint8List?>>{};
  final _ready = <(String, int?), Uint8List>{};
  (String, int?) _key(AssetEntity asset) => (asset.id, asset.modifiedDateSecond);
  Future<List<AssetEntity>?>? _page;
  List<AssetEntity>? _items;

  static const options = PermissionRequestOption(
    androidPermission: AndroidPermission(type: RequestType.image, mediaLocation: false),
  );

  static Future<List<AssetEntity>?> _list(bool request) async {
    final permission = request
        ? await PhotoManager.requestPermissionExtend(requestOption: options)
        : await PhotoManager.getPermissionState(requestOption: options);
    if (!permission.hasAccess) return null;
    final albums = await PhotoManager.getAssetPathList(onlyAll: true, type: RequestType.image);
    return albums.isEmpty ? <AssetEntity>[] : albums.first.getAssetListPaged(page: 0, size: 40);
  }

  static Future<Uint8List?> _read(AssetEntity asset) => asset.thumbnailDataWithSize(const ThumbnailSize.square(240));

  // Drop the authorization snapshot on resume. Recheck permission and the
  // album only when visible, then reuse unchanged, still accessible images.
  void invalidateAlbum() {
    _page = null;
    _items = null;
    _pending.clear();
  }

  void clear() {
    invalidateAlbum();
    _ready.clear();
  }

  Future<List<AssetEntity>?> load({bool request = false}) {
    if (request) clear();
    if (_page case final current?) return current;
    late final Future<List<AssetEntity>?> page;
    page = list(request).then((assets) {
      if (page != _page) return null;
      final allowed = assets?.map(_key).toSet();
      _ready.removeWhere((key, _) => allowed == null || !allowed.contains(key));
      _items = assets;
      return assets;
    });
    return _page = page;
  }

  Future<void> warmUp(BuildContext context) async {
    final page = load();
    try {
      final assets = await page;
      if (page != _page || assets == null || !context.mounted) return;
      for (final asset in assets.take(8)) {
        if (page != _page || !context.mounted) break;
        unawaited(_precache(asset, context, page));
      }
    } on Object {
      if (page == _page) clear();
    }
  }

  Future<void> _precache(AssetEntity asset, BuildContext context, Future<List<AssetEntity>?> page) async {
    final bytes = await thumbnail(asset);
    if (bytes != null && context.mounted && page == _page) {
      await precacheImage(MemoryImage(bytes), context, onError: (_, _) {});
    }
  }

  Future<Uint8List?> thumbnail(AssetEntity asset) => _pending.putIfAbsent(asset.id, () async {
    final page = _page;
    try {
      final cached = _ready[_key(asset)];
      if (cached != null) return cached;
      final bytes = await read(asset);
      if (bytes != null && page == _page) _ready[_key(asset)] = bytes;
      return bytes;
    } on Object {
      return null;
    }
  });
}

class MusePlus extends StatefulWidget {
  const MusePlus({super.key, required this.onAction, required this.onPhoto, this.photos});
  final RecentPhotos? photos;
  final ValueChanged<MuseAction> onAction;
  final ValueChanged<AssetEntity> onPhoto;
  @override
  State<MusePlus> createState() => _MusePlusState();
}

class _MusePlusState extends State<MusePlus> {
  @override
  Widget build(BuildContext context) {
    final photos = widget.photos;
    final mobile = photos != null;
    final colors = Theme.of(context).colorScheme;
    return RepaintBoundary(
      child: ColoredBox(
        color: colors.surface,
        child: SizedBox(
          height: mobile ? (MediaQuery.sizeOf(context).height * .33).clamp(112.0, 320.0) : 94,
          child: Padding(
            padding: const EdgeInsets.fromLTRB(10, 0, 10, 4),
            child: Column(
              children: [
                Row(
                  children: [
                    for (final action in MuseAction.values)
                      Expanded(
                        child: Padding(
                          padding: const EdgeInsets.all(3),
                          child: Material(
                            color: colors.surfaceContainerHigh,
                            borderRadius: BorderRadius.circular(14),
                            clipBehavior: Clip.antiAlias,
                            child: InkWell(
                              onTap: () => widget.onAction(action),
                              child: SizedBox(
                                height: 84,
                                child: Column(
                                  mainAxisAlignment: MainAxisAlignment.center,
                                  children: [
                                    Icon(action.icon),
                                    const SizedBox(height: 6),
                                    Text(action.label, style: Theme.of(context).textTheme.labelMedium),
                                  ],
                                ),
                              ),
                            ),
                          ),
                        ),
                      ),
                  ],
                ),
                if (photos != null)
                  Expanded(
                    child: FutureBuilder<List<AssetEntity>?>(
                      // FutureBuilder otherwise retains the previous (possibly
                      // revoked) selection until the permission read completes.
                      key: ObjectKey(photos.load()),
                      future: photos.load(),
                      initialData: photos._items,
                      builder: (context, snapshot) {
                        if (!snapshot.hasData && snapshot.connectionState != ConnectionState.done) {
                          return const Center(child: CircularProgressIndicator());
                        }
                        final items = snapshot.data;
                        if (items == null || items.isEmpty) {
                          return SingleChildScrollView(
                            child: TextButton(
                              onPressed: items == null && !snapshot.hasError
                                  ? () => setState(() {
                                      photos.load(request: true);
                                    })
                                  : () => widget.onAction(MuseAction.gallery),
                              child: Text(items == null && !snapshot.hasError ? '允许显示最近照片' : '从系统相册选择'),
                            ),
                          );
                        }
                        return GridView.builder(
                          primary: false,
                          padding: const EdgeInsets.all(3),
                          gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(
                            crossAxisCount: 4,
                            crossAxisSpacing: 5,
                            mainAxisSpacing: 5,
                          ),
                          itemCount: items.length,
                          itemBuilder: (context, i) {
                            final asset = items[i];
                            return GestureDetector(
                              key: ValueKey(asset.id),
                              onTap: () => widget.onPhoto(asset),
                              child: ClipRRect(
                                borderRadius: BorderRadius.circular(9),
                                child: FutureBuilder<Uint8List?>(
                                  initialData: photos._ready[photos._key(asset)],
                                  future: photos.thumbnail(asset),
                                  builder: (context, s) => s.data == null
                                      ? ColoredBox(color: colors.surfaceContainerHigh)
                                      : Image.memory(s.data!, fit: BoxFit.cover, gaplessPlayback: true),
                                ),
                              ),
                            );
                          },
                        );
                      },
                    ),
                  ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
