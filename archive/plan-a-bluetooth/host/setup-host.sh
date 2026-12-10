#!/usr/bin/env bash
# Hamagara host setup: no GSM modem, a spare phone over Bluetooth instead.
#
# For Debian 12/13, Ubuntu 22.04/24.04 or Raspberry Pi OS (64-bit), on the always-on host.
# Installs: BlueZ, Asterisk built with chan_mobile (Bluetooth phone channel), Piper TTS,
# sox, Node.js 24, and the Hamagara Core service. Safe to run again.
#
#   sudo bash host/setup-host.sh
#
# Then follow host/README.md to pair the phone and make the first test call.
set -euo pipefail

ASTERISK_SERIES="${ASTERISK_SERIES:-22}"
PIPER_VOICE="${PIPER_VOICE:-en_US-lessac-medium}"
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/.." && pwd)"

[[ $EUID -eq 0 ]] || { echo "Run as root: sudo bash $0"; exit 1; }
step() { printf '\n==> %s\n' "$*"; }

step "System packages"
apt-get update
DEBIAN_FRONTEND=noninteractive apt-get install -y \
  build-essential pkg-config wget curl ca-certificates openssl git \
  bluez libbluetooth-dev \
  libedit-dev libjansson-dev libxml2-dev uuid-dev libsqlite3-dev libssl-dev libncurses-dev \
  sox python3-venv

step "Node.js 24"
if ! node --version 2>/dev/null | grep -Eq '^v(2[4-9]|[3-9][0-9])\.'; then
  curl -fsSL https://deb.nodesource.com/setup_24.x | bash -
  apt-get install -y nodejs
fi
node --version

step "Asterisk ${ASTERISK_SERIES} with chan_mobile"
if [[ ! -x /usr/sbin/asterisk ]]; then
  cd /usr/src
  wget -q -O "asterisk-${ASTERISK_SERIES}-current.tar.gz" \
    "https://downloads.asterisk.org/pub/telephony/asterisk/asterisk-${ASTERISK_SERIES}-current.tar.gz"
  tar xzf "asterisk-${ASTERISK_SERIES}-current.tar.gz"
  SRC="$(ls -d asterisk-"${ASTERISK_SERIES}".*/ | sort -V | tail -1)"
  cd "$SRC"
  ./configure
  make menuselect.makeopts
  # chan_mobile is an add-on: it is only offered when the BlueZ headers (libbluetooth-dev) are present.
  menuselect/menuselect --enable chan_mobile menuselect.makeopts
  make -j"$(nproc)"
  make install
  make samples   # base config files; ours replace the ones that matter below
  make config    # boot service
  ldconfig
fi
MOD="$(find /usr/lib /usr/lib64 -name chan_mobile.so -path '*asterisk/modules*' 2>/dev/null | head -1 || true)"
[[ -n $MOD ]] || { echo "chan_mobile.so was not built. Is libbluetooth-dev installed? Rebuild Asterisk."; exit 1; }
echo "Found $MOD"

step "Asterisk config for Hamagara"
BACKUP=/etc/asterisk/pre-hamagara
mkdir -p "$BACKUP"
backup() { if [[ -f /etc/asterisk/$1 && ! -f $BACKUP/$1 ]]; then cp "/etc/asterisk/$1" "$BACKUP/$1"; fi; }
for f in extensions.conf http.conf modules.conf pjsip.conf; do
  backup "$f"
  install -m 640 "$HERE/asterisk/$f" "/etc/asterisk/$f"
done
# mobile.conf holds your Bluetooth addresses: only install it the first time.
if ! grep -q '^; Hamagara' /etc/asterisk/mobile.conf 2>/dev/null; then
  backup mobile.conf
  install -m 640 "$HERE/asterisk/mobile.conf" /etc/asterisk/mobile.conf
fi
# ari.conf holds a generated password: only create it the first time.
if ! grep -q '^; Hamagara' /etc/asterisk/ari.conf 2>/dev/null; then
  backup ari.conf
  ARI_PASSWORD="$(openssl rand -hex 16)"
  sed "s/__ARI_PASSWORD__/${ARI_PASSWORD}/" "$HERE/asterisk/ari.conf" > /etc/asterisk/ari.conf
  chmod 640 /etc/asterisk/ari.conf
  echo "ARI password (put it in /opt/hamagara/core/.env as ARI_PASSWORD): ${ARI_PASSWORD}"
fi

step "Bluetooth: compat mode for chan_mobile"
# chan_mobile registers its hands-free service record through BlueZ's legacy SDP socket,
# which bluetoothd only opens with --compat.
BTD=""
for p in /usr/libexec/bluetooth/bluetoothd /usr/lib/bluetooth/bluetoothd; do
  [[ -x $p ]] && BTD=$p && break
