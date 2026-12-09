/*
 * notch_filter.js - OpenWebRX+ receiver plugin
 *
 * Browser-side audio notch filters for OpenWebRX+:
 *   Notch - one manual notch (slider 100-4000 Hz)
 *   Auto  - finds a steady tone (carrier/whistle) and follows it
 *   Comb  - finds a row of evenly spaced tones (buzz/whine from switching
 *           supplies, chargers, fences...) and notches all of them
 *
 * Runs on the demodulated audio in each listener's own browser; settings are
 * remembered per browser. No server changes needed.
 *
 * Copyright (c) 2026 VE6DHE - License: MIT
 */
Plugins.notch_filter = Plugins.notch_filter || {};
Plugins.notch_filter.no_css = true;
Plugins.notch_filter._version = 1.2;

(function () {
  var MIN_HZ = 100, MAX_HZ = 4000;
  var WIDTHS = { narrow: 30, medium: 12, wide: 5 };        // single notch Q
  var COMB_WIDTHS = { narrow: 30, medium: 15, wide: 8 };   // comb Q (gentler: many notches add up)
  var COMB_POOL = 24;                                       // max comb notches
  var COMB_LO = 150, COMB_HI = 3500;                        // comb works in the voice band
  var COMB_MIN_SPACING = 60, COMB_MAX_SPACING = 1000;
  var COMB_MIN_LINES = 4;                                   // need at least this many evenly spaced tones
  var COMB_MIN_SCORE = 7;   // dB for a STRONG tone; the spacing must come from two strong tones
  var COMB_WEAK_SCORE = 5;  // dB for a weak tone: it only counts if it sits exactly on the comb
                            // (catches weak whines with only 2 strong lines; voices still don't lock)
  var COMB_HOLD_MS = 10000;                                 // keep the comb this long after it is lost

  var st = { on: false, auto: false, freq: 1000, width: 'narrow', comb: false };
  try { Object.assign(st, JSON.parse(localStorage.getItem('notch_filter') || '{}')); } catch (e) {}
  function save() { try { localStorage.setItem('notch_filter', JSON.stringify(st)); } catch (e) {} }

  var ctx, n1, n2, combNodes = [], analyser, avg, avgSlow, timer, tick = 0;
  var comb = null;            // { spacing, offset, lines: [hz...] }
  var combLastSeen = 0, combPending = null, combPendingCount = 0;
  var COMB_CONFIRM = 3;                                     // checks (1 s apart) a new comb must hold
  var COMB_KEEP_LINES = 2;    // a locked comb is kept while at least this many of its tones are still seen
  var COMB_SWITCH_MS = 4000;  // a different comb may only replace a locked one after it is gone this long

  // ---------- UI ----------
  var css = document.createElement('style');
  css.textContent =
    '#nf-row{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin:4px 0;font-size:12px}' +
    '#nf-row .nf-btn{cursor:pointer;padding:2px 8px;border-radius:3px;background:#373737;color:#ddd;user-select:none}' +
    '#nf-row .nf-btn.on{background:#2e8b57;color:#fff}' +
    '#nf-row .nf-btn.wait{background:#8a6d1f;color:#fff}' +
    '#nf-row input[type=range]{flex:1;min-width:90px}' +
    '#nf-row select{background:#373737;color:#ddd;border:0;font-size:12px}' +
    '#nf-hz{min-width:52px;text-align:right;font-family:monospace}';
  document.head.appendChild(css);

  var row = document.createElement('div');
  row.id = 'nf-row';
  row.innerHTML =
    '<span class="nf-btn" id="nf-on" title="Notch filter on/off">Notch</span>' +
    '<span class="nf-btn" id="nf-auto" title="Find and follow a steady tone automatically">Auto</span>' +
    '<span class="nf-btn" id="nf-comb" title="Comb: find a row of evenly spaced tones (buzz/whine) and notch them all">Comb</span>' +
    '<input type="range" id="nf-freq" min="' + MIN_HZ + '" max="' + MAX_HZ + '" step="5" title="Notch pitch">' +
    '<span id="nf-hz"></span>' +
    '<select id="nf-width" title="Notch width"><option value="narrow">Narrow</option>' +
    '<option value="medium">Medium</option><option value="wide">Wide</option></select>';

  var panel = document.getElementById('openwebrx-panel-receiver');
  if (!panel) return;
  // Put it right under the NR (noise reduction) line, else at the end of the panel
  var nr = panel.querySelector('.openwebrx-nr-toggle');
  var anchor = nr && nr.closest('.openwebrx-panel-line');
  if (anchor) anchor.insertAdjacentElement('afterend', row); else panel.appendChild(row);

  var bOn = row.querySelector('#nf-on'), bAuto = row.querySelector('#nf-auto'),
      bComb = row.querySelector('#nf-comb'),
      sFreq = row.querySelector('#nf-freq'), lHz = row.querySelector('#nf-hz'),
      sWidth = row.querySelector('#nf-width');

  function refreshUI() {
    bOn.classList.toggle('on', st.on);
    bAuto.classList.toggle('on', st.auto);
    bComb.classList.toggle('on', st.comb && !!comb);
    bComb.classList.toggle('wait', st.comb && !comb);
    if (st.comb && comb) {
      bComb.textContent = 'Comb ' + Math.round(comb.spacing);
      bComb.title = 'Comb: notching ' + comb.lines.length + ' tones every ' + comb.spacing.toFixed(1) +
                    ' Hz (' + comb.lines.map(function (f) { return Math.round(f); }).join(', ') + ' Hz). Click to turn off.';
    } else {
      bComb.textContent = 'Comb';
      bComb.title = st.comb ? 'Comb: searching for a row of evenly spaced tones...' :
                              'Comb: find a row of evenly spaced tones (buzz/whine) and notch them all';
    }
    sFreq.value = st.freq;
    lHz.textContent = Math.round(st.freq) + ' Hz';
    sWidth.value = st.width;
    sFreq.disabled = st.auto;
  }

  bOn.onclick = function () { st.on = !st.on; if (!st.on) st.auto = false; apply(); };
  bAuto.onclick = function () { st.auto = !st.auto; if (st.auto) st.on = true; apply(); };
  bComb.onclick = function () { st.comb = !st.comb; comb = null; combPending = null; avgSlow = null; apply(); };
  sFreq.oninput = function () { st.freq = +sFreq.value; apply(); };
  sWidth.onchange = function () { st.width = sWidth.value; apply(); };

  // ---------- audio ----------
  function setTransparent(n) { n.type = 'peaking'; n.gain.value = 0; }   // peaking at 0 dB = no effect

  function apply() {
    refreshUI(); save();
    if (!n1) return;
    var t = ctx.currentTime, q = WIDTHS[st.width] || 30;
    [n1, n2].forEach(function (n) {
      if (st.on) n.type = 'notch'; else setTransparent(n);
      n.Q.setTargetAtTime(q, t, 0.02);
      n.frequency.setTargetAtTime(st.freq, t, 0.03);
    });
    applyComb();
  }

  function applyComb() {
    if (!combNodes.length) return;
    var t = ctx.currentTime, q = COMB_WIDTHS[st.width] || 30;
    var lines = (st.comb && comb) ? comb.lines : [];
    for (var i = 0; i < combNodes.length; i++) {
      var n = combNodes[i];
      if (i < lines.length) {
        n.type = 'notch';
        n.Q.setTargetAtTime(q, t, 0.02);
        n.frequency.setTargetAtTime(lines[i], t, 0.05);
      } else {
        setTransparent(n);
      }
    }
  }

  // Peaks in an averaged spectrum that stand well above their neighbours.
  function findPeaks(spec, hzPerBin, lo, hi, minScore) {
    var out = [];
    var a = Math.max(9, Math.ceil(lo / hzPerBin)), b = Math.min(spec.length - 9, Math.floor(hi / hzPerBin));
    for (var k = a; k < b; k++) {
      if (!(spec[k] >= spec[k - 1] && spec[k] >= spec[k + 1])) continue;
      var side = [];
      for (var d = 4; d <= 8; d++) side.push(spec[k - d], spec[k + d]);
      side.sort(function (x, y) { return x - y; });
      var score = spec[k] - side[5];
      if (score >= minScore) {
        var p = 0.5 * (spec[k - 1] - spec[k + 1]) / ((spec[k - 1] - 2 * spec[k] + spec[k + 1]) || 1);
        out.push({ f: (k + p) * hzPerBin, s: score });
      }
    }
    return out;
  }

  // Auto: average the spectrum over ~1 s; a steady tone stands far above its
  // neighbours, while speech harmonics move around and average out.
  function autoTrack(hzPerBin) {
    var pk = findPeaks(avg, hzPerBin, MIN_HZ, MAX_HZ, 12);
    if (!pk.length) return;
    pk.sort(function (x, y) { return y.s - x.s; });
    if (Math.abs(pk[0].f - st.freq) > 3) { st.freq = pk[0].f; apply(); }
  }

  // Comb: look for evenly spaced tones  f = offset + k * spacing  (the offset is
  // arbitrary because SSB shifts everything). Every pair of peaks proposes a
  // spacing (their difference, or a fraction of it); keep the spacing/offset that
  // lines up the most peaks, weighted by how strong they are.
  function combDetect(hzPerBin) {
    var pk = findPeaks(avgSlow, hzPerBin, COMB_LO, COMB_HI, Math.min(COMB_MIN_SCORE, COMB_WEAK_SCORE));
    if (pk.length < COMB_MIN_LINES) return null;
    if (pk.filter(function (p) { return p.s >= COMB_MIN_SCORE; }).length < 2) return null;
    pk.sort(function (x, y) { return y.s - x.s; });
    pk = pk.slice(0, 30);
    var tol = Math.max(4, hzPerBin * 0.9);
    var best = null;
    for (var i = 0; i < pk.length; i++) {
      for (var j = 0; j < pk.length; j++) {
        if (j === i) continue;
        var diff = pk[j].f - pk[i].f;
        if (diff <= 0) continue;
        if (pk[i].s < COMB_MIN_SCORE || pk[j].s < COMB_MIN_SCORE) continue;   // spacing from two strong tones
        for (var m = 1; m <= 4; m++) {
          var S = diff / m;
          if (S < COMB_MIN_SPACING || S > COMB_MAX_SPACING) continue;
          // score this comb anchored on peak i
          var hits = [], weight = 0, strong = 0;
          for (var q = 0; q < pk.length; q++) {
            var kf = (pk[q].f - pk[i].f) / S, kr = Math.round(kf);
            if (Math.abs(kf - kr) * S <= tol) {
              hits.push({ k: kr, f: pk[q].f });
              weight += pk[q].s - COMB_WEAK_SCORE + 1;          // weak tones add little; strong ones decide
              if (pk[q].s >= COMB_MIN_SCORE) strong++;
            }
          }
          if (hits.length < COMB_MIN_LINES || strong < 2) continue;
          // penalise tiny spacings that "explain" peaks only because they are dense
          var expected = (COMB_HI - COMB_LO) / S;
          var fill = hits.length / expected;
          var score = weight * Math.min(1, fill * 4);           // only very dense spacings are penalised
          if (!best || score > best.score) best = { score: score, hits: hits };
        }
      }
    }
    if (!best) return null;
    // least-squares fit f = a + k*S over the matched peaks
    var h = best.hits, n = h.length, sk = 0, sf = 0, skk = 0, skf = 0;
    h.forEach(function (x) { sk += x.k; sf += x.f; skk += x.k * x.k; skf += x.k * x.f; });
    var den = n * skk - sk * sk;
    if (!den) return null;
    var S2 = (n * skf - sk * sf) / den, a2 = (sf - S2 * sk) / n;
    if (!(S2 >= COMB_MIN_SPACING && S2 <= COMB_MAX_SPACING)) return null;
    // the comb continues past the peaks we saw: notch every position in the band
    var lines = [];
    var kStart = Math.ceil((COMB_LO - a2) / S2), kEnd = Math.floor((COMB_HI - a2) / S2);
    for (var k = kStart; k <= kEnd && lines.length < COMB_POOL; k++) lines.push(a2 + k * S2);
    return { spacing: S2, offset: a2, lines: lines, matched: n };
  }

  // Is the locked comb still there? Count current peaks (even weak ones) that sit on
  // its notch positions. Used to keep the lock while a voice is on top of the whine.
  function combStillThere(cmb, hzPerBin) {
    var pk = findPeaks(avgSlow, hzPerBin, COMB_LO, COMB_HI, COMB_WEAK_SCORE);
    var tol = Math.max(4, hzPerBin * 0.9), hits = 0;
    pk.forEach(function (p) {
      for (var i = 0; i < cmb.lines.length; i++) if (Math.abs(p.f - cmb.lines[i]) <= tol) { hits++; break; }
    });
    return hits >= COMB_KEEP_LINES;
  }

  function track() {
    if (!analyser || (!st.auto && !st.comb)) return;
    var bins = analyser.frequencyBinCount, cur = new Float32Array(bins);
    analyser.getFloatFrequencyData(cur);
    if (!avg) avg = Float32Array.from(cur, function (v) { return isFinite(v) ? v : -140; });
    if (!avgSlow) avgSlow = Float32Array.from(avg);
    for (var i = 0; i < bins; i++) {
      var v = isFinite(cur[i]) ? cur[i] : -140;
      avg[i] = avg[i] * 0.92 + v * 0.08;          // ~1.2 s
      avgSlow[i] = avgSlow[i] * 0.97 + v * 0.03;  // ~3 s (comb: lets speech average out)
    }
    var hzPerBin = ctx.sampleRate / analyser.fftSize;
    if (st.auto) autoTrack(hzPerBin);
    if (st.comb && (++tick % 10 === 0)) {          // comb re-check once a second
      var c = combDetect(hzPerBin), now = Date.now();
      // A real buzz keeps exactly the same spacing; a voice's pitch keeps moving.
      // So a NEW comb must be seen the same way COMB_CONFIRM checks in a row before
      // it is used. Small drift of an already-locked comb is followed at once.
      // compare the offset modulo the spacing: the same comb can be anchored on any of its tones
      var same = function (x, y, ds, da) {
        if (!x || !y || Math.abs(x.spacing - y.spacing) > ds) return false;
        var d = Math.abs(x.offset - y.offset) % x.spacing;
        return Math.min(d, x.spacing - d) <= da;
      };
      // Locked comb still visible (even under a voice)? Then keep it and ignore other combs.
      var kept = comb && combStillThere(comb, hzPerBin);
      if (kept) combLastSeen = now;
      if (c) {
        if (comb && same(c, comb, 2, 10)) {
          combLastSeen = now; combPending = null;
          if (Math.abs(c.spacing - comb.spacing) > 0.3 || Math.abs(c.offset - comb.offset) > 1.5 ||
              c.lines.length !== comb.lines.length) { comb = c; applyComb(); refreshUI(); }
        } else if (!comb || now - combLastSeen > COMB_SWITCH_MS) {
          if (same(c, combPending, 1, 3)) combPendingCount++; else { combPending = c; combPendingCount = 1; }
          if (combPendingCount >= COMB_CONFIRM) {
            comb = c; combLastSeen = now; combPending = null; applyComb(); refreshUI();
          }
        }
      } else {
        combPending = null;
      }
      if (comb && now - combLastSeen > COMB_HOLD_MS) { comb = null; applyComb(); refreshUI(); }
    }
  }

  function hook() {
    if (typeof audioEngine === 'undefined' || !audioEngine || !audioEngine.gainNode) return false;
    ctx = audioEngine.audioContext;
    var g = audioEngine.gainNode;
    n1 = ctx.createBiquadFilter();
    n2 = ctx.createBiquadFilter();     // two in series = deeper notch
    for (var i = 0; i < COMB_POOL; i++) combNodes.push(ctx.createBiquadFilter());
    analyser = ctx.createAnalyser();
    analyser.fftSize = 8192;           // ~6 Hz per bin at 48 kHz
    analyser.smoothingTimeConstant = 0;
    g.disconnect();
    var chain = [n1, n2].concat(combNodes);
    g.connect(chain[0]);
    for (var j = 0; j < chain.length - 1; j++) chain[j].connect(chain[j + 1]);
    chain[chain.length - 1].connect(ctx.destination);
    g.connect(analyser);
    combNodes.forEach(setTransparent);
    apply();
    timer = setInterval(track, 100);
    return true;
  }

  refreshUI();
  if (!hook()) {
    var poll = setInterval(function () { if (hook()) clearInterval(poll); }, 500);
  }
})();
