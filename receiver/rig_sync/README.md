---
layout: page
title: "OpenWebRX+ Receiver Plugin: Rig Sync"
permalink: /receiver/rig_sync
---

# Rig Sync plugin

Keeps a **real transceiver** and **OpenWebRX+** on the same frequency and mode, using
[Hamlib](https://hamlib.github.io/) (so it works with hundreds of radios).

```
Rig  [Two-way ▾]
● 14.074.000 MHz USB
```

| Mode | What happens |
|---|---|
| **Off** | Nothing |
| **Follow radio** (default) | Turn the radio's dial and the OpenWebRX+ receiver follows. |
| **Two-way** | Also: tune in OpenWebRX+ (click the waterfall, bookmarks, DX spots...) and the radio follows. |

It never transmits (it only sets frequency and mode).

## How it works / who sees it

The plugin talks to **`rig_bridge.py`**, a small helper that runs on the computer the radio is
plugged into and only listens on `127.0.0.1`. So:

* **On the station computer** the control appears and works.
* **Everyone else** (other LAN devices, internet listeners) never sees the control, and their browser never probes for the bridge.
  * On a page opened as `localhost`/`127.0.0.1` it is always shown.
  * On a LAN IP it is shown only if the bridge answers.
  * On any other hostname (e.g. a public tunnel/domain) it is hidden unless that browser was enabled once by opening the page with `?rigsync=1` (`?rigsync=0` turns that off again).

## Install

1. **Bridge** (on the station computer; needs Python 3 and Hamlib's `rigctld`). See [`rig_bridge/`](../../rig_bridge/):
   ```sh
   python3 rig_bridge.py --model 1037 --device /dev/ttyUSB0 --baud 38400 \
       --allow-origin http://localhost:8073
   ```
   * `--model`: Hamlib model number (`rigctl -l | grep -i yaesu`)
   * `--allow-origin`: **every address you open OpenWebRX+ with** on that computer (e.g. also `http://192.168.1.10:8073` or `https://your.domain`). Pages from other addresses are refused.
   * Already run rigctld (for logging software etc.)? Use `--use-rigctld 127.0.0.1:4532` instead of `--model/--device`.
   * A systemd user-service example is included.
2. **Plugin**: copy the `rig_sync` folder into OpenWebRX+ `htdocs/plugins/receiver/` and add to `init.js`:
   ```js
   // optional, before loading:
   window.RIG_SYNC_CONFIG = { name: 'FTDX3000' };   // label shown; bridge: 'http://127.0.0.1:8075'
   Plugins.load('rig_sync');
   ```

## Notes
* The OpenWebRX+ receiver can only follow within the current profile's bandwidth; outside it the status shows *(outside SDR range)*.
* Only one program can own a radio's CAT port. If other software needs CAT too, let it use the same rigctld.
* Mode mapping: USB/LSB/CW/AM/FM, and digital modes (FT8 etc.) map to PKTUSB/PKTLSB.

## License
MIT
