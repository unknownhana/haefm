// Ambient Particle & Weather Effects Engine
window.AuraEffects = (() => {
  const canvas = document.getElementById("effects-canvas");
  const ctx = canvas.getContext("2d");

  let width = 0;
  let height = 0;
  let mode = "fireflies"; // none | rain | snow | fireflies | stars | bokeh
  let intensity = 60;
  let particles = [];
  let accentRGB = "30, 215, 96";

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
        alpha: 0.18 + Math.random() * 0.35,
      };
    }
    if (type === "snow") {
      return {
        x: Math.random() * width,
        y: Math.random() * height,
        r: 1.5 + Math.random() * 3.5,
        vy: 0.6 + Math.random() * 1.6,
        drift: Math.random() * Math.PI * 2,
        alpha: 0.35 + Math.random() * 0.55,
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
        alpha: 0.04 + Math.random() * 0.08,
        hueOffset: Math.random() > 0.5,
      };
    }
    return null;
  }

  function rebuildParticles() {
    particles = [];
    if (mode === "none") return;
    let count = intensity;
    if (mode === "rain") count = Math.round(intensity * 2.2);
    if (mode === "bokeh") count = Math.max(8, Math.round(intensity * 0.3));
    if (mode === "stars") count = Math.round(intensity * 1.8);
    for (let i = 0; i < count; i++) {
      particles.push(makeParticle(mode));
    }
  }

  function animate() {
    ctx.clearRect(0, 0, width, height);
    if (mode !== "none") {
      for (let i = 0; i < particles.length; i++) {
        const p = particles[i];
        if (mode === "rain") {
          p.x += p.vx;
          p.y += p.vy;
          if (p.y > height) {
            p.y = -p.len;
            p.x = Math.random() * (width + 200);
          }
          ctx.strokeStyle = `rgba(186, 224, 255, ${p.alpha})`;
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.moveTo(p.x, p.y);
          ctx.lineTo(p.x + p.vx * 1.3, p.y + p.len);
          ctx.stroke();
        } else if (mode === "snow") {
          p.drift += 0.015;
          p.x += Math.sin(p.drift) * 0.7;
          p.y += p.vy;
          if (p.y > height + 10) {
            p.y = -10;
            p.x = Math.random() * width;
          }
          ctx.fillStyle = `rgba(255, 255, 255, ${p.alpha})`;
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
          ctx.fill();
        } else if (mode === "fireflies") {
          p.x += p.vx;
          p.y += p.vy;
          p.phase += p.speed;
          if (p.x < 0) p.x = width;
          if (p.x > width) p.x = 0;
          if (p.y < 0) p.y = height;
          if (p.y > height) p.y = 0;
          const glow = 0.25 + 0.75 * Math.abs(Math.sin(p.phase));
          const grad = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r * 5);
          grad.addColorStop(0, `rgba(${accentRGB}, ${glow})`);
          grad.addColorStop(0.4, `rgba(${accentRGB}, ${glow * 0.35})`);
          grad.addColorStop(1, "rgba(0,0,0,0)");
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.r * 5, 0, Math.PI * 2);
          ctx.fill();
        } else if (mode === "stars") {
          p.phase += p.speed;
          p.y += p.vy;
          if (p.y < -5) {
            p.y = height + 5;
            p.x = Math.random() * width;
          }
          const alpha = 0.2 + 0.8 * Math.abs(Math.sin(p.phase));
          ctx.fillStyle = `rgba(240, 248, 255, ${alpha})`;
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
          ctx.fill();
        } else if (mode === "bokeh") {
          p.x += p.vx;
          p.y += p.vy;
          if (p.y < -p.r * 2) {
            p.y = height + p.r * 2;
            p.x = Math.random() * width;
          }
          if (p.x < -p.r * 2) p.x = width + p.r;
          if (p.x > width + p.r * 2) p.x = -p.r;
          const color = p.hueOffset ? `rgba(${accentRGB}, ${p.alpha})` : `rgba(255, 255, 255, ${p.alpha})`;
          const grad = ctx.createRadialGradient(p.x, p.y, p.r * 0.2, p.x, p.y, p.r);
          grad.addColorStop(0, color);
          grad.addColorStop(1, "rgba(0,0,0,0)");
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
    requestAnimationFrame(animate);
  }

  window.addEventListener("resize", resize);
  resize();
  animate();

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
    },
  };
})();
