// 发送匿名使用统计: anonymous, per-day counts kept on the phone and sent once
// each, the day after (contracts v1–v3, usage_ledger.dart, and Android's v4
// daily ledger). On by default; seeing the switch only records that it was
// shown. Android daily activity is counted for every install, the switch on or
// off: switched off, the v4 report carries the foreground flags and nothing
// else. Off means the rest is neither counted nor uploaded; the local engine
// lease is revoked and its aggregate discarded.

import 'dart:async';
import 'dart:convert';

import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/foundation.dart' show kReleaseMode;
import 'package:flutter/services.dart' show MethodChannel;
import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../l10n/l10n.dart';
import '../phone/phone_channel.dart';
import '../runtime/runtime_bridge.dart';
import '../runtime/runtime_state.dart';
import '../state/android_features.dart';
import '../state/connection_state.dart';
import '../state/notify_state.dart' show appForegroundProvider;
import '../state/phone_state.dart' show phoneChannelProvider;
import '../state/update_state.dart';
import 'usage_ledger.dart';
import 'usage_net.dart';
import 'usage_v4_ledger.dart';

export 'usage_ledger.dart' show UsageCount;
export 'usage_v4_ledger.dart' show UsageTokenSource, UsageOperation, UsageOutcome;

class UsageStatsState {
  /// 知遥 Next（N1 收口）：默认 **enabled = false**。
  /// 上游原为 true（"开箱即报"）；二创默认不外发，须主人显式开启。
  const UsageStatsState({this.loaded = false, this.enabled = false, this.noticed = false, this.v4Noticed = false});

  final bool loaded;

  /// The switch. On unless the person turned it off.
  final bool enabled;

  /// The person has seen the switch and what it says.
  final bool noticed;

  /// The person has seen the Android v4 notice (the upgrade toast).
  final bool v4Noticed;

  /// 知遥 Next（N1 收口）：**本地记账**是否进行 = 状态已载入即可。
  /// 与外发开关解耦——主人关掉上报不代表要丢弃自己的本地用量记录。
  bool get collecting => loaded;

  /// 是否**允许外发**：必须显式开启（默认关）。
  /// 记账在 [collecting]，外发看这里，两者不再绑在一起。
  bool get egressing => loaded && enabled;

  UsageStatsState copyWith({bool? loaded, bool? enabled, bool? noticed, bool? v4Noticed}) => UsageStatsState(
    loaded: loaded ?? this.loaded,
    enabled: enabled ?? this.enabled,
    noticed: noticed ?? this.noticed,
    v4Noticed: v4Noticed ?? this.v4Noticed,
  );
}

// Seams: tests set the clock, the network, the phone and the app's front.
final usageClockProvider = Provider<DateTime Function()>((ref) => DateTime.now);
final usageHttpProvider = Provider<UsageHttp>((ref) => const IoUsageHttp());
final usageEndpointProvider = Provider<Uri?>((ref) => usageEndpoint);
final usageV4EndpointProvider = Provider<Uri?>((ref) => usageV4Endpoint);
final usageDeviceProvider = Provider<Future<UsageDevice> Function()>((ref) => const UsageDeviceChannel().read);
final usageLanguageProvider = Provider<String Function()>(
  (ref) =>
      () => AppLocale.current.languageCode,
);

/// Calls back each time the app comes to the front; returns how to stop.
final usageResumesProvider = Provider<VoidCallback Function(VoidCallback onResume)>(
  (ref) =>
      (onResume) => AppLifecycleListener(onResume: onResume).dispose,
);

/// A phone control task began between [before] and [now]: a new number, or
/// active again.
bool phoneTaskStarted(PhoneTaskStatus before, PhoneTaskStatus now) =>
    now.active && (!before.active || (now.id != null && now.id != before.id));

/// The on-device engine's launch while it runs (`direct`, `proot`).
String? _engineMode(LocalRuntimeState s) =>
    s.status.phase == RuntimePhase.running ? s.status.currentExecutionMode : null;

class UsageStatsController extends Notifier<UsageStatsState> {
  static const enabledKey = 'usage_stats_enabled';
  static const noticedKey = 'usage_stats_noticed';
  static const daysKey = 'usage_stats_days';
  static const iidKey = 'usage_stats_iid';
  static const iidSinceKey = 'usage_stats_iid_since';
  static const failedAtKey = 'usage_stats_failed_at';
  static const closedDayKey = 'usage_stats_closed_day';
  static const v4NoticeKey = 'usage_stats_v4_noticed';
  static const v4LedgerKey = 'usage_stats_v4_ledger';

