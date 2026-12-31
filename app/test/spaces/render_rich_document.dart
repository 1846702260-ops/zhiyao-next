// CLI fixture: dart run test/spaces/render_rich_document.dart source.html outer.html [nonce]
import 'dart:io';

import '../../lib/ui/spaces/rich_space_document.dart';

void main(List<String> args) {
  if (args.length < 2 || args.length > 3) throw ArgumentError('source output [nonce]');
  final html = richSpaceDocument(
    source: File(args[0]).readAsStringSync(),
    nonce: args.length == 3 ? args[2] : 'fixture-nonce-01',
    baseCss: 'body{margin:0;padding:16px;font:15px system-ui;background:#f7f8fc;color:#263149}button{font:inherit}',
  );
  File(args[1]).writeAsStringSync(html);
}
