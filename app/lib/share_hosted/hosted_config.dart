// Where hosted conversation links live (docs/design/share-links.md). Same level
// as `shareLandingUrl` in share_code/share_link.dart: change the host here, in
// services/share-worker/wrangler.jsonc, and redeploy.

/// The share host (services/share-worker). A link is
/// `$shareHostOrigin/c/<id>#k=<key>`; the key never reaches the server.
/// 知遥 Next（N1）：托管分享属上游服务，默认不连接；
/// 未配置时分享功能如实显示不可用，不静默失败、不回落上游。
const shareHostOrigin =
    String.fromEnvironment('ZY_SHARE_HOST', defaultValue: '');

/// Links from before the domain migration use the same Worker and bucket.
const legacyShareHostOrigin = 'https://go.dshtui.com';

/// The migration kept the same stored shares at the current origin.
String currentShareHostOrigin(String origin) => origin == legacyShareHostOrigin ? shareHostOrigin : origin;
