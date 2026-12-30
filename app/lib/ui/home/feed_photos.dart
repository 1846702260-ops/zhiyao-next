import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart' show RenderAbstractViewport;
import 'package:flutter/services.dart' show SystemUiOverlayStyle;
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../l10n/l10n.dart';
import '../../state/zy_life_state.dart';
import '../../zy_life/zy_life_api.dart';
import '../chat/widgets/image_actions.dart' show saveImageToGallery;
import '../chat/widgets/image_gallery.dart';
import '../community/community_widgets.dart' show openCommunityLink;
import '../theme/theme.dart';
import 'feed_source_art.dart';

class FeedPhotos extends ConsumerWidget {
  const FeedPhotos({super.key, required this.item, this.onSource});
  final ZyFeedItem item;
  final VoidCallback? onSource;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final api = ref.watch(zyLifeApiProvider);
    final zh = Localizations.localeOf(context).languageCode == 'zh';
    final source = item.photoSource;
    final n = item.photos.length;
    final label = source == null ? (zh ? '原文配图' : 'Article photo') : (zh ? '相关配图（示意）' : 'Related illustration');
    Widget tile(int i) => Expanded(
      child: _Thumb(
        key: ValueKey((api, item.id, item.photos[i])),
        api: api,
        item: item,
        index: i,
        onTap: () => Navigator.of(context).push(
          MaterialPageRoute<void>(
            fullscreenDialog: true,
            builder: (_) => _Gallery(item: item, initial: i, api: api, onSource: onSource),
          ),
        ),
      ),
    );
    const x = SizedBox(width: 4);
    const y = SizedBox(height: 4);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        ClipRRect(
          borderRadius: BorderRadius.circular(16),
          child: AspectRatio(
            aspectRatio: n == 0
                ? 2.85
                : n == 1
                ? 1.72
                : n == 2
                ? 1.85
                : 1.46,
            child: n == 0
                ? _Artwork(item)
                : Row(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      if (n < 4)
                        tile(0)
                      else
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.stretch,
                            children: [tile(0), y, tile(2)],
                          ),
                        ),
                      if (n > 1) x,
                      if (n == 2) tile(1),
                      if (n >= 3)
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.stretch,
                            children: [tile(1), y, tile(n == 3 ? 2 : 3)],
                          ),
                        ),
                    ],
                  ),
          ),
        ),
        if (source == null && n > 0)
          Padding(
            padding: const EdgeInsets.only(top: 4),
            child: Text(label, style: Theme.of(context).textTheme.labelSmall),
          ),
        if (source != null && n > 0)
          TextButton.icon(
            onPressed: () => openCommunityLink(context, source),
            icon: const Icon(Icons.open_in_new_rounded, size: 15),
            label: Text('$label · ${Uri.parse(source).host}', maxLines: 1, overflow: TextOverflow.ellipsis),
          ),
      ],
    );
  }
}

class _Thumb extends StatefulWidget {
  const _Thumb({super.key, required this.api, required this.item, required this.index, required this.onTap});
  final ZyLifeApi api;
  final ZyFeedItem item;
  final int index;
  final VoidCallback onTap;
  @override
  State<_Thumb> createState() => _ThumbState();
}

