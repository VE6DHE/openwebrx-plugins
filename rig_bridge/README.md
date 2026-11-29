# rig_bridge.py

Companion helper for the **rig_sync** OpenWebRX+ plugin. It starts (or reuses) Hamlib `rigctld` and offers a
tiny HTTP API on **127.0.0.1 only**:

| Request | Result |
|---|---|
| `GET /state` | `{"ok":true,"freq":14074000,"mode":"USB"}` |
| `GET /set?freq=14074000` | set frequency (Hz) |
| `GET /set?mode=USB` | set mode (Hamlib name: USB LSB CW CWR AM FM FMN PKTUSB PKTLSB RTTY RTTYR) |

Safety:
* It listens on 127.0.0.1 only, so other computers can't reach it.
* Web pages can use it only from the exact addresses given with `--allow-origin`.
* Frequencies are limited to `--min-freq`..`--max-freq` (default 30 kHz – 60 MHz).
* It has no transmit/PTT commands.

```
python3 rig_bridge.py --help
```

`rig-bridge.service` is an example systemd user service.
