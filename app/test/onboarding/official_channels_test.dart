import 'package:dsh_app/runtime/runtime_bridge.dart';
import 'package:dsh_app/runtime/runtime_state.dart';
import 'package:dsh_app/state/onboarding_state.dart';
import 'package:dsh_app/state/settings_state.dart';
import 'package:dsh_app/ui/onboarding/appearance_step.dart';
import 'package:dsh_app/ui/onboarding/onboarding_flow.dart';
import 'package:dsh_app/ui/onboarding/runtime_setup_page.dart';
import 'package:dsh_app/ui/onboarding/welcome_page.dart';
import 'package:dsh_app/ui/shell/root_gate.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'local_optional_support.dart';
import 'parallel_setup_support.dart';

void main() {
  setUp(() {
    SharedPreferences.setMockInitialValues({});
    useSavedHost();
  });

  void noNotice() {
    expect(find.byKey(const ValueKey('official-channels-continue')), findsNothing);
    expect(find.text('认准官方下载渠道'), findsNothing);
  }

  group('initial onboarding does not require the retired notice', () {
    const fresh = OnboardingPrefs(loaded: true);
    const welcomeOnly = OnboardingPrefs(loaded: true, welcomeSeen: true);
    const seenAll = OnboardingPrefs(loaded: true, welcomeSeen: true, officialChannelsSeen: true);

    test('fresh and legacy notice flag both use normal setup', () {
      expect(initialOnboardingStep(status: missingStatus, hasApiKey: false, prefs: fresh), OnboardingStep.welcome);
      expect(initialOnboardingStep(status: missingStatus, hasApiKey: false, prefs: welcomeOnly), OnboardingStep.runtime);
      expect(initialOnboardingStep(status: missingStatus, hasApiKey: false, prefs: seenAll), OnboardingStep.runtime);
    });

    test('upgrade, remote host, prior setup and unpack are not blocked', () {
      expect(initialOnboardingStep(status: stoppedStatus, hasApiKey: true, prefs: welcomeOnly), isNull);
      expect(initialOnboardingStep(status: missingStatus, hasApiKey: false,
        prefs: welcomeOnly.copyWith(localDeclined: true)), isNull);
      const olderRootfs = RuntimeStatus(phase: RuntimePhase.notInstalled, bundledVersion: bundled, installedVersion: 'r4-old');
      expect(initialOnboardingStep(status: olderRootfs, hasApiKey: true, prefs: welcomeOnly), OnboardingStep.runtime);
      expect(initialOnboardingStep(status: missingStatus, hasApiKey: false,
        prefs: welcomeOnly.copyWith(setupStep: SetupStep.appearance)), OnboardingStep.appearance);
      expect(initialOnboardingStep(status: installingStatus, hasApiKey: false, prefs: welcomeOnly), OnboardingStep.runtime);
    });
  });

  test('OnboardingPrefsController persists officialChannelsSeen in SharedPreferences', () async {
    final container = ProviderContainer();
    addTearDown(container.dispose);

    container.read(onboardingPrefsProvider);
    await Future<void>.delayed(const Duration(milliseconds: 20));
    expect(container.read(onboardingPrefsProvider).loaded, isTrue);
    expect(container.read(onboardingPrefsProvider).officialChannelsSeen, isFalse);

    await container.read(onboardingPrefsProvider.notifier).markOfficialChannelsSeen();
    expect(container.read(onboardingPrefsProvider).officialChannelsSeen, isTrue);

    final reloaded = ProviderContainer();
    addTearDown(reloaded.dispose);
    reloaded.read(onboardingPrefsProvider);
    await Future<void>.delayed(const Duration(milliseconds: 20));
    expect(reloaded.read(onboardingPrefsProvider).officialChannelsSeen, isTrue);
  });

  group('RootGate genuine launch and setup', () {
    testWidgets('fresh install: welcome directly to normal runtime setup', (tester) async {
      final rig = await pumpGate(tester, prefs: const OnboardingPrefs(loaded: true));
      expect(find.byType(WelcomePage), findsOneWidget);
      await tester.tap(find.widgetWithText(FilledButton, '开始'));
      await frames(tester);
      expect(find.byType(RuntimeSetupPage), findsOneWidget);
      expect(rig.prefs.welcomeSeen, isTrue);
      // No acknowledgement is fabricated merely because the notice was removed.
      expect(rig.prefs.officialChannelsSeen, isFalse);
      noNotice();
    });

    testWidgets('existing local user lands home and auto-starts without notice', (tester) async {
      final rig = await pumpGate(tester,
        runtime: const LocalRuntimeState(loaded: true, status: stoppedStatus),
        prefs: const OnboardingPrefs(loaded: true, welcomeSeen: true),
        settings: const AppSettings(loaded: true, apiKey: 'sk-test', autoStartLocal: true));
      await frames(tester);
      expect(find.text('home'), findsOneWidget);
      expect(rig.prefs.officialChannelsSeen, isFalse);
      expect(rig.runtime.calls, ['start']);
      noNotice();
    });

    testWidgets('remote user cold launch and old notice flag do not install or interrupt', (tester) async {
      final rig = await pumpGate(tester,
        runtime: const LocalRuntimeState(loaded: true, status: missingStatus),
        prefs: const OnboardingPrefs(loaded: true, welcomeSeen: true, localDeclined: true));
      await frames(tester);
      expect(find.text('home'), findsOneWidget);
      expect(rig.prefs.officialChannelsSeen, isFalse);
      expect(rig.runtime.calls, isEmpty);
      noNotice();
    });

    testWidgets('older rootfs still upgrades', (tester) async {
      const olderRootfs = RuntimeStatus(phase: RuntimePhase.notInstalled, bundledVersion: bundled, installedVersion: 'r4-old');
      final rig = await pumpGate(tester,
        runtime: const LocalRuntimeState(loaded: true, status: olderRootfs),
        prefs: const OnboardingPrefs(loaded: true, welcomeSeen: true),
        settings: const AppSettings(loaded: true, apiKey: 'sk-test'));
      await frames(tester);
      expect(find.byType(RuntimeSetupPage), findsOneWidget);
      expect(find.text('DSH 在哪里运行？'), findsNothing);
      expect(rig.runtime.calls, ['install']);
      noNotice();
    });

    testWidgets('mid-parallel-setup resumes original step', (tester) async {
      final rig = await pumpGate(tester,
        runtime: const LocalRuntimeState(loaded: true, status: missingStatus),
        prefs: const OnboardingPrefs(loaded: true, welcomeSeen: true, setupStep: SetupStep.appearance));
      await frames(tester);
      expect(find.byType(AppearanceStepPage), findsOneWidget);
      expect(rig.prefs.setupStep, SetupStep.appearance);
      noNotice();
    });
  });
}
