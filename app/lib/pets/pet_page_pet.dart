// Independent chat/work pet selection (isolated UI patch 1/3).
//
// Pure Dart: no Flutter, no I/O. An unset per-page choice inherits the legacy
// global pet, so existing installs keep their current appearance. Setting a
// page explicitly to `noPetId` hides the pet on that page only. A stale
// choice is harmless: pack resolution already falls back when a pack is gone.

const String petPageChat = 'chat';
const String petPageWork = 'work';

/// Resolves the pack id a page should show.
///
/// [global] is the legacy `pet.pack` value; [chatOverride] and [workOverride]
/// are the independently saved per-page choices (null = inherit [global]).
String resolvePagePackId({
  required String global,
  required String? chatOverride,
  required String? workOverride,
  required String page,
}) {
  final override = switch (page) {
    petPageChat => chatOverride,
    petPageWork => workOverride,
    _ => null,
  };
  return override ?? global;
}
