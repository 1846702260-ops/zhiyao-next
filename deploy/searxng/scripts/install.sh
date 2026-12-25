#!/usr/bin/env bash
# Reproducible install for the pinned SearXNG backend used by zy-life search fallback/SearXNG layer.
# Does NOT enable or start a persistent service automatically. Loopback binding only (127.0.0.1:8899).
# Usage: install.sh [TARGET_DIR]   (default: ${ZY_SEARXNG_HOME:-$HOME/.local/share/zy-searxng})
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
TARGET="${1:-${ZY_SEARXNG_HOME:-$HOME/.local/share/zy-searxng}}"
COMMIT="$(grep '^tested_commit=' "$HERE/searxng-upstream.txt" | cut -d= -f2)"
REPO="$(grep '^upstream_repo=' "$HERE/searxng-upstream.txt" | cut -d= -f2)"
echo "[zy-searxng] target=$TARGET commit=$COMMIT"
mkdir -p "$TARGET"
if [ ! -d "$TARGET/searxng/.git" ]; then
  git clone --filter=blob:none "$REPO" "$TARGET/searxng"
  git -C "$TARGET/searxng" checkout "$COMMIT"
else
  echo "[zy-searxng] source already present at $TARGET/searxng (expect commit $COMMIT)"
fi
if [ ! -x "$TARGET/searxng/.venv/bin/python" ]; then
  python3 -m venv "$TARGET/searxng/.venv"
fi
"$TARGET/searxng/.venv/bin/pip" install --disable-pip-version-check -r "$HERE/requirements.lock"
# settings with a freshly generated secret (never commit real secrets)
mkdir -p "$TARGET/config"
SECRET="$(python3 -c 'import secrets;print(secrets.token_hex(24))')"
sed "s/CHANGE_ME_GENERATE_RANDOM_ON_INSTALL/$SECRET/" "$HERE/settings.min.yml" > "$TARGET/config/settings.yml"
chmod 600 "$TARGET/config/settings.yml"
echo "[zy-searxng] installed. settings: $TARGET/config/settings.yml"
echo "[zy-searxng] loopback drill: $HERE/scripts/drill.sh start $TARGET"
echo "[zy-searxng] persistent user service (manual, optional): copy systemd/zy-searxng.service.example to ~/.config/systemd/user/zy-searxng.service, edit paths, then: systemctl --user daemon-reload && systemctl --user enable --now zy-searxng.service"
echo "[zy-searxng] host integration: set ZY_SEARXNG_URL=http://127.0.0.1:8899 in the DSH host launch env (keep proxy env cleared), then restart host."
