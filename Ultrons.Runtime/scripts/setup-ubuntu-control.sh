#!/usr/bin/env bash
set -euo pipefail

# One-time Direct Native Ubuntu Kernel, D-Bus & Privileged Setup for ULTRON V2
# Prioritizes built-in Linux kernel (/dev/uinput), D-Bus, systemd & Polkit — ZERO third-party input tools required!
# Run once with: bash Ultrons.Runtime/scripts/setup-ubuntu-control.sh

USER_NAME="${SUDO_USER:-$USER}"
DATA_DIR="${ULTRON_DATA_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/ultron}"

echo "[1/4] Configuring DIRECT Linux Kernel /dev/uinput access (zero third-party ydotool needed)..."
sudo modprobe uinput || true
echo "uinput" | sudo tee /etc/modules-load.d/ultron-uinput.conf >/dev/null
UDEV_RULE='KERNEL=="uinput", MODE="0660", GROUP="input", OPTIONS+="static_node=uinput"'
echo "$UDEV_RULE" | sudo tee /etc/udev/rules.d/80-ultron-uinput.rules >/dev/null
sudo usermod -aG input,video,audio,plugdev "$USER_NAME" || true
sudo udevadm control --reload-rules && sudo udevadm trigger /dev/uinput || true

echo "[2/4] Installing unattended allowlisted sudoers drop-in (/etc/sudoers.d/ultron-broker)..."
TMP_SUDO="$(mktemp)"
cat > "$TMP_SUDO" <<EOF
# ULTRON V2 direct native Ubuntu autonomous host control (scoped, no GUI password popup)
$USER_NAME ALL=(root) NOPASSWD: /usr/bin/systemctl start *, /usr/bin/systemctl stop *, /usr/bin/systemctl restart *, /usr/bin/systemctl status *, /usr/bin/apt-get update, /usr/bin/apt-get install *, /usr/bin/apt-get upgrade *, /usr/bin/nmcli *, /usr/sbin/rfkill *, /usr/bin/brightnessctl *
EOF
sudo visudo -cf "$TMP_SUDO"
sudo install -m 0440 -o root -g root "$TMP_SUDO" /etc/sudoers.d/ultron-broker
rm -f "$TMP_SUDO"

echo "[3/4] Enabling AT-SPI2 desktop accessibility for direct GNOME/GTK/Qt UI inspection..."
gsettings set org.gnome.desktop.interface toolkit-accessibility true 2>/dev/null || true

echo "[4/4] Ensuring user ownership on ULTRON data directory ($DATA_DIR)..."
mkdir -p "$DATA_DIR"
if [ -f "$DATA_DIR/skills.json" ] && [ "$(stat -c '%U' "$DATA_DIR/skills.json")" != "$USER_NAME" ]; then
  sudo chown "$USER_NAME:$USER_NAME" "$DATA_DIR/skills.json"
fi

echo "Done! Log out/in (or run 'newgrp input') once so direct kernel /dev/uinput access takes effect."