  /// After a send failed, the next one waits at least this long.
  static const retryGap = Duration(minutes: 10);
  static const timeout = Duration(seconds: 10);

  /// Hot incremental count / token updates coalesce disk writes over this window;
  /// foreground, background pause, send, and opt-out flush immediately.
  static const saveDebounce = Duration(seconds: 2);

  var _ledger = UsageLedger();

  /// 知遥 Next（N1 收口）：账本代次。
  ///
  /// 上游靠「关闭时重建账本」让在途请求失效（`identical` 判断），
  /// 但重建会丢掉主人本地数据。现改为**保留账本、递增代次**：
  /// 在途请求的代次一旦过期即作废，与数据保留互不冲突。
  int _ledgerEpoch = 0;
  var _v4 = UsageV4Ledger();
  String? _v4Saved;
  Future<void>? _v4Sending;
  DateTime? _v4Failed;
  String? _v4ClosedDay;
  Future<void> _engineUsageQueue = Future.value();
  Timer? _usageTimer;
  Timer? _saveTimer;
  Timer? _v4SaveTimer;
  String? _iid;
  DateTime? _iidSince;
  DateTime? _failedAt;

  /// The newest contract the share host takes: one lower each time it
  /// refused a body (400), until the app starts again.
  int _contract = usageContract;

  /// The local day the share host said it collects nothing (404).
  String? _closedDay;
  UsageDevice? _device;
  late Future<void> _loaded;
  Future<void> _writes = Future.value();
  Future<void>? _sending;

  /// What was last written, so an unchanged ledger isn't written again.
  (String, String?, DateTime?, DateTime?, String?)? _saved;

  DateTime _now() => ref.read(usageClockProvider)();
  bool get _v4Platform => ref.read(operatingSystemProvider) == 'android';

  /// Android's daily activity.
  ///
  /// 知遥 Next（N1）：上游原实现为「每次安装都计，不管开关怎么说」
  /// （`UsageBuild.active && _v4Platform`），即**主人关掉统计后仍每日上报日活**，
  /// 只把内容缩减为前台标志位。这是任务书点名的必须断开项。
  ///
  /// 现改为：必须构建期有合法端点（UsageBuild.active）**且**主人运行时显式开启
  /// （state.collecting）。关闭后不再有任何日活外发。
  bool get observesDaily =>
      UsageBuild.active && _v4Platform && state.egressing;

  /// Model usage and operation results: the full statistics are on.
  bool get observesChatLogUsage => observesDaily && state.egressing;

  @override
  UsageStatsState build() {
    _loaded = _load();
    // 本地记账的防抖写盘可以被**任何**一次操作触发（不限于 [_watch] 那条
    // 外发路径），所以取消必须无条件挂上：否则页面销毁后 2 s 的防抖计时器
    // 留在那儿，测试会报「widget 树已销毁仍有定时器」。
    ref.onDispose(_cancelSaveTimers);
    // 知遥 Next（N1 收口）：本地记账与外发授权解耦。
    //
    // 上游只在 [UsageBuild.active]（构建期配了端点）时监听引擎状态；本仓的本地
    // 记账也要引擎启停事件，所以条件放宽到「发行构建或配了端点」。测试与调试
    // 构建两边都不成立：那里没有 `dsh/runtime/events` 的原生实现，监听会立刻
    // 抛平台异常，而这两类构建也不需要后台记账。
    if (UsageBuild.active || kReleaseMode) _watch();
    return const UsageStatsState();
  }