class _ThumbState extends State<_Thumb> {
  ScrollPosition? _scroll;
  Future<Uint8List?>? _bytes;
  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (_bytes != null) return;
    _scroll?.removeListener(_near);
    _scroll = Scrollable.maybeOf(context)?.position;
    _scroll?.addListener(_near);
    WidgetsBinding.instance.addPostFrameCallback((_) => _near());
  }

  // The feed is a Column inside a scrollable. Defer offscreen requests.
  void _near() {
    if (!mounted || _bytes != null) return;
    final box = context.findRenderObject();
    final pos = _scroll;
    if (box != null && pos != null && pos.hasContentDimensions) {
      final viewport = RenderAbstractViewport.maybeOf(box);
      final top = viewport?.getOffsetToReveal(box, 0).offset;
      if (top != null && (top - pos.pixels).abs() > pos.viewportDimension + 360) return;
    }
    pos?.removeListener(_near);
    setState(() {
      // The HTTP response may finish before the next frame builds its
      // FutureBuilder. Consume optional-media errors immediately.
      _bytes = widget.api.feedPhoto(widget.item.id, widget.item.photos[widget.index], full: false)
          .then<Uint8List?>((bytes) => bytes, onError: (Object _, StackTrace __) => null);
    });
  }

  @override
  void dispose() {
    _scroll?.removeListener(_near);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final extra = widget.item.photos.length - 4;
    return ColoredBox(
      color: Theme.of(context).colorScheme.surfaceContainerHighest,
      child: FutureBuilder<Uint8List?>(
        future: _bytes,
        builder: (context, snapshot) {
          if (snapshot.hasError || snapshot.connectionState == ConnectionState.done && !snapshot.hasData) {
            return _Artwork(widget.item, unavailable: true);
          }
          if (!snapshot.hasData) return const SizedBox.expand();
          return Stack(
            fit: StackFit.expand,
            children: [
              Image.memory(
                snapshot.requireData!,
                fit: BoxFit.cover,
                errorBuilder: (_, _, _) => _Artwork(widget.item, unavailable: true),
                frameBuilder: (context, child, frame, sync) => AnimatedOpacity(
                  opacity: frame == null ? 0 : 1,
                  duration: AppMotion.of(context, AppMotion.standard),
                  child: child,
                ),
              ),
              if (widget.index == 3 && extra > 0)
                ColoredBox(
                  color: Colors.black45,
                  child: Center(
                    child: Text(
                      '+$extra',
                      style: const TextStyle(color: Colors.white, fontSize: 24, fontWeight: FontWeight.w600),
                    ),
                  ),
                ),
              Material(
                color: Colors.transparent,
                child: Semantics(
                  button: true,
                  label: context.l10n.mediaPageOf(widget.index + 1, widget.item.photos.length),
                  child: InkWell(onTap: widget.onTap),
                ),
              ),
            ],
          );
        },
      ),
    );
  }
}

class _Gallery extends ConsumerStatefulWidget {
  const _Gallery({required this.item, required this.initial, required this.api, this.onSource});
  final ZyFeedItem item;
  final int initial;
  final ZyLifeApi api;
  final VoidCallback? onSource;
  @override
  ConsumerState<_Gallery> createState() => _GalleryState();
}

class _GalleryState extends ConsumerState<_Gallery> {
  late int index = widget.initial;
  final _images = <int, Future<Uint8List>>{};
  Future<Uint8List> load(int i) =>
      _images.putIfAbsent(i, () => widget.api.feedPhoto(widget.item.id, widget.item.photos[i], full: true));
  @override
  Widget build(BuildContext context) {
    final l = context.l10n;
    final active = identical(ref.watch(zyLifeApiProvider), widget.api);
    final related = widget.item.photoSource;
    final zh = Localizations.localeOf(context).languageCode == 'zh';
    return Scaffold(
      backgroundColor: Colors.black,
      appBar: AppBar(
        backgroundColor: Colors.black,
        foregroundColor: Colors.white,
        titleTextStyle: Theme.of(context).textTheme.titleMedium?.copyWith(color: Colors.white, fontSize: 17),
        systemOverlayStyle: SystemUiOverlayStyle.light,
        leading: IconButton(
          icon: const Icon(Icons.close_rounded),
          tooltip: l.commonClose,
          onPressed: () => Navigator.pop(context),
        ),
        title: Text(l.mediaPageOf(index + 1, widget.item.photos.length)),
        actions: [
          if (active && (related != null || widget.onSource != null))
            IconButton(
              tooltip: related != null ? (zh ? '配图来源' : 'Image source') : l.zyFeedSource,
              icon: const Icon(Icons.open_in_new),
              onPressed: related != null ? () => openCommunityLink(context, related) : widget.onSource,
            ),
          if (active)
            IconButton(
              tooltip: l.viewShareSaveImage,
              icon: const Icon(Icons.save_alt_rounded),
              onPressed: () {
                final i = index;
                saveImageToGallery(context, () async {
                  if (!mounted || !identical(ref.read(zyLifeApiProvider), widget.api)) {
                    throw StateError('Host changed');
                  }
                  final bytes = await load(i);
                  if (!mounted || !identical(ref.read(zyLifeApiProvider), widget.api)) {
                    throw StateError('Host changed');
                  }
                  return bytes;
                }, name: 'feed-${widget.item.id}-$i');
              },
            ),
        ],
      ),
      body: !active
          ? const SizedBox.shrink()
          : ImagePager(
              initialPage: widget.initial,
              itemCount: widget.item.photos.length,
              onPageChanged: (i) => setState(() => index = i),
              itemBuilder: (context, i) => Center(
                child: FutureBuilder<Uint8List>(
                  future: load(i),
                  builder: (context, s) {
                    Widget retry() => IconButton(
                      color: Colors.white,
                      tooltip: l.zyLoadMoreFailed,
                      icon: const Icon(Icons.refresh),
                      onPressed: () => setState(() {
                        _images.remove(i);
                      }),
                    );
                    if (s.hasError) return retry();
                    if (!s.hasData) return const CircularProgressIndicator();
                    return Image.memory(s.requireData, fit: BoxFit.contain, errorBuilder: (_, _, _) => retry());
                  },
                ),
              ),
            ),
    );
  }
}