done
[[ -n $BTD ]] || { echo "bluetoothd not found"; exit 1; }
mkdir -p /etc/systemd/system/bluetooth.service.d
cat > /etc/systemd/system/bluetooth.service.d/hamagara.conf <<EOF
[Service]
ExecStart=
ExecStart=${BTD} --compat --noplugin=sap
EOF
systemctl daemon-reload
systemctl enable bluetooth
systemctl restart bluetooth
if systemctl --user -M "${SUDO_USER:-root}@" is-active wireplumber &>/dev/null; then
  echo "NOTE: WirePlumber/PipeWire is running and may grab the phone's hands-free link."
  echo "      On a desktop OS, disable its Bluetooth support (see host/README.md, Troubleshooting)."
fi

step "Piper text-to-speech (${PIPER_VOICE})"
if [[ ! -x /opt/piper/bin/piper ]]; then
  python3 -m venv /opt/piper
  /opt/piper/bin/pip install --upgrade pip piper-tts
fi
mkdir -p /opt/piper/voices
# en_US-lessac-medium -> en/en_US/lessac/medium/en_US-lessac-medium
LOCALE="${PIPER_VOICE%%-*}"; REST="${PIPER_VOICE#*-}"
VOICE_PATH="${LOCALE%%_*}/${LOCALE}/${REST%-*}/${REST##*-}/${PIPER_VOICE}"
for ext in onnx onnx.json; do
  f="/opt/piper/voices/${PIPER_VOICE}.${ext}"
  [[ -s $f ]] || wget -q -O "$f" "https://huggingface.co/rhasspy/piper-voices/resolve/main/${VOICE_PATH}.${ext}"
done
echo "Hamagara is working." | /opt/piper/bin/piper -m "/opt/piper/voices/${PIPER_VOICE}.onnx" -f /tmp/hamagara-tts-check.wav
sox /tmp/hamagara-tts-check.wav -r 8000 -c 1 -b 16 /tmp/hamagara-tts-check-8k.wav
echo "Piper and sox OK"
rm -f /tmp/hamagara-tts-check.wav /tmp/hamagara-tts-check-8k.wav

step "Hamagara Core"
id hamagara &>/dev/null || useradd --system --home-dir /opt/hamagara --shell /usr/sbin/nologin hamagara
install -d -o hamagara -g hamagara -m 755 /opt/hamagara /var/lib/asterisk/sounds/hamagara
if [[ ! -d /opt/hamagara/core ]]; then
  cp -r "$REPO/core" /opt/hamagara/core
  rm -rf /opt/hamagara/core/node_modules /opt/hamagara/core/data
fi
install -d -o hamagara -g hamagara -m 750 /opt/hamagara/core/data
if [[ ! -f /opt/hamagara/core/.env ]]; then
  cp /opt/hamagara/core/.env.example /opt/hamagara/core/.env
  sed -i "s/^CALL_TRANSPORT=.*/CALL_TRANSPORT=asterisk/; s/^API_TOKEN=.*/API_TOKEN=$(openssl rand -hex 24)/" /opt/hamagara/core/.env
  if [[ -n ${ARI_PASSWORD:-} ]]; then
    sed -i "s/^ARI_PASSWORD=.*/ARI_PASSWORD=${ARI_PASSWORD}/" /opt/hamagara/core/.env
  fi
fi
chown -R hamagara:hamagara /opt/hamagara
chmod 600 /opt/hamagara/core/.env
# better-sqlite3 ships prebuilt binaries for linux-x64 and linux-arm64, so no compiler is needed.
(cd /opt/hamagara/core && sudo -u hamagara npm ci --omit=dev \
  && sudo -u hamagara node -e "require('better-sqlite3')(':memory:'); console.log('SQLite OK')")
install -m 644 "$HERE/systemd/hamagara-core.service" /etc/systemd/system/hamagara-core.service
systemctl daemon-reload

systemctl restart asterisk || systemctl start asterisk

cat <<'EOF'

==> Done. Next (details in host/README.md):
  1. Pair the spare phone:    bluetoothctl  (power on / scan on / pair / trust)
  2. Find its port:           sudo asterisk -rx "mobile search"
  3. Edit addresses + port:   sudo nano /etc/asterisk/mobile.conf ; sudo systemctl restart asterisk
  4. Check it is connected:   sudo asterisk -rx "mobile show devices"
  5. Set OWNER_NUMBER:        sudo nano /opt/hamagara/core/.env
  6. Start Core:              sudo systemctl enable --now hamagara-core
  7. Test call:               see host/README.md, step 6
EOF
