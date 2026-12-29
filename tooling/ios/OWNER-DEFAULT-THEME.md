# Private owner-default appearance

The public source and public CI ship only the inert, pre-registered
`assets/owner/default-theme.zip` placeholder. It is not an example theme.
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
  --output-ipa /private/final-personalized.ipa \
  --source-sha256 <expected-public-build-sha256> \
  --theme-sha256 <expected-owner-archive-sha256>
```

The macOS unsigned build hard-checks the exact 39-byte public placeholder in
source and staged archive, and refuses a signed main Runner. It then copies
App.framework outside the staged Payload and removes only Flutter's generated
ad-hoc signature, verifying unsigned status, architecture and linkage. Only
success creates a readiness marker and replaces that single staged framework.
If this optional operation fails or a developer signature is present, the
original framework is preserved untouched and the archive logs
`ownerThemeSlot=unavailable`: do not inject; use Settings theme import instead.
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