  Future<void> _load() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      if (!ref.mounted) return;
      // 知遥 Next（N1 收口）：默认 **false**（上游为 true，开箱即报）。
      // 授权只来自主人明确的持久同意，不默认上报。
      final enabled = prefs.getBool(enabledKey) ?? false;
      // 知遥 Next（N1 收口）：持久化的开关是**用户授权**的唯一来源，
      // 载入时据此恢复 egressAuthorized（不读 prefs 就无从得知历史同意）。
      DateTime? time(String key) => switch (prefs.getInt(key)) {
        final int ms => DateTime.fromMillisecondsSinceEpoch(ms),
        null => null,
      };
      // The v4 daily activity survives the switch: only its other rows are off.
      _v4 = UsageV4Ledger.decode(prefs.getString(v4LedgerKey));
      _v4Saved = _v4.encode();
      // 知遥 Next（N1 收口）：本地账本**始终加载**，与是否外发无关；
      // 主人关掉上报不应丢掉自己的本地用量记录。
      {
        _ledger = UsageLedger.decode(prefs.getString(daysKey));
        _iid = prefs.getString(iidKey);
        _iidSince = time(iidSinceKey);
        _failedAt = time(failedAtKey);
        _closedDay = prefs.getString(closedDayKey);
        _saved = (_ledger.encode(), _iid, _iidSince, _failedAt, _closedDay);
      }
      state = UsageStatsState(
        loaded: true,
        enabled: enabled,
        noticed: prefs.getBool(noticedKey) ?? false,
        v4Noticed: prefs.getBool(v4NoticeKey) ?? false,
      );
      // 知遥 Next（N1 收口，按 #7575167641）：冷启动必须把持久化的授权
      // 恢复到外发闸门，否则「开关是开的、却一条也不发」——主人授权后
      // 重启就失效，等于静默不生效。
      UsageBuild.egressAuthorized = enabled && UsageBuild.active;
    } catch (_) {
      // No preferences backend: nothing kept, so nothing collected.
      if (ref.mounted) state = state.copyWith(loaded: true);
    }
  }

  /// Release builds: today counts when the app comes to the front, and the
  /// days before go out; the engine's launch and phone control tasks are
  /// noted as they happen.
  void _watch() {
    ref.onDispose(ref.read(usageResumesProvider)(() => unawaited(foreground())));
    // A cold start comes up in front.
    unawaited(foreground());
    void Function(UsageOutcome, {UsageOperation? actual})? launch;
    ref.listen(localRuntimeProvider.select((s) => s.status), (previous, next) {
      if (next.phase == RuntimePhase.starting) {
        launch ??= beginOperation(UsageOperation.runtimeOther);
        return;
      }
      if (previous?.phase != RuntimePhase.starting) return;
      launch?.call(
        switch (next.phase) {
          RuntimePhase.running when next.isRunning => UsageOutcome.ready,
          RuntimePhase.error => UsageOutcome.failed,
          RuntimePhase.stopping => UsageOutcome.cancelled,
          _ => UsageOutcome.unknown,
        },
        actual: switch (next.currentExecutionMode ?? previous?.currentExecutionMode) {
          'direct' => UsageOperation.runtimeDirect,
          'proot' => UsageOperation.runtimeProot,
          _ => UsageOperation.runtimeOther,
        },
      );
      launch = null;
    });
    ref.listen(localRuntimeProvider.select(_engineMode), (_, mode) {
      if (mode != null) _record((ledger, now) => ledger.engine(mode, now));
    }, fireImmediately: true);
    void syncLocal() {
      if (!observesChatLogUsage) return;
      final client = ref.read(localConnectionProvider).value?.client;
      if (client != null) unawaited(_syncEngineUsage(client, true));
    }

    void stopUsageTimer() {
      _usageTimer?.cancel();
      _usageTimer = null;
    }

    void syncUsageTimer() {
      if (!_v4Platform) return;
      // 非发行构建不跑 1 分钟周期轮询：测试与调试没有后台记账的需要，
      // 周期计时器只会在页面销毁后留下悬挂定时器。
      if (!kReleaseMode) return;
      final localEngineRunning = ref.read(localRuntimeProvider).status.phase == RuntimePhase.running;
      if (ref.read(appForegroundProvider) || localEngineRunning) {
        _usageTimer ??= Timer.periodic(const Duration(minutes: 1), (_) => syncLocal());
      } else {
        stopUsageTimer();
      }
    }

    ref.listen(localRuntimeProvider.select((s) => s.status.phase == RuntimePhase.running), (_, _) {
      syncUsageTimer();
    });
    ref.listen(appForegroundProvider, (previous, foreground) {
      syncUsageTimer();
      if (foreground) {
        if (_v4Platform && previous == false) syncLocal();
      } else {
        if (_v4Platform) syncLocal();
        _flushSaves();
      }
    }, fireImmediately: true);
    ref.onDispose(() {
      stopUsageTimer();
      _cancelSaveTimers();
    });
    if (_v4Platform) {
      ref.listen(localConnectionProvider.select((s) => s.value?.client), (_, client) {
        if (client != null && observesChatLogUsage) unawaited(_syncEngineUsage(client, true));
      });
      void Function(UsageOutcome, {UsageOperation? actual})? download;
      void Function(UsageOutcome, {UsageOperation? actual})? install;
      ref.listen(appUpdateProvider, (previous, next) {
        if (next.task == UpdateTaskPhase.installing) {
          install ??= beginOperation(UsageOperation.updateInstall);
        } else if (previous?.task == UpdateTaskPhase.installing) {
          install?.call(switch (next.task) {
            UpdateTaskPhase.idle when next.current != previous?.current => UsageOutcome.ready,
            UpdateTaskPhase.failed => UsageOutcome.failed,
            _ => UsageOutcome.unknown,
          });
          install = null;
        }
        final task = next.task;
        switch (task) {
          case UpdateTaskPhase.downloading:
            download ??= beginOperation(UsageOperation.updateDownload);
          case UpdateTaskPhase.verifying:
            break;
          default:
            download?.call(switch (task) {
              UpdateTaskPhase.ready => UsageOutcome.ready,
              UpdateTaskPhase.failed => UsageOutcome.failed,
              UpdateTaskPhase.idle => UsageOutcome.cancelled,
              _ => UsageOutcome.unknown,
            });
            download = null;
        }
      });
    }
    final channel = ref.read(phoneChannelProvider);
    StreamSubscription<PhoneStatus>? sub;
    var disposed = false;
    ref.onDispose(() {
      disposed = true;
      unawaited(sub?.cancel());
    });
    unawaited(() async {
      try {
        final first = await channel.status();
        // Listening with no native side reports an error: only once it answered.
        if (disposed || !first.ready) return;
        var last = first.task;
        (String, int)? owner;
        void Function(UsageOutcome, {UsageOperation? actual})? task;
        sub = channel.statusChanges.listen((s) {
          final next = s.task;
          if (owner != null && owner == (next.endedRunId, next.endedGeneration)) {
            task?.call(switch (next) {
              PhoneTaskStatus(cleanupFailed: true) => UsageOutcome.failed,
              PhoneTaskStatus(stopped: true) => UsageOutcome.cancelled,
              PhoneTaskStatus(completion: 'completed') => UsageOutcome.ready,
              _ => UsageOutcome.unknown,
            });
            task = null;
            owner = null;
          }
          if (phoneTaskStarted(last, next)) {
            count(UsageCount.phone);
            if ((next.runId, next.generation) case (final run?, final generation?)) {
              task?.call(UsageOutcome.unknown);
              task = beginOperation(UsageOperation.phoneTask);
              owner = (run, generation);
            }
          }
          last = next;
        }, onError: (_) {});
      } catch (_) {}
    }());
  }

  /// One more [c] today.
  void count(UsageCount c) {
    _record((ledger, now) => ledger.count(c, now));
    if (c == UsageCount.turns && _v4Platform && observesChatLogUsage) {
      final client = ref.read(localConnectionProvider).value?.client;
      if (client != null) unawaited(_syncEngineUsage(client, true));
    }
  }

  /// A model reply reported its tokens: [input] (cached input included) and
  /// [output]. Only what the provider said; nothing is estimated.
  void tokens(int input, int output) => _record((ledger, now) => ledger.tokens(input, output, now));

  void chatLogUsage(Map<String, Object?>? rawUsage, {bool partial = false, required bool local}) {
    if (local) return; // Local settlements are owned by the bridge.
    tokenUsage(UsageTokenSource.chatLog, rawUsage, partial: partial);
  }

  // Use the authenticated local carrier. Stock hosts just have no route.
  Future<void> _syncEngineUsage(DshClient client, bool enabled) {
    final ledger = _v4;
    return _engineUsageQueue = _engineUsageQueue.then((_) async {
      if (enabled && (!ref.mounted || !identical(ledger, _v4) || !observesChatLogUsage)) return;
      final carrier = client.carrier;
      if (carrier is! DshHttpCarrier) return;
      try {
        final response = await carrier.connection.postBytes(
          '/dsh-go/v1/usage/collect',
          utf8.encode(enabled ? 'on' : 'off'),
          followRedirects: false,
          timeout: const Duration(seconds: 3),
          maxResponseBytes: 8192,
        );
        if (!enabled ||
            !ref.mounted ||
            !identical(ledger, _v4) ||
            !observesChatLogUsage ||
            ref.read(localConnectionProvider).value?.client != client) {
          return;
        }
        if (response.statusCode != 200) return;
        final reply = jsonDecode(response.text);
        if (reply case {'v': 1, 'epoch': final String epoch, 'days': final Map<String, dynamic> days}) {
          ledger.engineSnapshot(_now(), epoch, days);
          await _saveV4();
        }
      } on Exception {
        // A disconnected/restarted host can be read on the next foreground or poll.
      }
    });
  }

  void tokenUsage(UsageTokenSource source, Map<String, Object?>? rawUsage, {bool partial = false}) {
    if (!observesChatLogUsage) return;
    final now = _now();
    if (WidgetsBinding.instance.lifecycleState == AppLifecycleState.resumed) _v4.foreground(now);
    _v4.token(now, source, rawUsage, partial: partial);
    _scheduleV4Save();
  }

  void Function(UsageOutcome, {UsageOperation? actual})? beginOperation(UsageOperation kind) {
    if (!observesChatLogUsage) return null;
    final ledger = _v4;
    final clock = Stopwatch()..start();
    return (outcome, {actual}) {
      if (!clock.isRunning) return;
      clock.stop();
      if (!ref.mounted || !observesChatLogUsage || !identical(ledger, _v4)) return;
      _v4.operation(_now(), actual ?? kind, outcome, clock.elapsed);
      _scheduleV4Save();
    };
  }

  /// The host's plugin list was read: [installed] plugins on it.
  void plugins(int installed) => _record((ledger, now) => ledger.plugins(installed, now));

  void _record(void Function(UsageLedger ledger, DateTime now) change) {
    // 知遥 Next（N1 收口）：本地记账不依赖外发能力——数据属于主人，
    // 即使未配置端点也照常记，只是不发出去。
    // The day it happened, even if the ledger is still being read.
    final at = _now();
    unawaited(
      _loaded.then((_) {
        if (!ref.mounted || !state.collecting) return;
        change(_ledger, at);
        _scheduleSave();
      }),
    );
  }

  /// The switch was in front of the person (first run, or the settings
  /// page): noted as told. Counting does not wait for this.
  Future<void> markNoticed() async {
    await _loaded;
    if (!ref.mounted) return;
    final v4 = _v4Platform && !state.v4Noticed;
    if (state.noticed && !v4) return;
    state = state.copyWith(noticed: true, v4Noticed: v4 ? true : null);
    await _write((prefs) async {
      await prefs.setBool(noticedKey, true);
      if (v4) await prefs.setBool(v4NoticeKey, true);
    });
    unawaited(foreground());
  }

  /// 开关是否**外发**匿名使用统计。
  ///
  /// 知遥 Next（N1 收口）：关闭只停外发，**本地账本与本地统计一律保留**；
  /// 也不再存在「关掉后 Android 仍报日活」的行为（见 [observesDaily]）。
  Future<void> setEnabled(bool enabled) async {
    await _loaded;
    if (!ref.mounted) return;
    // 知遥 Next（N1 收口）：主人开关 = 显式外发授权，两者必须同步，
    // 否则会出现「开关打开但 maySend 仍 false」或反之的不一致。
    UsageBuild.egressAuthorized = enabled;
    final local = !enabled && _v4Platform && UsageBuild.active ? ref.read(localConnectionProvider).value?.client : null;
    final wasEnabled = state.enabled;
    state = state.copyWith(enabled: enabled, noticed: true);
    // 知遥 Next（N1 收口）：关闭上报**只停止外发**，不销毁本地数据。
    // 上游原实现会 `_ledger = UsageLedger()` 并 `prefs.remove(daysKey…)`，
    // 等于把主人自己的用量记录一起删掉——与「本地记账与外发分离」矛盾。
    // 现保留账本与 device/iid 锚点，仅清掉待发标记，避免关掉后仍补发。
    if (enabled != wasEnabled) {
      // 知遥 Next（N1 收口，按 #7575167641）：外发起点只增不减，切断永不回退。
      //
      // - 关掉：起点推到**明天**，今天及更早的日子一律不外发（含关闭当天）。
      // - 重新打开：起点取「已有起点」与今天的较大者，绝不回退，所以关闭
      //   期间（含同一天里关掉又打开）记下的日子不会被补传。
      // - 首次打开：起点 = 今天，之前未授权时累积的日子不补传。
      // 账本本身一条不删，主人自己的本地记录仍在。
      //
      // 为什么不用 `sealAll()`：它给每天记满失败次数，下一次 `due()` 的
      // removeWhere 会把这些日**直接删掉**，与「本地统计保留」冲突。
      // v1 与 v4 统一用同名的 `egressFrom`（v4 本来就有）。
      final now = _now();
      String later(String? a, String b) => a == null || a.compareTo(b) < 0 ? b : a;
      final v1 = enabled ? usageDay(now) : usageDay(now.add(const Duration(days: 1)));
      final v4 = enabled ? usageV4Day(now) : usageV4Day(now.add(const Duration(days: 1)));
      _ledger.egressFrom = later(_ledger.egressFrom, v1);
      _v4.egressFrom = later(_v4.egressFrom, v4);
      _ledgerEpoch++;     // 作废在途请求（不再靠重建账本）
      _save();            // 先保证已记内容落盘（不因切开关而丢）
      await _saveV4();
    }
    if (!enabled) {
      _failedAt = null;   // 外发失败重试点
      _closedDay = null;
      _v4Failed = null;
      _v4ClosedDay = null;
      // 注意：不调用 onlyDaily()，不重建账本，不清空计时器句柄以外的内容。
      if (local != null) unawaited(_syncEngineUsage(local, false));
    }
    await _write((prefs) async {
      await prefs.setBool(enabledKey, enabled);
      await prefs.setBool(noticedKey, true);
      if (!enabled) {
        // 只删「待重试/已闭日」这类外发状态，**保留 daysKey/iidKey/v4LedgerKey**。
        // v4 存**完整账本**（含 tokens/operations/snapshot），不再只存 daily，
        // 否则关闭上报即永久丢失本地明细。
        await prefs.remove(failedAtKey);
        await prefs.remove(closedDayKey);
        final full = _v4.encode();
        await prefs.setString(v4LedgerKey, full);
        _v4Saved = full;
      }
    });
    if (enabled) unawaited(foreground());
  }

  /// The app came to the front: today is a day in use, and the days before
  /// that haven't gone out yet go now.
  Future<void> foreground() async {
    // 知遥 Next（N1 收口）：本地记账始终执行；外发由下方 maySend 把关。
    // 与 [build] 同一闸门：测试与调试构建既没有原生引擎通道，也不该留悬挂
    // 定时器，直接返回（上游这里只看端点，因为它的记账完全属于外发路径）。
    if (!(UsageBuild.active || kReleaseMode)) return;
    await _loaded;
    if (!ref.mounted) return;
    final full = state.egressing;
    if (full) {
      _ledger.touch(_now());
      _save();
    }
    if (!observesDaily) {
      if (full) await send();
      return;
    }
    final lifecycle = WidgetsBinding.instance.lifecycleState;
    if (lifecycle == null || lifecycle == AppLifecycleState.resumed) _v4.foreground(_now());
    if (full) {
      final client = ref.read(localConnectionProvider).value?.client;
      if (client != null) await _syncEngineUsage(client, true);
      if (!ref.mounted) return;
      unawaited(_readExits());
    }
    unawaited(_saveV4());
    await Future.wait([if (full) send(), _v4Sending ??= _sendV4().whenComplete(() => _v4Sending = null)]);
  }

  Future<void> _readExits() async {
    final ledger = _v4;
    final at = _now().millisecondsSinceEpoch;
    final old = ledger.exitCursor;
    // Start the observation window at opt-in; no historical pre-consent exits.
    if (old == 0) {
      ledger.exitCursor = at;
      await _saveV4();
      return;
    }
    try {
      final result = await const MethodChannel('dsh/usage').invokeListMethod<Object?>('abnormalExits', old);
      if (result == null ||
          !ref.mounted ||
          !identical(ledger, _v4) ||
          !observesChatLogUsage ||
          ledger.exitCursor != old) {
        return;
      }
      ledger.exitCursor = at;
      for (final item in result) {
        if (item case [final int timestamp, final String kind] when timestamp > old && timestamp <= at) {
          ledger.operation(
            _now(),
            kind == 'anr' ? UsageOperation.anr : UsageOperation.crash,
            UsageOutcome.failed,
            Duration.zero,
          );
        }
      }
      await _saveV4();
    } on Exception {
      // Older Android and stale channels provide no authoritative evidence.
    }
  }

  void _cancelSaveTimers() {
    _saveTimer?.cancel();
    _saveTimer = null;
    _v4SaveTimer?.cancel();
    _v4SaveTimer = null;
  }

  void _scheduleSave() {
    // 已销毁就不再排盘：异步记账可能在 dispose 之后才回来，那时新建的定时器
    // 没有 dispose 钩子可取消，测试里会表现成「widget 树已销毁仍有定时器」。
    if (!ref.mounted) return;
    // 发行构建才值得合并写盘：热路径每次操作都可能记账。debug/profile 直接写，
    // 免得留下一个 2 s 的防抖计时器（测试里会报「widget 树已销毁仍有定时器」）。
    if (!kReleaseMode) {
      if (state.collecting) _save();
      return;
    }
    if (_saveTimer != null) return;
    _saveTimer = Timer(saveDebounce, () {
      _saveTimer = null;
      if (ref.mounted && state.collecting) _save();
    });
  }

  void _scheduleV4Save() {
    if (!ref.mounted) return;
    if (!kReleaseMode) {
      unawaited(_saveV4());
      return;
    }
    if (_v4SaveTimer != null) return;
    _v4SaveTimer = Timer(saveDebounce, () {
      _v4SaveTimer = null;
      if (ref.mounted) unawaited(_saveV4());
    });
  }

  void _flushSaves() {
    if (_saveTimer != null) {
      _saveTimer!.cancel();
      _saveTimer = null;
      if (ref.mounted && state.collecting) _save();
    }
    if (_v4SaveTimer != null) {
      _v4SaveTimer!.cancel();
      _v4SaveTimer = null;
      if (ref.mounted) unawaited(_saveV4());
    }
  }

  Future<void> _saveV4() {
    _v4SaveTimer?.cancel();
    _v4SaveTimer = null;
    final snapshot = _v4.encode();
    if (snapshot == _v4Saved) return _writes;
    _v4Saved = snapshot;
    return _write((prefs) => prefs.setString(v4LedgerKey, snapshot));
  }

  Future<void> _sendV4() async {
    final ledger = _v4;
    bool live() => ref.mounted && identical(ledger, _v4) && observesDaily;
    final now = _now();
    final today = usageV4Day(now);
    final endpoint = ref.read(usageV4EndpointProvider);
    final due = ledger.due(now);
    await _saveV4();
    // 知遥 Next（N1 收口）：v4 同样要求显式外发授权。
    if (!UsageBuild.egressAuthorized) return;
    if (!live() || endpoint == null || due.isEmpty || _v4ClosedDay == today) return;
    if (_v4Failed case final failed? when !now.isBefore(failed) && now.difference(failed) < retryGap) return;
    final cached = _device;
    final device = cached != null && cached.app.isNotEmpty ? cached : await ref.read(usageDeviceProvider)();
    if (!live() || device.app.isEmpty) return;
    final http = ref.read(usageHttpProvider);
    for (final day in due) {
      // Switched off, the day goes as a daily-activity report: the base row only.
      final body = ledger.days[day]!.seal(day, device, dailyOnly: !state.egressing);
      ledger.sealedThrough = day;
      await _saveV4();
      if (!live()) return;
      int? status;
      try {
        status = await http.post(endpoint, body, timeout: timeout);
      } on Exception {
        // Retry the same sealed body after the usual foreground backoff.
      }
      if (!live()) return;
      switch (status) {
        case 204:
          ledger.days.remove(day);
          _v4Failed = null;
          await _saveV4();
          if (!live()) return;
        case 404:
          _v4ClosedDay = today;
          return;
        case 400 || 413:
          debugPrint('Usage v4 report refused ($status)');
          ledger.days.remove(day);
          await _saveV4();
          if (!live()) return;
        default:
          _v4Failed = now;
          return;
      }
    }
  }

  /// Sends the days that are due, oldest first, one request each; stops at
  /// the first failure (and for the day at a 404). Only one run at a time.
  Future<void> send() => _sending ??= _send().whenComplete(() => _sending = null);

  Future<void> _send() async {
    // A run belongs to the ledger it started with: turning off replaces it,
    // so off and on again while a request waits leaves the run nothing to do.
    final epoch = _ledgerEpoch;
    bool live() => ref.mounted && state.egressing && _ledgerEpoch == epoch;
    // 知遥 Next（N1 收口）：外发需「构建期有端点 + 运行时显式授权」双条件，
    // 二者缺一即不发送（不能只看 active）。
    if (!UsageBuild.maySend || !live()) return;
    final now = _now();
    if (_failedAt case final at? when !now.isBefore(at) && now.difference(at) < retryGap) return;
    if (_closedDay == usageDay(now)) return;
    _closedDay = null;
    final due = _ledger.due(now);
    if (due.isEmpty) {
      // Days too old or given up may have gone.
      _save();
      return;
    }
    final device = _device ??= await ref.read(usageDeviceProvider)();
    if (!live()) return;
    final iid = _currentIid(now);
    final http = ref.read(usageHttpProvider);
    final endpoint = ref.read(usageEndpointProvider);
    // 知遥 Next（N1 收口）：无配置端点，或主人未显式授权外发 → 禁止发送。
    if (endpoint == null || !UsageBuild.egressAuthorized) return;
    final lang = ref.read(usageLanguageProvider)();
    for (final day in due) {
      final record = _ledger.days[day];
      if (record == null) continue;
      Map<String, Object> body() =>
          usagePayload(iid: iid, day: day, record: record, device: device, lang: lang, version: _contract);
      var payload = body();
      // The host would refuse it (400): not worth a request.
      if (usageProblem(payload, now) != null) {
        _ledger.drop(day);
        continue;
      }
      int? status;
      try {
        status = await http.post(endpoint, jsonEncode(payload), timeout: timeout);
        // A host from before v3 refuses its counts, one from before v2 the
        // model and system: the same day again one contract lower, and that
        // one for the rest of this run of the app.
        while (status == 400 && (payload['v']! as int) > 1 && live()) {
          _contract = (payload['v']! as int) - 1;
          payload = body();
          // No answer to the lower one is a failed send, not the earlier 400.
          status = null;
          status = await http.post(endpoint, jsonEncode(payload), timeout: timeout);
        }
      } catch (_) {
        // Quietly: tried again the next time the app comes to the front.
      }
      // Turned off meanwhile: everything is gone already.
      if (!live()) return;
      switch (UsageReply.of(status)) {
        case UsageReply.sent:
          _ledger.sent(day);
        case UsageReply.refused:
          _ledger.drop(day);
        case UsageReply.closed:
          _closedDay = usageDay(now);
          _save();
          return;
        case UsageReply.later:
          _ledger.failed(day);
          _failedAt = now;
          _save();
          return;
      }
    }
    _failedAt = null;
    _save();
  }

  /// The install id, a new one when there is none or it is
  /// [usageIidLifetime] old.
  String _currentIid(DateTime now) {
    final since = _iidSince;
    if (_iid == null || since == null || now.difference(since) >= usageIidLifetime) {
      _iid = newUsageIid();
      _iidSince = now;
    }
    return _iid!;
  }

  void _save() {
    _saveTimer?.cancel();
    _saveTimer = null;
    final days = _ledger.encode();
    final iid = _iid;
    final since = _iidSince;
    final failedAt = _failedAt;
    final closedDay = _closedDay;
    // Coming to the front on a day already noted changes nothing.
    final snapshot = (days, iid, since, failedAt, closedDay);
    if (snapshot == _saved) return;
    // Only the fields that changed: on Android each write commits the whole
    // preferences file, and most saves (a sent message) change just the days.
    final old = _saved;
    _saved = snapshot;
    unawaited(
      _write((prefs) async {
        if (days != old?.$1) await prefs.setString(daysKey, days);
        if (iid != null && since != null && (iid != old?.$2 || since != old?.$3)) {
          await prefs.setString(iidKey, iid);
          await prefs.setInt(iidSinceKey, since.millisecondsSinceEpoch);
        }
        if (old == null || failedAt != old.$4) {
          if (failedAt == null) {
            await prefs.remove(failedAtKey);
          } else {
            await prefs.setInt(failedAtKey, failedAt.millisecondsSinceEpoch);
          }
        }
        if (old == null || closedDay != old.$5) {
          if (closedDay == null) {
            await prefs.remove(closedDayKey);
          } else {
            await prefs.setString(closedDayKey, closedDay);
          }
        }
      }),
    );
  }

  /// Writes in the order asked, so turning off is never undone by a save
  /// that was already on its way.
  Future<void> _write(Future<void> Function(SharedPreferences prefs) body) => _writes = _writes.then((_) async {
    try {
      await body(await SharedPreferences.getInstance());
    } catch (_) {}
  });
}

final usageStatsProvider = NotifierProvider<UsageStatsController, UsageStatsState>(UsageStatsController.new);
