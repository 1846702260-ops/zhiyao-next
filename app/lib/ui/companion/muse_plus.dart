import 'dart:io';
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

class MusePlus extends StatefulWidget {
  const MusePlus({super.key, required this.onAction, required this.onPhoto});
  final ValueChanged<MuseAction> onAction;
  final ValueChanged<AssetEntity> onPhoto;
  @override
  State<MusePlus> createState() => _MusePlusState();
}

class _MusePlusState extends State<MusePlus> {
  static const options = PermissionRequestOption(
    androidPermission: AndroidPermission(type: RequestType.image, mediaLocation: false),
  );
  late Future<List<AssetEntity>?> photos = load(false);
  Future<List<AssetEntity>?> load(bool request) async {
    final permission = request
        ? await PhotoManager.requestPermissionExtend(requestOption: options)
        : await PhotoManager.getPermissionState(requestOption: options);
    if (!permission.hasAccess) return null;
    final albums = await PhotoManager.getAssetPathList(onlyAll: true, type: RequestType.image);
    return albums.isEmpty ? <AssetEntity>[] : albums.first.getAssetListPaged(page: 0, size: 40);
  }

  @override
  Widget build(BuildContext context) {
    final mobile = Platform.isIOS || Platform.isAndroid;
    final colors = Theme.of(context).colorScheme;
    return SizedBox(
      height: mobile ? (MediaQuery.sizeOf(context).height * .33).clamp(112.0, 320.0) : 94,
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 10),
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
            if (mobile)
              Expanded(
                child: FutureBuilder<List<AssetEntity>?>(
                  future: photos,
                  builder: (context, snapshot) {
                    if (snapshot.connectionState != ConnectionState.done) {
                      return const Center(child: CircularProgressIndicator());
                    }
                    final items = snapshot.data;
                    if (items == null || items.isEmpty) {
                      return SingleChildScrollView(
                        child: TextButton(
                          onPressed: items == null && !snapshot.hasError
                              ? () => setState(() => photos = load(true))
                              : () => widget.onAction(MuseAction.gallery),
                          child: Text(items == null && !snapshot.hasError ? '允许显示最近照片' : '从系统相册选择'),
                        ),
                      );
                    }
                    return GridView.builder(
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
                          onTap: () => widget.onPhoto(asset),
                          child: ClipRRect(
                            borderRadius: BorderRadius.circular(9),
                            child: FutureBuilder<Uint8List?>(
                              future: asset.thumbnailDataWithSize(const ThumbnailSize.square(240)),
                              builder: (context, s) => s.data == null
                                  ? ColoredBox(color: colors.surfaceContainerHigh)
                                  : Image.memory(s.data!, fit: BoxFit.cover),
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
    );
  }
}
