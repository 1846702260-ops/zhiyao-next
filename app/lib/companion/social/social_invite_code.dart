import 'dart:math';

import 'social_identity.dart';

class SocialInviteCode {
  const SocialInviteCode._(this.fishId, this.publicKey, this.signingKey, this.token);

  final String fishId, publicKey, signingKey, token;
  /// 解析白名单：**保留**对上游邀请链接的识别能力（兼容协议，不破坏既有分享）。
  static const hosts = {'go.chimneys.ai', 'go.dshtui.com'};

  /// 知遥 Next（N1 收口）：生成链接时使用主人配置的源；
  /// 未配置返回 null，调用方须按「分享不可用」处理，**不默认指向上游**。
  static Uri? inviteLinkFor(String fishId, String publicKey, String signingKey, String token) {
    const configured = String.fromEnvironment('ZY_ISLAND_ORIGIN', defaultValue: '');
    final raw = configured.trim();
    if (raw.isEmpty) return null;
    final origin = Uri.tryParse(raw);
    if (origin == null || origin.host.isEmpty) return null;
    return Uri(scheme: 'https', host: origin.host, path: '/f')
        .replace(fragment: 'v1.$fishId.$publicKey.$signingKey.$token');
  }

  Uri? get link => inviteLinkFor(fishId, publicKey, signingKey, token);

  factory SocialInviteCode.create(SocialIdentity self) =>
      SocialInviteCode._(self.fishId, self.publicKey, self.signingKey, randomSocialId());

  static SocialInviteCode? parse(Uri uri) {
    if (!{'https', 'dshgo'}.contains(uri.scheme) ||
        !hosts.contains(uri.host) ||
        uri.userInfo.isNotEmpty ||
        uri.hasPort ||
        uri.path != '/f' ||
        uri.hasQuery) {
      return null;
    }
    final fields = uri.fragment.split('.');
    if (fields.length != 5 || fields[0] != 'v1') return null;
    try {
      if (fishIdForKey(decodeSocialBase64(fields[3], 32)) != fields[1]) return null;
      decodeSocialBase64(fields[2], 32);
      decodeSocialBase64(fields[4], 16);
      return SocialInviteCode._(fields[1], fields[2], fields[3], fields[4]);
    } on FormatException {
      return null;
    }
  }

  // A copied share message may wrap the URL in prose or punctuation.
  static final _candidate = RegExp(
    r'(?<![A-Za-z0-9_+./@?=%&-])((?:https|dshgo)://(?:go\.chimneys\.ai|go\.dshtui\.com)/f#'
    r'v1\.[a-f0-9]{20}\.[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{22})'
    r'''(?=$|[\s)】」>），。！？,!?;'"”’]|[^\x00-\x7F]|\.(?:$|\s))''',
    caseSensitive: false,
  );
  static SocialInviteCode? fromText(String text) {
    for (final match in _candidate.allMatches(text.trim())) {
      final uri = Uri.tryParse(match[1]!);
      if (uri == null) continue;
      final code = parse(uri);
      if (code != null) return code;
    }
    return null;
  }
}

String randomSocialId() {
  final random = Random.secure();
  return encodeSocialBase64(List.generate(16, (_) => random.nextInt(256)));
}
