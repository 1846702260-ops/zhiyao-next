// Where hosted conversation links live (docs/design/share-links.md). Same level
// as `shareLandingUrl` in share_code/share_link.dart: change the host here, in
// services/share-worker/wrangler.jsonc, and redeploy.

/// The share host (services/share-worker). A link is
/// `$shareHostOrigin/c/<id>#k=<key>`; the key never reaches the server.
/// 知遥 Next（N1 收口，按 #7576758523）：托管分享是主人主动发起的动作
/// （点「分享」才上传，且知道发给谁），恢复原版入口；不参与任何自动上报。
/// 构建期可用 `--dart-define=ZY_SHARE_HOST=` 置空停用。
const shareHostOrigin =
    String.fromEnvironment('ZY_SHARE_HOST', defaultValue: 'https://go.chimneys.ai');

/// Links from before the domain migration use the same Worker and bucket.
const legacyShareHostOrigin = 'https://go.dshtui.com';

/// The migration kept the same stored shares at the current origin.
String currentShareHostOrigin(String origin) => origin == legacyShareHostOrigin ? shareHostOrigin : origin;
