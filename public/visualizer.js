// Real-time Web Audio API + Generative Beat Visualizer
window.AuraVisualizer = (() => {
  const canvas = document.getElementById("visualizer-canvas");
  const ctx = canvas.getContext("2d");

  let width = 0;
  let height = 0;
  let style = "bars"; // none | bars | wave | ring | mirror
  let opacity = 0.75;
  let accentRGB = "30, 215, 96";
  let isPlaying = false;
  let useRealAudio = false;

  let audioCtx = null;
  let analyser = null;
  let sourceNode = null;
  let dataArray = new Uint8Array(64);
  let simData = new Float32Array(64);
  let t = 0;

  function resize() {
    width = canvas.width = window.innerWidth;
    height = canvas.height = window.innerHeight;
  }

  function connectAudioElement(audioEl) {
    if (sourceNode) return;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      audioCtx = new AudioCtx();
      analyser = audioCtx.createAnalyser();
      analyser.fftSize = 128;
      analyser.smoothingTimeConstant = 0.82;
      sourceNode = audioCtx.createMediaElementSource(audioEl);
      sourceNode.connect(analyser);
      analyser.connect(audioCtx.destination);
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

  function getSpectrum() {
    const count = 64;
    if (useRealAudio && analyser && isPlaying) {
      analyser.getByteFrequencyData(dataArray);
      for (let i = 0; i < count; i++) {
        simData[i] = dataArray[i] / 255;
      }
      return simData;
    }

    // Smooth beat-reactive generative spectrum for YouTube IFrame mode
    t += isPlaying ? 0.085 : 0.015;
    const beat = isPlaying ? Math.pow(Math.max(0, Math.sin(t * 1.9)), 3) * 0.45 : 0;
    for (let i = 0; i < count; i++) {
      const norm = i / count;
      const target = isPlaying
        ? Math.min(
            1,
            (0.18 +
              0.38 * Math.abs(Math.sin(t * 0.9 + i * 0.31)) +
              0.24 * Math.abs(Math.cos(t * 1.45 - i * 0.19)) +
              beat * (1 - norm * 0.7)) *
              (1.05 - norm * 0.45)
          )
        : 0.03 + 0.02 * Math.sin(t + i * 0.25);
      simData[i] += (target - simData[i]) * 0.18;
    }
    return simData;
  }

  function draw() {
    ctx.clearRect(0, 0, width, height);
    if (style !== "none") {
      const spec = getSpectrum();
      const len = spec.length;
      ctx.save();
      ctx.globalAlpha = opacity;

      if (style === "bars") {
        const barCount = 56;
        const gap = 6;
        const barW = Math.max(4, (width - gap * barCount) / barCount);
        const maxH = Math.min(260, height * 0.34);
        for (let i = 0; i < barCount; i++) {
          const v = spec[i % len];
          const h = Math.max(4, v * maxH);
          const x = i * (barW + gap) + gap * 0.5;
          const y = height - h;
          const grad = ctx.createLinearGradient(x, y, x, height);
          grad.addColorStop(0, `rgba(${accentRGB}, 0.95)`);
          grad.addColorStop(1, `rgba(${accentRGB}, 0.08)`);
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.roundRect(x, y, barW, h, [6, 6, 0, 0]);
          ctx.fill();
        }
      } else if (style === "wave") {
        const baseY = height * 0.78;
        ctx.beginPath();
        ctx.moveTo(0, height);
        for (let i = 0; i < len; i++) {
          const x = (i / (len - 1)) * width;
          const y = baseY - spec[i] * 170;
          if (i === 0) ctx.lineTo(x, y);
          else {
            const prevX = ((i - 1) / (len - 1)) * width;
            const prevY = baseY - spec[i - 1] * 170;
            const cx = (prevX + x) / 2;
            ctx.quadraticCurveTo(prevX, prevY, cx, (prevY + y) / 2);
          }
        }
        ctx.lineTo(width, height);
        ctx.closePath();
        const grad = ctx.createLinearGradient(0, baseY - 180, 0, height);
        grad.addColorStop(0, `rgba(${accentRGB}, 0.55)`);
        grad.addColorStop(1, `rgba(${accentRGB}, 0.02)`);
        ctx.fillStyle = grad;
        ctx.fill();
        ctx.strokeStyle = `rgba(${accentRGB}, 0.95)`;
        ctx.lineWidth = 2.5;
        ctx.stroke();
      } else if (style === "ring") {
        const cx = width / 2;
        const cy = height / 2 - 20;
        const baseR = Math.min(width, height) * 0.2;
        const bars = 64;
        for (let i = 0; i < bars; i++) {
          const angle = (i / bars) * Math.PI * 2 - Math.PI / 2;
          const v = spec[i % len];
          const lenBar = 8 + v * 90;
          const x1 = cx + Math.cos(angle) * baseR;
          const y1 = cy + Math.sin(angle) * baseR;
          const x2 = cx + Math.cos(angle) * (baseR + lenBar);
          const y2 = cy + Math.sin(angle) * (baseR + lenBar);
          ctx.strokeStyle = `rgba(${accentRGB}, ${0.35 + v * 0.65})`;
          ctx.lineWidth = 4;
          ctx.lineCap = "round";
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.stroke();
        }
      } else if (style === "mirror") {
        const half = 32;
        const midX = width / 2;
        const midY = height * 0.72;
        const step = (width * 0.46) / half;
        for (let i = 0; i < half; i++) {
          const v = spec[i];
          const h = 6 + v * 130;
          const alpha = 0.25 + v * 0.75;
          ctx.fillStyle = `rgba(${accentRGB}, ${alpha})`;
          ctx.beginPath();
          ctx.roundRect(midX + i * step, midY - h / 2, step * 0.62, h, 4);
          ctx.roundRect(midX - (i + 1) * step, midY - h / 2, step * 0.62, h, 4);
          ctx.fill();
        }
      }

      ctx.restore();
    }
    requestAnimationFrame(draw);
  }

  window.addEventListener("resize", resize);
  resize();
  draw();

  return {
    connectAudioElement,
    resumeAudioContext,
    setStyle(s) {
      style = s || "none";
    },
    setOpacity(val) {
      opacity = Math.max(0.05, Math.min(1, Number(val) / 100));
    },
    setAccentRGB(rgb) {
      accentRGB = rgb || "30, 215, 96";
    },
    setPlaybackState(playing, isRealAudioSource) {
      isPlaying = Boolean(playing);
      useRealAudio = Boolean(isRealAudioSource);
    },
  };
})();
