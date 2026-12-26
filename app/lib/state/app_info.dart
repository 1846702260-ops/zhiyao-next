import '../l10n/l10n.dart';

/// Build-time app metadata.
///
/// There is no package_info plugin in the dependency set, so the version is a
/// constant kept in sync with `pubspec.yaml` (checked by tooling tests). Release builds can
/// override it with `--dart-define=DSH_APP_VERSION=1.2.0+7`.
///
/// 二创命名（#7624127225，取代 #7620163468）：正式名称 `Dsh ZhiYao`，中文简称「知遥」。
/// 展示版本 = 「上游正式版本-EC二创版本」；原生数字版本仍走 [version]，
/// 不把展示后缀塞进 iOS 数字字段，也不破坏 semver 解析。
abstract final class AppInfo {
  /// The numeric version the platform stores: `2.1.0+19`.
  /// `CFBundleShortVersionString` stays `2.1.0`, `CFBundleVersion` is the build number (18).
  static const version = String.fromEnvironment('DSH_APP_VERSION', defaultValue: '2.1.0+19');

  /// The version people see: upstream release + fork revision, e.g. `2.1.0-EC0.14`.
  /// Display only: never parsed as semver, never used for signing or channel checks.
  static const displayVersion = String.fromEnvironment(
    'ZY_DISPLAY_VERSION',
    defaultValue: '2.1.0-EC0.14',
  );

  /// "Dsh ZhiYao (2.1.0-EC0.14)" — about page, diagnostics header, release notes.
  static String get versionLabel => '$name ($displayVersion)';

  /// The app's formal name, as the phone shows it and everywhere in the app.
  static const name = 'Dsh ZhiYao';

  /// The Chinese short name: the launcher in zh-Hans and the in-app wordmark.
  static const shortName = '知遥';

  /// The in-app wordmark: plain text only, no upstream glyph, no invented logo.
  static const wordmark = shortName;

  /// The launch animation still draws the upstream letters `DSH Go`: that design is
  /// settled and not replaced in this round (#7619866717, #7624127225), so it keeps
  /// its own string instead of following [name]. Recorded here and in ASSETS.md —
  /// the deferral is not a licence to ship upstream brand art (none of it is bundled
  /// any more, see `pubspec.yaml`).
  static const launchWordmark = 'DSH Go';

  /// The upstream project this fork is built on, and its author. The author wrote
  /// DSH Go — never "the author of 知遥".
  static const upstreamName = 'DSH Go';
  static const author = 'ccch1mneyyy';
  static const upstreamProjectUrl = 'https://github.com/ccch1mneyyy/dsh-Go';

  /// This fork.
  static const forkOwner = '1846702260-ops';
  static const forkProjectUrl = 'https://github.com/1846702260-ops/zhiyao-next';
  /// This fork's iOS builds. The release repo is private, so opening the link
  /// needs a GitHub login with access — the About page says so.
  static const forkReleasesRepo = '$forkOwner/zhiyao-next-releases';
  static const forkReleasesUrl = 'https://github.com/$forkOwner/zhiyao-next-releases/releases';

  /// The upstream author's own profiles. The anti-piracy page lists them so a
  /// person can check the real channel; they are not this fork's accounts, and
  /// this fork does not run any.
  static const authorBilibiliName = 'ccchimneyyy';
  static const authorBilibiliUrl = 'https://b23.tv/9WBns6Y';
  static const authorXHandle = '@cccch1mneyyyy';
  static const authorXUrl = 'https://x.com/cccch1mneyyyy';
  static const authorGithubUrl = 'https://github.com/$author';

  /// Required wording: the app is built on DSH but is not an official DeepSeek product.
  /// Shown on the About and licence pages.
  static String get disclaimer => appL10n.stateAppDisclaimer;

  /// The line under the wordmark (welcome page, about page).
  static String get slogan => appL10n.appSlogan;

  /// Where the *upstream* project publishes and where it points people: the
  /// onboarding 「官方渠道」 page shows these, so a fork must not put its own
  /// coordinates here — this is the original author's channel, not ours. Our
  /// own source and releases are [forkProjectUrl] / [forkReleasesUrl].
  ///
  /// Written out on purpose: this fork has **no default update source**
  /// (`updateRepo` / `updateMirrorOrigin` are empty unless a build passes them,
  /// so a fork never auto-updates itself back to the upstream package), and
  /// that setting must not blank the anti-piracy page.
  static const officialRepo = 'ccch1mneyyy/dsh-go';
  static const officialRepoHost = 'github.com/$officialRepo';
  static const officialRepoUrl = 'https://github.com/$officialRepo';
  static const officialWebsiteHost = 'go.chimneys.ai';
  static const officialWebsiteUrl = 'https://$officialWebsiteHost';

  static const deepseekPlatform = 'https://platform.deepseek.com/api_keys';
  /// 知遥 Next（N1 收口，按 #7576758523）：恢复原版远程控制台入口。
  /// 仅是主人点击后才在浏览器打开的链接，App 自身不请求。
  static const remoteConsole = String.fromEnvironment(
    'ZY_REMOTE_CONSOLE',
    defaultValue: 'https://dsh.r2049.cn/app',
  );

  /// DSH Remote's upstream, credited under the DSH Remote card as its GitHub
  /// handle and name.
  static const remoteProject = 'liguobao/ds-harness-remote';
  static const remoteProjectUrl = 'https://github.com/$remoteProject';
}
