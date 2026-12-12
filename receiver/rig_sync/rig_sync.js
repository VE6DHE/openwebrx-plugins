/*
 * rig_sync.js - OpenWebRX+ receiver plugin
 *
 * Keeps a real transceiver and OpenWebRX+ on the same frequency and mode:
 *   Off          - do nothing
 *   Follow radio - OpenWebRX+ follows the radio's VFO
 *   Two-way      - also tunes the radio when you tune in OpenWebRX+
 *
 * Talks to rig_bridge.py (Hamlib rigctld behind a tiny localhost HTTP API),
 * so it only works in a browser on the computer the radio is connected to.
 * Everyone else never sees the control and never probes for the bridge.
 *
 * Optional settings (put in init.js BEFORE Plugins.load('rig_sync')):
 *   window.RIG_SYNC_CONFIG = { bridge: 'http://127.0.0.1:8075', name: 'FTDX3000' };
 *
 * Copyright (c) 2026 VE6DHE - License: MIT
 */
Plugins.rig_sync = Plugins.rig_sync || {};
Plugins.rig_sync.no_css = true;
Plugins.rig_sync._version = 1.1;

(function () {
  const CFG = window.RIG_SYNC_CONFIG || {};
  const BRIDGE = CFG.bridge || 'http://127.0.0.1:8075';
  const RIG_NAME = CFG.name || 'Rig';
  const POLL_MS = 400;
  const KEY = 'rig_sync_mode';

  // ---------- UI ----------
  const host = document.getElementById('openwebrx-smeter');
  if (!host) return;
  const row = document.createElement('div');
  row.style.cssText = 'margin:4px 0;font-size:12px;max-width:100%;overflow:hidden;display:none';  // shown only on the station PC
  row.innerHTML =
    '<div style="display:flex;align-items:center;gap:6px">' +
    '<span style="font-weight:bold" id="rig-sync-name"></span>' +
    '<select id="rig-sync-mode" style="font-size:12px">' +
    '<option value="off">Off</option>' +
    '<option value="follow">Follow radio</option>' +
    '<option value="two">Two-way</option>' +
    '</select></div>' +
    '<div id="rig-sync-status" style="display:block;font-family:monospace;font-weight:bold;' +
    'margin-top:3px;overflow-wrap:anywhere;min-height:1.2em"></div>';
  host.parentNode.insertBefore(row, host.nextSibling);
  row.querySelector('#rig-sync-name').textContent = RIG_NAME;
  const sel = row.querySelector('#rig-sync-mode');
  const status = row.querySelector('#rig-sync-status');

  let syncMode = 'follow';   // safe default: never tunes the radio until you pick Two-way
  try { syncMode = localStorage.getItem(KEY) || 'follow'; } catch (e) {}
  sel.value = syncMode;
  sel.onchange = function () {
    syncMode = sel.value;
    try { localStorage.setItem(KEY, syncMode); } catch (e) {}
    lastRig = null; lastOwrx = null;   // re-sync from the radio when switched on
  };

  function show(text, color) { status.textContent = text ? '● ' + text : ''; status.style.color = color; }
  function fmt(f) { return (f / 1e6).toFixed(6).replace(/(\d)(\d{3})$/, '$1.$2') + ' MHz'; }

  // ---------- mode mapping ----------
  function owrxToRig() {
    const under = UI.getUnderlying();       // set only for digital modes (e.g. FT8 -> usb)
    const mod = UI.getModulation();
    if (under) return under === 'usb' ? 'PKTUSB' : under === 'lsb' ? 'PKTLSB' : null;
    return { usb: 'USB', lsb: 'LSB', cw: 'CW', am: 'AM', sam: 'AM', nfm: 'FM', fm: 'FM' }[mod] || null;
  }
  function rigToOwrx(m) {
    if (m === 'PKTUSB' || m === 'PKTLSB') {
      const want = m === 'PKTUSB' ? 'usb' : 'lsb';
      return UI.getUnderlying() === want ? null : want;   // keep a running digimode
    }
    return { USB: 'usb', LSB: 'lsb', CW: 'cw', CWR: 'cw', AM: 'am', FM: 'nfm', FMN: 'nfm' }[m] || null;
  }

  // ---------- sync loop ----------
  let lastRig = null, lastOwrx = null, busy = false;

  function owrxState() { return { f: Math.round(UI.getFrequency()), m: owrxToRig() }; }
  function inRange(f) {
    return typeof center_freq !== 'undefined' && typeof bandwidth !== 'undefined' &&
           Math.abs(f - center_freq) < bandwidth / 2;
  }

  async function bridge(path) {
    const r = await fetch(BRIDGE + path, { cache: 'no-store' });
    return r.json();
  }

  function applyRigToOwrx(st) {
    const m = rigToOwrx(st.mode);
    if (m && m !== UI.getModulation() && m !== UI.getUnderlying()) UI.setModulation(m);
    if (inRange(st.freq)) {
      UI.setFrequency(st.freq, false);
      show(fmt(st.freq) + ' ' + st.mode, '#2a2');
    } else {
      show(fmt(st.freq) + ' ' + st.mode + ' (outside SDR range)', '#d80');
    }
  }

  async function tick() {
    if (busy || syncMode === 'off' || !UI.getDemodulator()) {
      if (syncMode === 'off') show('', '');
      return;
    }
    busy = true;
    try {
      const st = await bridge('/state');
      if (!st.ok) { show('radio not responding', '#c00'); return; }
      const ow = owrxState();

      const rigChanged = !lastRig || st.freq !== lastRig.freq || st.mode !== lastRig.mode;
      const owrxChanged = lastOwrx && (Math.abs(ow.f - lastOwrx.f) >= 10 || ow.m !== lastOwrx.m);

      if (rigChanged) {
        applyRigToOwrx(st);                       // radio wins (dial turned, or first sync)
      } else if (owrxChanged && syncMode === 'two') {
        let q = '?freq=' + ow.f;
        // CWR/FMN have no OWRX equivalent: count them as CW/FM so they aren't re-sent every retune
        const rigM = { CWR: 'CW', FMN: 'FM' }[st.mode] || st.mode;
        if (ow.m && ow.m !== rigM) q += '&mode=' + ow.m;
        const r = await bridge('/set' + q);
        if (r.ok) {
          show(fmt(ow.f) + ' ' + (ow.m || st.mode), '#2a2');
          st.freq = ow.f; if (ow.m && ow.m !== rigM) st.mode = ow.m;   // what we just set
        } else {
          show('radio refused: ' + (r.error || 'error'), '#c00');
        }
      } else if (!inRange(st.freq)) {
        show(fmt(st.freq) + ' ' + st.mode + ' (outside SDR range)', '#d80');
      } else {
        show(fmt(st.freq) + ' ' + st.mode, '#2a2');
      }
      lastRig = { freq: st.freq, mode: st.mode };
      lastOwrx = owrxState();
    } catch (e) {
      show('rig bridge not running', '#c00');
      lastRig = null; lastOwrx = null;
    } finally {
      busy = false;
    }
  }

  // ---------- show only where the radio is ----------
  // The bridge only exists on the station PC. Remote listeners (LAN devices,
  // tunnel visitors) never see this control and never poll for it.
  // - opened as localhost / 127.0.0.1: always shown (so "bridge not running" is visible)
  // - opened by LAN IP: shown if the bridge answers (re-checked every 30 s)
  // - opened by any other name (e.g. the public tunnel link): no probing at all,
  //   unless this browser was enabled once with ?rigsync=1 in the address
  //   (?rigsync=0 turns that off again)
  const h = location.hostname;
  const isLoopback = h === 'localhost' || h === '127.0.0.1' || h === '[::1]';
  const isLan = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h);
  const qp = new URLSearchParams(location.search).get('rigsync');
  try {
    if (qp === '1') localStorage.setItem('rig_sync_here', '1');
    if (qp === '0') localStorage.removeItem('rig_sync_here');
  } catch (e) {}
  let optedIn = false;
  try { optedIn = localStorage.getItem('rig_sync_here') === '1'; } catch (e) {}

  let started = false;
  function start() {
    if (started) return;
    started = true;
    row.style.display = '';
    setInterval(tick, POLL_MS);
  }
  async function probe() {
    if (started) return;
    try {
      const ctl = new AbortController();
      const t = setTimeout(function () { ctl.abort(); }, 1500);
      const r = await fetch(BRIDGE + '/state', { cache: 'no-store', signal: ctl.signal });
      clearTimeout(t);
      if (r.ok) start();
    } catch (e) { /* no bridge on this computer: stay hidden */ }
  }

  if (isLoopback || optedIn) start();
  else if (isLan) { probe(); setInterval(probe, 30000); }
})();
