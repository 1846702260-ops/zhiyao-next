# Private owner-default appearance and pet

The public source and public CI ship only the inert, pre-registered
`assets/owner/default-theme.zip`, `assets/owner/default-pet.zip` and
`assets/owner/default-pet-3d.zip` placeholders. It is not an example theme.
Do not place a personal theme archive, fonts, artwork, screenshot or token
in the public repository, Actions inputs, artifacts or logs.

A previously selected or reset appearance is retained on upgrade.
On an unconfigured fresh install, the existing ThemeLibrary validates and
installs the private theme without replacing any locally edited same-ID
theme. If absent or invalid, the app uses its original default. Importing
a theme in Settings and selecting it is still supported everywhere, even
when no privately personalized IPA was made. The owner's explicit preset,
custom color, wallpaper, theme or reset choice persists. Older installations
with onboarding or existing appearance preferences and no theme are
conservatively preserved because old versions did not store a reset flag.

Only in a private local environment, after validating the archive in the
app's existing theme import path and obtaining the unsigned IPA and both
expected SHA256 values:

```sh
python3 tooling/ios/inject-owner-default-theme.py \
  --source-ipa /private/unsigned.ipa \
  --theme-zip /private/owner-theme.zip \
  --pet-zip /private/owner-pet.zip \
  --pet-3d-zip /private/owner-pet-3d.zip \
  --output-ipa /private/final-personalized.ipa \
  --source-sha256 <expected-public-build-sha256> \
  --theme-sha256 <expected-owner-theme-sha256> \
  --pet-sha256 <expected-owner-pet-sha256> \
  --pet-3d-sha256 <expected-owner-pet-3d-sha256>
```

Each ZIP and expected SHA pair is optional individually; at least one pair is
required. An injection changes exactly the declared one, two or three entries
in one operation. Both pet archives must have distinct native library IDs. The existing theme-only CLI remains compatible
with previously generated single-slot ready archives; V2 dual-slot archives
remain compatible, but a 3D pet requires a verified V3 source. The pet ZIP must pass
the native PetLibrary validation in advance; the injector additionally checks
manifest, schema/version, referenced sheet bounds, paths, CRC and SHA256.

The macOS unsigned build hard-checks all three exact public placeholders in
source and staged archive, fully decodes AssetManifest.bin for all three keys,
and refuses a signed main Runner. It then copies
App.framework outside the staged Payload and removes only Flutter's generated
ad-hoc signature, verifying unsigned status, architecture and linkage. Only
success creates a shared version-3 readiness marker and replaces that single staged framework.
If this optional operation fails or a developer signature is present, the
original framework is preserved untouched and the archive logs
`ownerThemeSlot=unavailable`: do not inject; use Settings theme/pet import instead.
The actual macOS gate must pass before private personalization. Never remove
a vendor or developer signature.

The command refuses already personalized or signed app/framework bundles,
unsafe ZIP paths, wrong hashes, unregistered assets, and missing readiness
markers. It verifies CRC, every untouched member's streamed SHA256 and its
layout, mode, compression and other archive metadata. The private output is mode 0600
and reported with a new SHA256; sign only this resulting IPA after
personalization and verify against its new digest. Keep the input build
and original owner archive intact. The public artifact's SHA must never
be presented as the personalized IPA's hash. Distribute only within the
owner's authorized personal/private workflow; a private installation does
not establish rights to redistribute another author's creative assets.
