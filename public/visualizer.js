// Real-time Web Audio API + Cozy 2D Generative Audio Visualizer (Ultra-Low GPU: Dirty-Rect + Zero shadowBlur + Zero lighter read-back)
window.AuraVisualizer = (() => {
  const canvas = document.getElementById("visualizer-canvas");
  const ctx = canvas.getContext("2d", { alpha: true });

  let width = 0;
  let height = 0;
  let style = "bars"; // none | bars | wave | ring | mirror
  let opacity = 0.75;
  let accentRGB = "30, 215, 96";
  let palette = {
    primary: [30, 215, 96],
    secondary: [110, 235, 190],
    pastel: [200, 255, 230],
  };
  let isPlaying = false;
  let useRealAudio = false;
  let ecoMode = false;
  let windowActive = true;
  let rafId = 0;
  let lastFrameTime = 0;
  let idleFramesLeft = 0;
  let needsFullClear = true;

  let audioCtx = null;
  let analyser = null;
  let sourceNode = null;
  let eqFilters = []; // 5-band: 60Hz, 230Hz, 910Hz, 3600Hz, 14000Hz
  let dryGain = null;
  let wetGain = null;
  let convolver = null;
  let reverbAmount = Number(localStorage.getItem("haefm_reverb_v1") || "0");
  let currentEqPreset = localStorage.getItem("haefm_eq_v1") || "flat";
  let dataArray = new Uint8Array(128);

  const EQ_BANDS = [
    { freq: 60, type: "lowshelf", label: "60Hz" },
    { freq: 230, type: "peaking", label: "230Hz" },
    { freq: 910, type: "peaking", label: "910Hz" },
    { freq: 3600, type: "peaking", label: "3.6kHz" },
    { freq: 14000, type: "highshelf", label: "14kHz" },
  ];

  const EQ_PRESETS = {
    flat: [0, 0, 0, 0, 0],
    bass: [7.5, 5.0, -1.5, 1.5, 2.5],
    vocal: [-2.0, -0.5, 5.0, 4.0, 1.5],
    lofi: [4.5, 2.5, 0.5, -4.0, -6.5],
    pop: [2.5, 1.5, 2.5, 3.0, 2.0],
    edm: [6.5, 4.0, -2.0, 3.5, 5.0],
    ballad: [1.5, 2.0, 3.5, 2.0, 1.0],
    acoustic: [2.0, 1.0, 2.5, 3.5, 4.0],
  };

  let eqGains = (() => {
    try {
      const saved = JSON.parse(localStorage.getItem("haefm_eq_gains_v1") || "null");
      if (Array.isArray(saved) && saved.length === 5) return saved.map((n) => Math.max(-12, Math.min(12, Number(n) || 0)));
    } catch (_) {}
    return [...(EQ_PRESETS[currentEqPreset] || EQ_PRESETS.flat)];
  })();

  function syncEqFilters() {
    eqFilters.forEach((f, idx) => {
      if (f) f.gain.value = eqGains[idx] || 0;
    });
  }

  function applyEqGains(preset) {
    if (EQ_PRESETS[preset]) {
      currentEqPreset = preset;
      eqGains = [...EQ_PRESETS[preset]];
    } else {
      currentEqPreset = "custom";
    }
    localStorage.setItem("haefm_eq_v1", currentEqPreset);
    localStorage.setItem("haefm_eq_gains_v1", JSON.stringify(eqGains));
    syncEqFilters();
  }

  function setEqBand(index, gainDb) {
    if (index < 0 || index >= 5) return;
    eqGains[index] = Math.max(-12, Math.min(12, Number(gainDb) || 0));
    currentEqPreset = "custom";
    localStorage.setItem("haefm_eq_v1", "custom");
    localStorage.setItem("haefm_eq_gains_v1", JSON.stringify(eqGains));
    syncEqFilters();
  }

  function buildReverbImpulse(ctxAudio, duration = 2.6, decay = 2.4) {
    const rate = ctxAudio.sampleRate;
    const len = Math.floor(rate * duration);
    const impulse = ctxAudio.createBuffer(2, len, rate);
    for (let ch = 0; ch < 2; ch++) {
      const data = impulse.getChannelData(ch);
      for (let i = 0; i < len; i++) {
        data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay);
      }
    }
    return impulse;
  }

  function applyReverbMix(amount) {
    reverbAmount = Math.max(0, Math.min(0.85, Number(amount) || 0));
    localStorage.setItem("haefm_reverb_v1", String(reverbAmount));
    if (dryGain && wetGain) {
      dryGain.gain.value = 1 - reverbAmount * 0.35;
      wetGain.gain.value = reverbAmount;
    }
  }

  let simData = new Float32Array(64);
  let peaks = new Float32Array(64);
  let t = 0;
  let smoothBass = 0;

  const ringSparks = [];
  const bubbles = [];

  function rgbToHsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    let h = 0, s = 0, l = (max + min) / 2;
    if (max !== min) {
      const d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h /= 6;
    }
    return [h, s, l];
  }

  function hslToRgb(h, s, l) {
    h = ((h % 1) + 1) % 1;
    const hue2rgb = (p, q, x) => {
      if (x < 0) x += 1;
      if (x > 1) x -= 1;
      if (x < 1 / 6) return p + (q - p) * 6 * x;
      if (x < 1 / 2) return q;
      if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
      return p;
    };
    let r, g, b;
    if (s === 0) {
      r = g = b = l;
    } else {
      const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
      const p = 2 * l - q;
      r = hue2rgb(p, q, h + 1 / 3);
      g = hue2rgb(p, q, h);
      b = hue2rgb(p, q, h - 1 / 3);
    }
    return [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255)];
  }

  function updatePalette(rgbStr) {
    const parts = (rgbStr || "30, 215, 96").split(",").map((n) => Math.max(0, Math.min(255, Number(n.trim()) || 0)));
    const [r, g, b] = parts.length === 3 ? parts : [30, 215, 96];
    const [h, s, l] = rgbToHsl(r, g, b);
    const secondary = s < 0.12
      ? [186, 215, 255]
      : hslToRgb(h + 0.09, Math.min(0.95, s + 0.08), Math.min(0.78, l + 0.08));
    const pastel = s < 0.12
      ? [248, 250, 252]
      : hslToRgb(h - 0.06, Math.min(0.9, s * 0.85), Math.min(0.88, Math.max(0.72, l + 0.18)));
    palette = { primary: [r, g, b], secondary, pastel };
  }

  function rgba(arr, a) {
    return `rgba(${arr[0]}, ${arr[1]}, ${arr[2]}, ${a})`;
  }

  function resize() {
    // 1x native display pixels: indistinguishable for glowing waves/bars, cuts GPU pixel fill by 36-75%
    width = canvas.width = window.innerWidth;
    height = canvas.height = window.innerHeight;
    needsFullClear = true;
    if (style !== "none" && windowActive) {
      idleFramesLeft = Math.max(idleFramesLeft, 2);
      ensureLoop();
    }
  }

  function connectAudioElement(audioEl) {
    if (sourceNode) return;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      audioCtx = new AudioCtx();
      analyser = audioCtx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.82;

      eqFilters = EQ_BANDS.map((b, i) => {
        const f = audioCtx.createBiquadFilter();
        f.type = b.type;
        f.frequency.value = b.freq;
        if (b.type === "peaking") f.Q.value = 1.05;
        f.gain.value = eqGains[i] || 0;
        return f;
      });

      dryGain = audioCtx.createGain();
      wetGain = audioCtx.createGain();
      convolver = audioCtx.createConvolver();
      convolver.buffer = buildReverbImpulse(audioCtx, 2.6, 2.4);

      sourceNode = audioCtx.createMediaElementSource(audioEl);
      let node = sourceNode;
      eqFilters.forEach((f) => {
        node.connect(f);
        node = f;
      });
      // Split dry + lush reverb wet path into analyser -> destination
      node.connect(dryGain);
      dryGain.connect(analyser);
      node.connect(convolver);
      convolver.connect(wetGain);
      wetGain.connect(analyser);
      analyser.connect(audioCtx.destination);

      syncEqFilters();
      applyReverbMix(reverbAmount);
      dataArray = new Uint8Array(analyser.frequencyBinCount);
    } catch (e) {
      console.warn("Web Audio API init skipped:", e);
    }
  }

  function resumeAudioContext() {
    if (audioCtx && audioCtx.state === "suspended") {
      audioCtx.resume().catch(() => {});
    }
  }

  function getSpectrum(dt) {
    const count = 64;
    if (useRealAudio && analyser && isPlaying) {
      analyser.getByteFrequencyData(dataArray);
      for (let i = 0; i < count; i++) {
        const raw = dataArray[i] / 255;
        const shaped = Math.pow(raw, 0.92);
        simData[i] += (shaped - simData[i]) * 0.35;
      }
    } else {
      t += (isPlaying ? 0.068 : 0.012) * dt;
      const kick = isPlaying ? Math.pow(Math.max(0, Math.sin(t * 2.1)), 5) * 0.55 : 0;
      const snare = isPlaying ? Math.pow(Math.max(0, Math.sin(t * 1.05 + 1.5)), 6) * 0.35 : 0;
      const swell = isPlaying ? 0.5 + 0.5 * Math.sin(t * 0.42) : 0;

      for (let i = 0; i < count; i++) {
        const norm = i / count;
        let target;
        if (isPlaying) {
          const bassBand = Math.exp(-norm * 4.5) * (0.28 + kick + 0.16 * Math.sin(t * 1.4 + i * 0.25));
          const midBand = Math.exp(-Math.pow((norm - 0.38) * 3.2, 2)) * (0.22 + snare + 0.26 * Math.abs(Math.sin(t * 1.25 + i * 0.37)) * (0.65 + 0.35 * swell));
          const highBand = Math.exp(-Math.pow((norm - 0.78) * 3.0, 2)) * (0.14 + 0.24 * Math.abs(Math.cos(t * 2.05 - i * 0.45)));
          target = Math.min(1, bassBand + midBand + highBand);
        } else {
          target = 0.03 + 0.015 * Math.sin(t * 1.2 + i * 0.28);
        }
        simData[i] += (target - simData[i]) * Math.min(1, 0.18 * dt);
      }
    }

    let bassSum = 0;
    for (let i = 0; i < 8; i++) bassSum += simData[i];
    const bassNow = bassSum / 8;
    smoothBass += (bassNow - smoothBass) * Math.min(1, 0.22 * dt);

    for (let i = 0; i < count; i++) {
      if (simData[i] >= peaks[i]) peaks[i] = simData[i];
      else peaks[i] = Math.max(simData[i], peaks[i] - 0.0085 * dt);
    }
    return simData;
  }

  // 1. GLOW BARS (Batched paths + shared gradients + dirty-rect clearing)
  function drawGlowBars(spec) {
    const barCount = Math.min(48, Math.max(24, Math.floor(width / 28)));
    const totalW = Math.min(width * 0.92, barCount * 22);
    const startX = (width - totalW) / 2;
    const step = totalW / barCount;
    const barW = Math.max(5, step * 0.56);
    const baseY = height - 88;
    const maxH = Math.min(230, height * 0.28);

    const barGrad = ctx.createLinearGradient(0, baseY - maxH, 0, baseY);
    barGrad.addColorStop(0, rgba(palette.pastel, 0.96));
    barGrad.addColorStop(0.5, rgba(palette.primary, 0.88));
    barGrad.addColorStop(1, rgba(palette.secondary, 0.22));

    const refGrad = ctx.createLinearGradient(0, baseY + 4, 0, baseY + 4 + maxH * 0.32);
    refGrad.addColorStop(0, rgba(palette.primary, 0.24));
    refGrad.addColorStop(1, rgba(palette.primary, 0));

    // Precompute bar geometry once
    const xs = new Float32Array(barCount);
    const hs = new Float32Array(barCount);
    const pks = new Float32Array(barCount);
    for (let i = 0; i < barCount; i++) {
      const idx = Math.floor((Math.abs(i - (barCount - 1) / 2) / ((barCount - 1) / 2)) * 44);
      xs[i] = startX + i * step + (step - barW) / 2;
      hs[i] = Math.max(6, spec[idx] * maxH);
      pks[i] = baseY - Math.max(10, peaks[idx] * maxH) - 7;
    }

    // 4 batched fill() calls total for all 48 bars instead of 192 draw calls!
    ctx.fillStyle = rgba(palette.primary, 0.22);
    ctx.beginPath();
    for (let i = 0; i < barCount; i++) {
      ctx.roundRect(xs[i] - 3, baseY - hs[i] - 3, barW + 6, hs[i] + 4, (barW + 6) / 2);
    }
    ctx.fill();

    ctx.fillStyle = barGrad;
    ctx.beginPath();
    for (let i = 0; i < barCount; i++) {
      ctx.roundRect(xs[i], baseY - hs[i], barW, hs[i], barW / 2);
    }
    ctx.fill();

    ctx.fillStyle = rgba(palette.pastel, 0.94);
    const dotR = Math.max(2.2, barW * 0.34);
    ctx.beginPath();
    for (let i = 0; i < barCount; i++) {
      ctx.moveTo(xs[i] + barW / 2 + dotR, pks[i]);
      ctx.arc(xs[i] + barW / 2, pks[i], dotR, 0, Math.PI * 2);
    }
    ctx.fill();

    ctx.fillStyle = refGrad;
    ctx.beginPath();
    for (let i = 0; i < barCount; i++) {
      ctx.roundRect(xs[i], baseY + 4, barW, hs[i] * 0.32, barW / 2);
    }
    ctx.fill();
  }

  // 2. AURORA SILK (3 silky luminous ribbons, fast source-over blending — ZERO lighter read-back!)
  function drawAuroraSilk(spec) {
    const baseY = height * 0.72;
    const layers = [
      { color: palette.secondary, amp: 135, speed: 0.74, freq: 1.5, phase: 0.0, alpha: 0.38, width: 2.2 },
      { color: palette.primary, amp: 162, speed: 0.98, freq: 2.1, phase: 1.4, alpha: 0.52, width: 2.6 },
      { color: palette.pastel, amp: 112, speed: 1.32, freq: 2.8, phase: 2.8, alpha: 0.62, width: 2.0 },
    ];

    const pts = ecoMode ? 40 : 54;
    layers.forEach((layer, li) => {
      const points = [];
      for (let i = 0; i <= pts; i++) {
        const u = i / pts;
        const x = u * width;
        const env = Math.pow(Math.sin(u * Math.PI), 1.45);
        const specIdx = Math.min(63, Math.floor(Math.abs(u - 0.5) * 2 * 48));
        const energy = 0.12 + spec[specIdx] * 0.9 + smoothBass * 0.35;
        const waveY =
          Math.sin(u * Math.PI * 2 * layer.freq + t * layer.speed + layer.phase) *
          layer.amp * env * energy;
        const subWave =
          Math.cos(u * Math.PI * 3.5 - t * (layer.speed * 0.7) + li) *
          (layer.amp * 0.25) * env * energy;
        points.push([x, baseY + waveY + subWave]);
      }

      // Soft translucent fill under silk curve (fast source-over)
      ctx.beginPath();
      ctx.moveTo(0, height);
      ctx.lineTo(points[0][0], points[0][1]);
      for (let i = 1; i < points.length; i++) {
        const xc = (points[i - 1][0] + points[i][0]) / 2;
        const yc = (points[i - 1][1] + points[i][1]) / 2;
        ctx.quadraticCurveTo(points[i - 1][0], points[i - 1][1], xc, yc);
      }
      ctx.lineTo(width, height);
      ctx.closePath();

      const fillGrad = ctx.createLinearGradient(0, baseY - layer.amp, 0, height);
      fillGrad.addColorStop(0, rgba(layer.color, layer.alpha * 0.42));
      fillGrad.addColorStop(0.6, rgba(layer.color, layer.alpha * 0.12));
      fillGrad.addColorStop(1, rgba(layer.color, 0));
      ctx.fillStyle = fillGrad;
      ctx.fill();

      // 2-pass luminous silk crest (wide soft halo + bright core)
      ctx.beginPath();
      ctx.moveTo(points[0][0], points[0][1]);
      for (let i = 1; i < points.length; i++) {
        const xc = (points[i - 1][0] + points[i][0]) / 2;
        const yc = (points[i - 1][1] + points[i][1]) / 2;
        ctx.quadraticCurveTo(points[i - 1][0], points[i - 1][1], xc, yc);
      }
      ctx.strokeStyle = rgba(layer.color, layer.alpha * 0.34);
      ctx.lineWidth = layer.width + 6;
      ctx.stroke();

      ctx.strokeStyle = rgba(layer.color, Math.min(1, layer.alpha + 0.32));
      ctx.lineWidth = layer.width;
      ctx.stroke();

      if (li === 2 && isPlaying) {
        ctx.fillStyle = rgba(palette.pastel, 0.88);
        ctx.beginPath();
        for (let i = 8; i < points.length - 8; i += 6) {
          const r = 1.6 + spec[i % 48] * 2.4;
          ctx.moveTo(points[i][0] + r, points[i][1] - 4);
          ctx.arc(points[i][0], points[i][1] - 4, r, 0, Math.PI * 2);
        }
        ctx.fill();
      }
    });
  }

  // 3. HALO PULSE (Fast source-over + batched petals & sparks)
  function drawHaloPulse(spec) {
    let cx = width / 2;
    let cy = height * 0.46;
    let baseR = Math.min(width, height) * 0.17;

    const zenOverlay = document.getElementById("zen-overlay");
    const zenCover = document.getElementById("zen-cover");
    if (zenOverlay && !zenOverlay.classList.contains("hidden") && zenCover) {
      const rect = zenCover.getBoundingClientRect();
      if (rect.width > 40) {
        cx = rect.left + rect.width / 2;
        cy = rect.top + rect.height / 2;
        baseR = rect.width / 2 + 16;
      }
    }

    const pulseR = baseR + smoothBass * 14;

    const aura = ctx.createRadialGradient(cx, cy, baseR * 0.65, cx, cy, pulseR + 125);
    aura.addColorStop(0, rgba(palette.primary, 0.24 + smoothBass * 0.2));
    aura.addColorStop(0.55, rgba(palette.secondary, 0.1 + smoothBass * 0.1));
    aura.addColorStop(1, rgba(palette.primary, 0));
    ctx.fillStyle = aura;
    ctx.beginPath();
    ctx.arc(cx, cy, pulseR + 125, 0, Math.PI * 2);
    ctx.fill();

    const segs = 56;
    const ringPts = [];
    for (let i = 0; i < segs; i++) {
      const angle = (i / segs) * Math.PI * 2 - Math.PI / 2;
      const sym = i < segs / 2 ? i : segs - i;
      const v = spec[Math.min(48, Math.floor((sym / (segs / 2)) * 42))];
      const r = pulseR + 8 + v * 68;
      ringPts.push([cx + Math.cos(angle) * r, cy + Math.sin(angle) * r]);
    }

    ctx.beginPath();
    for (let i = 0; i < segs; i++) {
      const cur = ringPts[i];
      const next = ringPts[(i + 1) % segs];
      const mx = (cur[0] + next[0]) / 2;
      const my = (cur[1] + next[1]) / 2;
      if (i === 0) {
        const prev = ringPts[segs - 1];
        ctx.moveTo((prev[0] + cur[0]) / 2, (prev[1] + cur[1]) / 2);
      }
      ctx.quadraticCurveTo(cur[0], cur[1], mx, my);
    }
    ctx.closePath();
    ctx.fillStyle = rgba(palette.primary, 0.1);
    ctx.fill();
    ctx.strokeStyle = rgba(palette.pastel, 0.28);
    ctx.lineWidth = 7;
    ctx.stroke();
    ctx.strokeStyle = rgba(palette.pastel, 0.82);
    ctx.lineWidth = 2.2;
    ctx.stroke();

    const petalGrad = ctx.createRadialGradient(cx, cy, pulseR, cx, cy, pulseR + 82);
    petalGrad.addColorStop(0, rgba(palette.secondary, 0.42));
    petalGrad.addColorStop(0.55, rgba(palette.primary, 0.88));
    petalGrad.addColorStop(1, rgba(palette.pastel, 0.98));

    const petals = 56;
    ctx.lineCap = "round";
    ctx.strokeStyle = petalGrad;
    ctx.lineWidth = 3.5;
    ctx.beginPath();
    for (let i = 0; i < petals; i++) {
      const angle = (i / petals) * Math.PI * 2 - Math.PI / 2;
      const sym = i < petals / 2 ? i : petals - i;
      const v = spec[Math.min(48, Math.floor((sym / (petals / 2)) * 44))];
      const barLen = 6 + v * 74;
      const ca = Math.cos(angle), sa = Math.sin(angle);
      ctx.moveTo(cx + ca * (pulseR + 2), cy + sa * (pulseR + 2));
      ctx.lineTo(cx + ca * (pulseR + 2 + barLen), cy + sa * (pulseR + 2 + barLen));
    }
    ctx.stroke();

    if (isPlaying && smoothBass > 0.24 && ringSparks.length < 32 && Math.random() < 0.4) {
      const ang = Math.random() * Math.PI * 2;
      const spd = 0.7 + Math.random() * 1.4 + smoothBass * 1.6;
      ringSparks.push({
        x: cx + Math.cos(ang) * (pulseR + 12),
        y: cy + Math.sin(ang) * (pulseR + 12),
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        r: 1.5 + Math.random() * 2.5,
        life: 1,
        decay: 0.015 + Math.random() * 0.015,
      });
    }

    if (ringSparks.length) {
      ctx.fillStyle = rgba(palette.pastel, 0.88);
      ctx.beginPath();
      for (let i = ringSparks.length - 1; i >= 0; i--) {
        const s = ringSparks[i];
        s.x += s.vx;
        s.y += s.vy;
        s.life -= s.decay;
        if (s.life <= 0) {
          ringSparks.splice(i, 1);
          continue;
        }
        const rr = s.r * s.life;
        ctx.moveTo(s.x + rr, s.y);
        ctx.arc(s.x, s.y, rr, 0, Math.PI * 2);
      }
      ctx.fill();
    }
  }

  // 4. BUBBLE MIRROR (Batched paths + fast source-over)
  function drawBubbleMirror(spec) {
    const half = 24;
    const midX = width / 2;
    const midY = height * 0.7;
    const span = Math.min(width * 0.44, 520);
    const step = span / half;
    const barW = Math.max(5, step * 0.56);

    const lineGrad = ctx.createLinearGradient(midX - span, midY, midX + span, midY);
    lineGrad.addColorStop(0, rgba(palette.primary, 0));
    lineGrad.addColorStop(0.5, rgba(palette.pastel, 0.5));
    lineGrad.addColorStop(1, rgba(palette.primary, 0));
    ctx.strokeStyle = lineGrad;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(midX - span, midY);
    ctx.lineTo(midX + span, midY);
    ctx.stroke();

    const grad = ctx.createLinearGradient(0, midY - 75, 0, midY + 75);
    grad.addColorStop(0, rgba(palette.pastel, 0.94));
    grad.addColorStop(0.5, rgba(palette.primary, 0.86));
    grad.addColorStop(1, rgba(palette.secondary, 0.88));

    // 2 batched fill() calls for all 48 mirrored pills
    ctx.fillStyle = rgba(palette.primary, 0.22);
    ctx.beginPath();
    for (let i = 0; i < half; i++) {
      const h = Math.max(8, spec[Math.floor((i / half) * 44)] * 150);
      const xRight = midX + i * step + (step - barW) / 2;
      const xLeft = midX - (i + 1) * step + (step - barW) / 2;
      ctx.roundRect(xRight - 2.5, midY - h / 2 - 2, barW + 5, h + 4, (barW + 5) / 2);
      ctx.roundRect(xLeft - 2.5, midY - h / 2 - 2, barW + 5, h + 4, (barW + 5) / 2);
    }
    ctx.fill();

    ctx.fillStyle = grad;
    ctx.beginPath();
    for (let i = 0; i < half; i++) {
      const h = Math.max(8, spec[Math.floor((i / half) * 44)] * 150);
      const xRight = midX + i * step + (step - barW) / 2;
      const xLeft = midX - (i + 1) * step + (step - barW) / 2;
      ctx.roundRect(xRight, midY - h / 2, barW, h, barW / 2);
      ctx.roundRect(xLeft, midY - h / 2, barW, h, barW / 2);
    }
    ctx.fill();

    if (isPlaying && bubbles.length < 22 && Math.random() < 0.2 + smoothBass * 0.3) {
      const offset = (Math.random() * 2 - 1) * span * 0.9;
      bubbles.push({
        x: midX + offset,
        y: midY - 10 - Math.random() * 30,
        vy: -(0.6 + Math.random() * 1.1 + smoothBass * 0.9),
        drift: (Math.random() - 0.5) * 0.6,
        phase: Math.random() * Math.PI * 2,
        r: 4 + Math.random() * 9 + smoothBass * 5,
        life: 1,
        decay: 0.008 + Math.random() * 0.007,
        color: Math.random() > 0.5 ? palette.pastel : palette.secondary,
      });
    }

    for (let i = bubbles.length - 1; i >= 0; i--) {
      const b = bubbles[i];
      b.y += b.vy;
      b.x += Math.sin(t * 1.4 + b.phase) * 0.55 + b.drift;
      b.life -= b.decay;
      if (b.life <= 0) {
        bubbles.splice(i, 1);
        continue;
      }
      ctx.fillStyle = rgba(b.color, b.life * 0.22);
      ctx.strokeStyle = rgba(b.color, b.life * 0.72);
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = `rgba(255, 255, 255, ${b.life * 0.75})`;
      ctx.beginPath();
      ctx.arc(b.x - b.r * 0.32, b.y - b.r * 0.32, Math.max(1.1, b.r * 0.2), 0, Math.PI * 2);
      ctx.fill();
    }
  }

  function stopLoop() {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
  }

  function shouldRun() {
    if (!windowActive || style === "none") return false;
    return isPlaying || idleFramesLeft > 0;
  }

  function ensureLoop() {
    if (!shouldRun()) {
      stopLoop();
      return;
    }
    if (!rafId) {
      lastFrameTime = 0;
      rafId = requestAnimationFrame(draw);
    }
  }

  function draw(now) {
    if (!shouldRun()) {
      rafId = 0;
      return;
    }
    rafId = requestAnimationFrame(draw);

    const frameInterval = ecoMode ? 42 : 30; // ~24fps Eco, ~33fps silky smooth
    if (lastFrameTime && now - lastFrameTime < frameInterval) return;
    const dt = lastFrameTime ? Math.min(2.5, (now - lastFrameTime) / 16.67) : 1;
    lastFrameTime = now;

    // Dirty-rect clear: only clear the region actually drawn by the active style!
    if (needsFullClear || style === "ring") {
      ctx.clearRect(0, 0, width, height);
      needsFullClear = false;
    } else if (style === "bars") {
      const top = Math.max(0, height - Math.min(230, height * 0.28) - 125);
      ctx.clearRect(0, top, width, height - top);
    } else if (style === "wave" || style === "mirror") {
      const top = Math.max(0, Math.floor(height * 0.36));
      ctx.clearRect(0, top, width, height - top);
    } else {
      ctx.clearRect(0, 0, width, height);
    }

    const spec = getSpectrum(dt);
    ctx.save();
    ctx.globalAlpha = opacity;

    if (style === "bars") drawGlowBars(spec);
    else if (style === "wave") drawAuroraSilk(spec);
    else if (style === "ring") drawHaloPulse(spec);
    else if (style === "mirror") drawBubbleMirror(spec);

    ctx.restore();

    if (!isPlaying && idleFramesLeft > 0) {
      idleFramesLeft--;
      if (idleFramesLeft <= 0) stopLoop();
    }
  }

  window.addEventListener("resize", resize);
  updatePalette(accentRGB);
  resize();

  return {
    connectAudioElement,
    resumeAudioContext,
    setStyle(s) {
      style = s || "none";
      needsFullClear = true;
      if (style === "none") {
        ctx.clearRect(0, 0, width, height);
        stopLoop();
      } else {
        idleFramesLeft = 24;
        ensureLoop();
      }
    },
    setOpacity(val) {
      opacity = Math.max(0.05, Math.min(1, Number(val) / 100));
    },
    setAccentRGB(rgb) {
      accentRGB = rgb || "30, 215, 96";
      updatePalette(accentRGB);
      if (style !== "none" && !isPlaying) {
        idleFramesLeft = Math.max(idleFramesLeft, 2);
        ensureLoop();
      }
    },
    setPlaybackState(playing, isRealAudioSource) {
      const wasPlaying = isPlaying;
      isPlaying = Boolean(playing);
      useRealAudio = Boolean(isRealAudioSource);
      if (isPlaying) {
        ensureLoop();
      } else if (wasPlaying) {
        idleFramesLeft = 28;
        ensureLoop();
      }
    },
    setEcoMode(enabled) {
      ecoMode = Boolean(enabled);
      resize();
    },
    setActive(isActive) {
      windowActive = Boolean(isActive);
      if (windowActive && style !== "none" && !isPlaying) idleFramesLeft = 2;
      ensureLoop();
    },
    setEQPreset(preset) {
      applyEqGains(preset);
    },
    getEQPreset() {
      return currentEqPreset;
    },
    setEQBand(index, gainDb) {
      setEqBand(index, gainDb);
    },
    getEQBands() {
      return [...eqGains];
    },
    setReverbAmount(amount) {
      applyReverbMix(amount);
    },
    getReverbAmount() {
      return reverbAmount;
    },
  };
})();
