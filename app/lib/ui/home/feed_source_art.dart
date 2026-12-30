import 'package:flutter/material.dart';

/// Decorative artwork for the lead link. Not a photo from the linked article.
class FeedSourceArt extends CustomPainter {
  const FeedSourceArt();

  @override
  void paint(Canvas canvas, Size size) {
    canvas.scale(size.width / 360, size.height / 128);
    final brush = Paint();
    void fill(Path path, int color) => canvas.drawPath(path, brush..color = Color(color));
    void line(double x, double y, double w, double h, int color) => canvas.drawRRect(
      RRect.fromRectAndRadius(Rect.fromLTWH(x, y, w, h), Radius.circular(h / 2)),
      brush..color = Color(color),
    );
    void wash(Rect area, List<Color> stops) {
      brush.shader = LinearGradient(
        begin: Alignment.topCenter,
        end: Alignment.bottomCenter,
        colors: stops,
      ).createShader(area);
      canvas.drawRect(area, brush);
      brush.shader = null;
    }

    wash(const Rect.fromLTWH(0, 0, 360, 80), const [Color(0xff88cdd7), Color(0xffffe8be), Color(0xffffb878)]);
    for (final (radius, color) in [(35.0, 0x20ffefae), (25.0, 0x45fff4cd), (18.0, 0xfffff7d9)]) {
      canvas.drawCircle(const Offset(234, 45), radius, brush..color = Color(color));
    }
    line(28, 23, 78, 2, 0x66fff5df);
    line(85, 26, 54, 1, 0x99fff5df);
    line(254, 32, 57, 1.5, 0x88fff5df);
    fill(
      Path()
        ..moveTo(0, 49)
        ..lineTo(65, 35)
        ..lineTo(97, 52)
        ..lineTo(124, 44)
        ..lineTo(163, 58)
        ..lineTo(198, 51)
        ..lineTo(229, 66)
        ..lineTo(284, 45)
        ..lineTo(360, 24)
        ..lineTo(360, 83)
        ..lineTo(0, 83),
      0xff94b4ae,
    );
    fill(
      Path()
        ..moveTo(0, 23)
        ..cubicTo(58, 29, 53, 57, 99, 57)
        ..quadraticBezierTo(141, 66, 174, 79)
        ..lineTo(0, 80),
      0xff428889,
    );
    fill(
      Path()
        ..moveTo(360, 31)
        ..cubicTo(308, 35, 305, 65, 259, 64)
        ..lineTo(209, 78)
        ..lineTo(360, 80),
      0xff4c8b8c,
    );
    wash(const Rect.fromLTWH(0, 76, 360, 52), const [Color(0xffffda97), Color(0xff7dc9c2), Color(0xff268998)]);
    for (var i = 0; i < 16; i++) {
      final w = 6.0 + (i * 23 % 37);
      line(226 - w / 2 + i * 7 % 17, 77 + i * 2.7, w, 1.3, 0xbffff2bf);
      line(60 + i * 43 % 126.0, 82 + i * 2.8, w * .6, 1, 0x70deffef);
    }
    fill(
      Path()
        ..moveTo(0, 40)
        ..lineTo(58, 64)
        ..lineTo(87, 68)
        ..lineTo(124, 80)
        ..lineTo(0, 82),
      0xff226974,
    );
    fill(
      Path()
        ..moveTo(360, 55)
        ..lineTo(316, 67)
        ..lineTo(298, 79)
        ..lineTo(263, 83)
        ..lineTo(360, 87),
      0xff21646e,
    );
    for (final p in [const Offset(152, 24), const Offset(167, 19), const Offset(174, 32)]) {
      fill(
        Path()
          ..moveTo(p.dx - 6, p.dy - 2)
          ..relativeQuadraticBezierTo(4, -1, 6, 2)
          ..relativeQuadraticBezierTo(3, -4, 7, -3)
          ..relativeQuadraticBezierTo(-5, 1, -7, 5),
        0xff285568,
      );
    }
    fill(
      Path()
        ..moveTo(170, 99)
        ..lineTo(196, 98)
        ..lineTo(191, 102)
        ..lineTo(174, 102),
      0xff163d50,
    );
    fill(
      Path()
        ..moveTo(183, 97)
        ..lineTo(183, 70)
        ..lineTo(171, 97),
      0xfffff8dc,
    );
    fill(
      Path()
        ..moveTo(185, 97)
        ..lineTo(185, 76)
        ..lineTo(195, 96),
      0xffff884b,
    );
    line(177, 104, 14, 1.4, 0x77336778);
    for (final flip in [false, true]) {
      canvas.save();
      if (flip) {
        canvas.translate(360, 9);
        canvas.scale(-1, 1);
      }
      fill(
        Path()
          ..moveTo(0, 84)
          ..quadraticBezierTo(40, 91, 111, 120)
          ..lineTo(158, 132)
          ..lineTo(0, 132),
        0xff15485b,
      );
      for (var i = 0; i < 22; i++) {
        final x = i * 5.0;
        final y = 90 + x * .36;
        final h = (1 - i / 27) * (29 + i * 31 % 46);
        for (var j = 0; j < 4; j++) {
          final base = y - j * h * .18;
          final radius = h * (.16 - j * .025);
          fill(
            Path()
              ..moveTo(x - radius, base)
              ..lineTo(x, base - h * .46)
              ..lineTo(x + radius, base),
            i.isEven ? 0xff13495a : 0xff0b394d,
          );
        }
      }
      canvas.restore();
    }
  }

  @override
  bool shouldRepaint(FeedSourceArt oldDelegate) => false;
}
