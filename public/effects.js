// Ambient Particle & Weather Effects Engine (Batched Draw Calls + Sprite Cache + Auto-Pause)
window.AuraEffects = (() => {
  const canvas = document.getElementById("effects-canvas");
  const ctx = canvas.getContext("2d", { alpha: true });

  let width = 0;
  let height = 0;
  let mode = "fireflies"; // none | rain | snow | fireflies | stars | bokeh
  let intensity = 60;
  let particles = [];
  let accentRGB = "30, 215, 96";
  let ecoMode = false;
  let active = true;
  let rafId = 0;
  let lastFrameTime = 0;

  // Pre-rendered offscreen glow sprites (avoids creating RadialGradients every frame)
  let fireflySprite = null;
  let bokehAccentSprite = null;
  let bokehWhiteSprite = null;

  function makeGlowSprite(rgbStr, size, innerStop) {
    const c = document.createElement("canvas");
    c.width = size;
    c.height = size;
    const gctx = c.getContext("2d");
    const half = size / 2;
    const grad = gctx.createRadialGradient(half, half, size * innerStop, half, half, half);
    grad.addColorStop(0, `rgba(${rgbStr}, 1)`);
    grad.addColorStop(0.4, `rgba(${rgbStr}, 0.35)`);
    grad.addColorStop(1, "rgba(0,0,0,0)");
    gctx.fillStyle = grad;
    gctx.fillRect(0, 0, size, size);
    return c;
  }

  function rebuildSprites() {
    fireflySprite = makeGlowSprite(accentRGB, 48, 0);
    bokehAccentSprite = makeGlowSprite(accentRGB, 72, 0.12);
    if (!bokehWhiteSprite) bokehWhiteSprite = makeGlowSprite("255, 255, 255", 72, 0.12);
  }

  function resize() {
    width = canvas.width = window.innerWidth;
    height = canvas.height = window.innerHeight;
    rebuildParticles();
  }

  function makeParticle(type) {
    if (type === "rain") {
      return {
        x: Math.random() * (width + 200),
        y: Math.random() * height,
        len: 14 + Math.random() * 20,
        vx: -2.2 - Math.random() * 1.4,
        vy: 14 + Math.random() * 10,
        bucket: Math.floor(Math.random() * 3), // 3 alpha buckets = 3 batched draw calls total
      };
    }
    if (type === "snow") {
      return {
        x: Math.random() * width,
        y: Math.random() * height,
        r: 1.5 + Math.random() * 3.5,
        vy: 0.6 + Math.random() * 1.6,
        drift: Math.random() * Math.PI * 2,
        bucket: Math.floor(Math.random() * 3),
      };
    }
    if (type === "fireflies") {
      return {
        x: Math.random() * width,
        y: Math.random() * height,
        r: 2 + Math.random() * 3.2,
        vx: (Math.random() - 0.5) * 0.7,
        vy: (Math.random() - 0.5) * 0.7,
        phase: Math.random() * Math.PI * 2,
        speed: 0.015 + Math.random() * 0.025,
      };
    }
    if (type === "stars") {
      return {
        x: Math.random() * width,
        y: Math.random() * height,
        r: 0.7 + Math.random() * 1.8,
        phase: Math.random() * Math.PI * 2,
        speed: 0.01 + Math.random() * 0.03,
        vy: -0.08 - Math.random() * 0.15,
      };
    }
    if (type === "bokeh") {
      return {
        x: Math.random() * width,
        y: Math.random() * height,
        r: 24 + Math.random() * 72,
        vx: (Math.random() - 0.5) * 0.35,
        vy: -0.15 - Math.random() * 0.35,
        alpha: 0.05 + Math.random() * 0.09,
        hueOffset: Math.random() > 0.5,
      };
    }
    return null;
  }

  function rebuildParticles() {
    particles = [];
    if (mode === "none") {
      ctx.clearRect(0, 0, width, height);
      stopLoop();
      return;
    }
    const scale = ecoMode ? 0.55 : 1;
    let count = Math.round(intensity * scale);
    if (mode === "rain") count = Math.round(intensity * 1.85 * scale);
    if (mode === "bokeh") count = Math.max(6, Math.round(intensity * 0.28 * scale));
    if (mode === "stars") count = Math.round(intensity * 1.55 * scale);
    for (let i = 0; i < count; i++) {
      particles.push(makeParticle(mode));
    }
    ensureLoop();
  }

  function stopLoop() {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
  }

  function ensureLoop() {
    if (!active || mode === "none") {
      stopLoop();
      return;
    }
    if (!rafId) {
      lastFrameTime = 0;
      rafId = requestAnimationFrame(animate);
    }
  }

  const RAIN_STYLES = ["rgba(186, 224, 255, 0.22)", "rgba(186, 224, 255, 0.36)", "rgba(186, 224, 255, 0.50)"];
  const SNOW_STYLES = ["rgba(255, 255, 255, 0.38)", "rgba(255, 255, 255, 0.62)", "rgba(255, 255, 255, 0.85)"];
  const STAR_STYLES = ["rgba(240, 248, 255, 0.28)", "rgba(240, 248, 255, 0.60)", "rgba(240, 248, 255, 0.94)"];

  function animate(now) {
    if (!active || mode === "none") {
      rafId = 0;
      return;
    }
    rafId = requestAnimationFrame(animate);

    const frameInterval = ecoMode ? 50 : 33.3; // 20fps Eco, 30fps smooth
    if (lastFrameTime && now - lastFrameTime < frameInterval) return;
    const dt = lastFrameTime ? Math.min(2.5, (now - lastFrameTime) / 16.67) : 1;
    lastFrameTime = now;

    ctx.clearRect(0, 0, width, height);

    if (mode === "rain") {
      // Batched into 3 stroke() calls instead of 110+ separate draw calls!
      ctx.lineWidth = 1.2;
      for (let b = 0; b < 3; b++) {
        ctx.strokeStyle = RAIN_STYLES[b];
        ctx.beginPath();
        for (let i = 0; i < particles.length; i++) {
          const p = particles[i];
          if (p.bucket !== b) continue;
          p.x += p.vx * dt;
          p.y += p.vy * dt;
          if (p.y > height) {
            p.y = -p.len;
            p.x = Math.random() * (width + 200);
          }
          ctx.moveTo(p.x, p.y);
          ctx.lineTo(p.x + p.vx * 1.3, p.y + p.len);
        }
        ctx.stroke();
      }
    } else if (mode === "snow") {
      // Batched into 3 fill() calls instead of 60+ separate draw calls!
      for (let b = 0; b < 3; b++) {
        ctx.fillStyle = SNOW_STYLES[b];
        ctx.beginPath();
        for (let i = 0; i < particles.length; i++) {
          const p = particles[i];
          if (p.bucket !== b) continue;
          p.drift += 0.015 * dt;
          p.x += Math.sin(p.drift) * 0.7 * dt;
          p.y += p.vy * dt;
          if (p.y > height + 10) {
            p.y = -10;
            p.x = Math.random() * width;
          }
          ctx.moveTo(p.x + p.r, p.y);
          ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        }
        ctx.fill();
      }
    } else if (mode === "fireflies") {
      for (let i = 0; i < particles.length; i++) {
        const p = particles[i];
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.phase += p.speed * dt;
        if (p.x < 0) p.x = width;
        if (p.x > width) p.x = 0;
        if (p.y < 0) p.y = height;
        if (p.y > height) p.y = 0;
        const glow = 0.25 + 0.75 * Math.abs(Math.sin(p.phase));
        const d = p.r * 10;
        ctx.globalAlpha = glow;
        ctx.drawImage(fireflySprite, p.x - d / 2, p.y - d / 2, d, d);
      }
      ctx.globalAlpha = 1;
    } else if (mode === "stars") {
      // Batched twinkling stars into 3 fill() calls
      for (let i = 0; i < particles.length; i++) {
        const p = particles[i];
        p.phase += p.speed * dt;
        p.y += p.vy * dt;
        if (p.y < -5) {
          p.y = height + 5;
          p.x = Math.random() * width;
        }
        const a = Math.abs(Math.sin(p.phase));
        p._b = a < 0.33 ? 0 : a < 0.66 ? 1 : 2;
      }
      for (let b = 0; b < 3; b++) {
        ctx.fillStyle = STAR_STYLES[b];
        ctx.beginPath();
        for (let i = 0; i < particles.length; i++) {
          const p = particles[i];
          if (p._b !== b) continue;
          ctx.moveTo(p.x + p.r, p.y);
          ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        }
        ctx.fill();
      }
    } else if (mode === "bokeh") {
      for (let i = 0; i < particles.length; i++) {
        const p = particles[i];
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        if (p.y < -p.r * 2) {
          p.y = height + p.r * 2;
          p.x = Math.random() * width;
        }
        if (p.x < -p.r * 2) p.x = width + p.r;
        if (p.x > width + p.r * 2) p.x = -p.r;
        const sprite = p.hueOffset ? bokehAccentSprite : bokehWhiteSprite;
        const d = p.r * 2;
        ctx.globalAlpha = p.alpha * 1.4;
        ctx.drawImage(sprite, p.x - p.r, p.y - p.r, d, d);
      }
      ctx.globalAlpha = 1;
    }
  }

  window.addEventListener("resize", resize);
  rebuildSprites();
  resize();

  return {
    setMode(newMode) {
      mode = newMode || "none";
      rebuildParticles();
    },
    setIntensity(val) {
      intensity = Number(val) || 60;
      rebuildParticles();
    },
    setAccentRGB(rgbStr) {
      accentRGB = rgbStr || "30, 215, 96";
      rebuildSprites();
    },
    setEcoMode(enabled) {
      ecoMode = Boolean(enabled);
      rebuildParticles();
    },
    setActive(isActive) {
      active = Boolean(isActive);
      ensureLoop();
    },
  };
})();