class _Artwork extends StatelessWidget {
  const _Artwork(this.item, {this.unavailable = false});
  final ZyFeedItem item;
  final bool unavailable;
  @override
  Widget build(BuildContext context) {
    final text = '${item.title} ${item.summary}';
    final zh = Localizations.localeOf(context).languageCode == 'zh';
    final (icon, color) = switch (text) {
      _ when RegExp('海滨|海岸|海边|骑行|旅行').hasMatch(text) => (Icons.directions_bike_rounded, Colors.teal),
      _ when RegExp('芯片|智能|模型|AI|开源|软件|电脑|主机').hasMatch(text) => (Icons.memory_rounded, Colors.indigo),
      _ when RegExp('健康|医疗|医院|运动').hasMatch(text) => (Icons.monitor_heart_outlined, Colors.pink),
      _ when RegExp('股票|经济|金融|市场').hasMatch(text) => (Icons.show_chart, Colors.green),
      _ when RegExp('天气|温度|气象|台风').hasMatch(text) => (Icons.cloud_outlined, Colors.blue),
      _ when RegExp('结婚|婚姻|婚礼').hasMatch(text) => (Icons.favorite_outline, Colors.red),
      _ when RegExp('音乐|演出|乐队').hasMatch(text) => (Icons.music_note_rounded, Colors.deepPurple),
      _ when RegExp('发射|火箭|航天').hasMatch(text) => (Icons.rocket_launch_outlined, Colors.blueGrey),
      _ => (Icons.auto_stories_rounded, Colors.deepOrange),
    };
    return Stack(
      fit: StackFit.expand,
      children: [
        if (icon == Icons.directions_bike_rounded)
          const CustomPaint(painter: FeedSourceArt())
        else
          DecoratedBox(
            decoration: BoxDecoration(
              gradient: LinearGradient(
                begin: Alignment.topLeft,
                end: Alignment.bottomRight,
                colors: [color.shade900, color.shade400],
              ),
            ),
          ),
        if (icon != Icons.directions_bike_rounded) ...[
          Positioned(right: -10, bottom: -30, child: Icon(icon, size: 146, color: Colors.white24)),
          Align(child: Icon(icon, size: 54, color: Colors.white)),
        ],
        Positioned(
          left: 10,
          bottom: 8,
          child: DecoratedBox(
            decoration: BoxDecoration(color: Colors.black54, borderRadius: BorderRadius.circular(8)),
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
              child: Text(unavailable ? (zh ? '图片失效 · 主题插画' : 'Image unavailable · Illustration') : (zh ? '主题插画' : 'Illustration'), style: const TextStyle(color: Colors.white, fontSize: 11)),
            ),
          ),
        ),
      ],
    );
  }
}
