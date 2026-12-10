# Phase 0: telephony proof, with no modem

Goal from the spec: **your phone rings, says "press 1", and the press is logged.**

Hamagara doesn't use a GSM modem. The gateway SIM goes in a **spare phone**, and the host pairs with it over Bluetooth the way a car kit does (the Hands-Free Profile). Over that link the host can dial, answer, hang up, see the caller's number, and send and receive the call audio. Asterisk's `chan_mobile` driver handles the link, and Hamagara Core drives Asterisk.

```
Hamagara Core ──ARI──▶ Asterisk ──chan_mobile / Bluetooth──▶ spare phone (gateway SIM) ──GSM──▶ your phone
```

## What you need

| Item | Notes |
|---|---|
| Spare phone with Bluetooth | Any phone that works with a car kit: an old Android phone or a basic feature phone. It stays plugged in next to the host. |
| Gateway SIM | Same network as your own number, loaded with airtime or a voice bundle. Goes in the spare phone. |
| Host | An old laptop, mini PC or Raspberry Pi 4/5 running Debian, Ubuntu or Raspberry Pi OS (64-bit). |
| USB Bluetooth dongle (maybe) | Only if the built-in Bluetooth won't carry call audio (see Troubleshooting). The Raspberry Pi's built-in chip is the usual problem. |

## 1. Prepare the spare phone

1. Put the gateway SIM in it and make one normal call to check it works.
2. If it's an Android phone, turn off **battery optimisation** for Bluetooth and the Phone app, and turn off automatic system updates. Both can drop the Bluetooth link overnight.
3. Turn off **voicemail and call forwarding on your personal number** (usually by dialling `##002#`). Otherwise your voicemail can pick up an alarm call. Hamagara guards against this anyway: an alarm only counts as answered once you press a key.
4. Leave it on its charger. Check its battery every month or so: a battery that is always charging can swell.

## 2. Install everything on the host

Copy this repository to the host, then:

```bash
sudo bash host/setup-host.sh
```

This builds Asterisk 22 with `chan_mobile`, switches BlueZ to the mode `chan_mobile` needs, installs Piper (local speech) and Node.js 24, copies Core to `/opt/hamagara/core` and creates its `.env`. Write down the **ARI password** it prints, although it is also written into `.env` for you.

The Asterisk build takes 10 to 30 minutes on a Raspberry Pi.

## 3. Pair the phone

```bash
bluetoothctl
  power on
  agent on
  default-agent
  scan on              # wait for the phone to show up, note its address (XX:XX:...)
  pair XX:XX:XX:XX:XX:XX
  trust XX:XX:XX:XX:XX:XX
  scan off
  quit
```

Accept the pairing code on the phone, and allow access to calls if it asks.

## 4. Point Asterisk at the phone

```bash
bluetoothctl list                       # your adapter's address
sudo asterisk -rx "mobile search"       # the phone's address and Port
sudo nano /etc/asterisk/mobile.conf     # fill in both addresses and the port
sudo systemctl restart asterisk
sudo asterisk -rx "mobile show devices" # "gateway ... Connected: Yes" is what you want
```

## 5. Start Core

```bash
sudo nano /opt/hamagara/core/.env       # set OWNER_NUMBER (your personal number); HOST later for Tailscale
sudo systemctl enable --now hamagara-core
journalctl -u hamagara-core -f          # expect "Connected to Asterisk"
```

## 6. The test call

In a second terminal, on the host:

```bash
TOKEN=$(sudo grep ^API_TOKEN /opt/hamagara/core/.env | cut -d= -f2)
curl -X POST -H "Authorization: Bearer $TOKEN" http://127.0.0.1:8640/calls/test
```

Your phone rings from the gateway number. Answer, wait for "press 1", press 1. Then:

```bash
curl -H "Authorization: Bearer $TOKEN" http://127.0.0.1:8640/timeline
```

`Test call to …: answered, key 1 received` means phase 0 is done.

**Watch the spare phone during the first few calls:** check that each call actually ends on it. Core tells Asterisk to drop any call after `MAX_CALL_SECONDS` (default 5 minutes) even if Core crashes, but confirm it with your own eyes before you rely on it.

## 7. Then try an alarm

```bash
curl -X POST -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"time":"06:30","repeat":"weekdays"}' http://127.0.0.1:8640/alarms
```

## Troubleshooting

| Symptom | Likely cause and fix |
|---|---|
| `mobile show devices` says `Connected: No` | Phone not trusted, Bluetooth off on the phone, or the wrong port. Rerun `mobile search`. Check `journalctl -u bluetooth` and `/var/log/asterisk/messages`. |
| Asterisk logs "Unable to register mobile service with sdpd" | bluetoothd isn't in compat mode. Check `systemctl cat bluetooth` shows `--compat`, then `sudo systemctl restart bluetooth asterisk`. |
| The call connects but there is **no audio** in one or both directions | The Bluetooth chip routes call audio to its own pins instead of to the computer. This is common on the Raspberry Pi's built-in Bluetooth. Use a USB Bluetooth dongle (and set its address in `mobile.conf`), or try the Broadcom vendor command people report for the Pi: `sudo hcitool -i hci0 cmd 0x3f 0x1c 0x01 0x02 0x00 0x01 0x01`. |
| The other side hears white noise | Set `alignmentdetection=yes` under `[adapter]` in `mobile.conf`. |
| Answered, but `no key received` | Keypad tones aren't getting through. Press firmly and hold each key for about half a second. Check `/var/log/asterisk/messages` for DTMF lines. |
| Calls never count as answered | Some phones don't report call progress. Try `nocallsetup=yes` in the `[gateway]` section. |
| The phone keeps disconnecting | On a desktop OS, PipeWire or WirePlumber may be taking the phone's hands-free link. Turn off their Bluetooth support, or use Raspberry Pi OS Lite or a server install. Also recheck the battery settings on the phone. |
| Core logs `not connected to Asterisk` | Asterisk is down, or `ARI_PASSWORD` in `.env` doesn't match `/etc/asterisk/ari.conf`. |

Check that nothing is exposed to the network: `sudo ss -lntup | grep asterisk` should show only `127.0.0.1:8088`.
