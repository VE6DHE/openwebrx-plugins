---
layout: page
title: "OpenWebRX+ Receiver Plugin: Notch Filter (with Comb)"
permalink: /receiver/notch_filter
---

# Notch Filter plugin (Notch / Auto / Comb)

Browser-side audio notch filters for [OpenWebRX+](https://github.com/luarvique/openwebrx).
Adds one row under the **NR** line in the receiver panel:

![Notch filter row with Comb locked on a 275 Hz whine](notch_filter.png)

*Comb locked onto a real 80 m whine (tones every 275 Hz).*

| Control | What it does |
|---|---|
| **Notch** | One notch filter, set with the slider (100–4000 Hz). Two filter stages in series for a deep notch (about 40 dB on a centred tone). |
| **Auto** | Finds the strongest *steady* tone (carrier, heterodyne, whistle) and follows it. Speech is ignored because its pitch keeps moving. |
| **Comb** | Finds a row of **evenly spaced tones** (the "whine" or "buzz" from switching power supplies, chargers, LED drivers, fences...) and notches every one of them, up to 24 notches. It follows slow drift. |
| **Width** | Narrow / Medium / Wide notches. Start with Narrow. |

### Comb button colours
* **Grey**: off
* **Amber**: searching
* **Green "Comb 275"**: locked; the number is the tone spacing in Hz. Hover to see every notched frequency.

A new comb must be seen the same way for 3 seconds before it is used, so voices (which also have evenly
spaced harmonics, but moving ones) don't trigger it. It releases 10 s after the interference stops.

The spacing is set by two clearly audible tones (7 dB or more above the noise next to them); fainter
tones (5 dB or more) are added only when they sit exactly on that spacing. This lets Comb lock onto
weak whines where only two lines stand out, without locking onto random noise peaks.

### Measured
On a real S8 whine on 80 m (tones every 275 Hz, 3.7515 MHz LSB): **Auto/single notch about 4 dB, Comb 10–17 dB (Narrow)
and up to about 29 dB (Wide)**, with voice left mostly untouched on Narrow.

## Install

Copy the `notch_filter` folder into your OpenWebRX+ `htdocs/plugins/receiver/` folder and add to `init.js`:

```js
Plugins.load('notch_filter');
```

## Notes
* It works on the audio in **each listener's own browser**: it never changes what other listeners hear. Settings are saved per browser (localStorage).
* It needs no server changes, and works over http and https (it uses standard Web Audio `BiquadFilterNode`s).
* It removes tones only. It can't remove clicks or impulse noise; use the radio's noise blanker for those.
* After retuning in SSB the interference changes pitch: Auto and Comb follow it, a manual notch must be moved.

## License
MIT
