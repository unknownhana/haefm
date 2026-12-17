// Customization Studio: Themes, Live Wallpapers, Glassmorphism, Presets, Export/Import
window.AuraStudio = (() => {
  const STORAGE_KEY = "haefm_theme_v2";
  const IDB_NAME = "haefm_media_db";
  const IDB_STORE = "wallpapers";
  let currentLocalObjectUrl = "";

  function openMediaDB() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(IDB_STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function saveLocalWallpaperBlob(blob) {
    try {
      const db = await openMediaDB();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, "readwrite");
        tx.objectStore(IDB_STORE).put(blob, "active_wallpaper");
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
    } catch (_) {}
  }

  async function loadLocalWallpaperBlob() {
    try {
      const db = await openMediaDB();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, "readonly");
        const req = tx.objectStore(IDB_STORE).get("active_wallpaper");
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error);
      });
    } catch {
      return null;
    }
  }

  const SAMPLE_BACKGROUNDS = [
    { label: "Sakura Café", type: "image", url: "/themes/sakura_cafe.jpg" },
    { label: "Starry Meadow", type: "image", url: "/themes/starry_meadow.jpg" },
    { label: "Rainy Twilight", type: "image", url: "/themes/rainy_twilight.jpg" },
    { label: "Sky Sanctuary", type: "image", url: "/themes/cloud_island.jpg" },
  ];

  const PRESETS = [
    {
      id: "mono",
      name: "haeFM Mono",
      desc: "Minimal Black & White",
      config: {
        bgMode: "mesh",
        bgUrl: "",
        bgDim: 38,
        bgBlur: 0,
        meshColors: ["#27272a", "#18181b", "#3f3f46"],
        effect: "stars",
        effectIntensity: 45,
        visualizer: "bars",
        visOpacity: 65,
        accent: "#f8fafc",
        glassOpacity: 54,
        glassBlur: 14,
        radius: 18,
        font: "'Be Vietnam Pro', sans-serif",
        vinyl: true,
      },
    },
    {
      id: "sakura_cafe",
      name: "Sakura Café",
      desc: "2D Anime • Spring Petals",
      config: {
        bgMode: "image",
        bgUrl: "/themes/sakura_cafe.jpg",
        bgDim: 28,
        bgBlur: 0,
        meshColors: ["#f472b6", "#fb7185", "#93c5fd"],
        effect: "snow",
        effectIntensity: 45,
        visualizer: "wave",
        visOpacity: 70,
        accent: "#f9a8d4",
        glassOpacity: 44,
        glassBlur: 12,
        radius: 20,
        font: "'Outfit', sans-serif",
        vinyl: true,
      },
    },
    {
      id: "starry_meadow",
      name: "Starry Meadow",
      desc: "2D Fantasy • Fireflies",
      config: {
        bgMode: "image",
        bgUrl: "/themes/starry_meadow.jpg",
        bgDim: 26,
        bgBlur: 0,
        meshColors: ["#38bdf8", "#818cf8", "#34d399"],
        effect: "fireflies",
        effectIntensity: 65,
        visualizer: "ring",
        visOpacity: 75,
        accent: "#7dd3fc",
        glassOpacity: 44,
        glassBlur: 12,
        radius: 18,
        font: "'Plus Jakarta Sans', sans-serif",
        vinyl: true,
      },
    },
    {
      id: "rainy_twilight",
      name: "Rainy Twilight",
      desc: "2D Lofi • Cozy Rain",
      config: {
        bgMode: "image",
        bgUrl: "/themes/rainy_twilight.jpg",
        bgDim: 28,
        bgBlur: 0,
        meshColors: ["#a78bfa", "#60a5fa", "#f472b6"],
        effect: "rain",
        effectIntensity: 70,
        visualizer: "wave",
        visOpacity: 72,
        accent: "#c4b5fd",
        glassOpacity: 46,
        glassBlur: 12,
        radius: 18,
        font: "'Be Vietnam Pro', sans-serif",
        vinyl: true,
      },
    },
    {
      id: "sky_sanctuary",
      name: "Sky Sanctuary",
      desc: "Cute Virtual World",
      config: {
        bgMode: "image",
        bgUrl: "/themes/cloud_island.jpg",
        bgDim: 26,
        bgBlur: 0,
        meshColors: ["#fbbf24", "#f472b6", "#a78bfa"],
        effect: "bokeh",
        effectIntensity: 55,
        visualizer: "mirror",
        visOpacity: 72,
        accent: "#fdba74",
        glassOpacity: 44,
        glassBlur: 12,
        radius: 22,
        font: "'Outfit', sans-serif",
        vinyl: true,
      },
    },
  ];

  let state = loadSavedTheme();

  function loadSavedTheme() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = { ...PRESETS[0].config, ...JSON.parse(raw) };
        // Auto-upgrade old lower-res sample URLs and soft preset blur
        if (parsed.bgUrl && parsed.bgUrl.includes("images.unsplash.com")) {
          parsed.bgUrl = parsed.bgUrl.replace(/w=\d+&q=\d+/, "w=3840&q=100");
        }
        if (parsed.bgBlur > 0 && parsed.bgBlur <= 2) parsed.bgBlur = 0;
        return parsed;
      }
    } catch (_) {}
    return { ...PRESETS[0].config };
  }

  function buildAccentCoverDataUri(accentHex) {
    const c = accentHex || "#1ed760";
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 800">
      <defs>
        <radialGradient id="g" cx="50%" cy="48%" r="65%">
          <stop offset="0%" stop-color="${c}" stop-opacity="0.34"/>
          <stop offset="55%" stop-color="#0f1320" stop-opacity="0.96"/>
          <stop offset="100%" stop-color="#080a12"/>
        </radialGradient>
      </defs>
      <rect width="800" height="800" fill="#080a12"/>
      <rect width="800" height="800" fill="url(#g)"/>
      <circle cx="400" cy="390" r="295" fill="none" stroke="${c}" stroke-opacity="0.18" stroke-width="2"/>
      <circle cx="400" cy="390" r="230" fill="none" stroke="#ffffff" stroke-opacity="0.07" stroke-width="1.5"/>
      <g transform="translate(400 390)" fill="${c}">
        <path d="M0 -24 C-36 -90 -82 -124 -38 -166 C-18 -186 0 -144 0 -144 C0 -144 18 -186 38 -166 C82 -124 36 -90 0 -24 Z"/>
        <path d="M0 -24 C-36 -90 -82 -124 -38 -166 C-18 -186 0 -144 0 -144 C0 -144 18 -186 38 -166 C82 -124 36 -90 0 -24 Z" transform="rotate(72)"/>
        <path d="M0 -24 C-36 -90 -82 -124 -38 -166 C-18 -186 0 -144 0 -144 C0 -144 18 -186 38 -166 C82 -124 36 -90 0 -24 Z" transform="rotate(144)"/>
        <path d="M0 -24 C-36 -90 -82 -124 -38 -166 C-18 -186 0 -144 0 -144 C0 -144 18 -186 38 -166 C82 -124 36 -90 0 -24 Z" transform="rotate(216)"/>
        <path d="M0 -24 C-36 -90 -82 -124 -38 -166 C-18 -186 0 -144 0 -144 C0 -144 18 -186 38 -166 C82 -124 36 -90 0 -24 Z" transform="rotate(288)"/>
        <circle r="30" fill="#0b0e18"/>
        <circle r="14" fill="#ffffff"/>
      </g>
    </svg>`;
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  }

  function getDefaultCover() {
    return buildAccentCoverDataUri(state.accent);
  }

  function saveTheme() {
    try {
      const copy = { ...state };
      if (copy.bgUrl && copy.bgUrl.startsWith("blob:")) copy.bgUrl = "__idb_local__";
      localStorage.setItem(STORAGE_KEY, JSON.stringify(copy));
      window.AuraAuth?.scheduleAutoSync?.();
    } catch (_) {}
  }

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

  function hslToHex(h, s, l) {
    const hue2rgb = (p, q, t) => {
      if (t < 0) t += 1;
      if (t > 1) t -= 1;
      if (t < 1 / 6) return p + (q - p) * 6 * t;
      if (t < 1 / 2) return q;
      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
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
    const toHex = (x) => Math.round(x * 255).toString(16).padStart(2, "0");
    return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
  }

  function extractAccentFromSource(imgOrVideo) {
    try {
      const c = document.createElement("canvas");
      c.width = 36;
      c.height = 36;
      const ctx = c.getContext("2d", { willReadFrequently: true });
      ctx.drawImage(imgOrVideo, 0, 0, 36, 36);
      const data = ctx.getImageData(0, 0, 36, 36).data;
      const buckets = new Map();
      for (let i = 0; i < data.length; i += 4) {
        const r = data[i], g = data[i + 1], b = data[i + 2];
        const [h, s, l] = rgbToHsl(r, g, b);
        if (l < 0.14 || l > 0.9 || s < 0.18) continue;
        const bin = Math.floor(h * 24);
        const weight = s * (1 - Math.abs(l - 0.55));
        const cur = buckets.get(bin) || { w: 0, hSum: 0, sSum: 0, lSum: 0 };
        cur.w += weight;
        cur.hSum += h * weight;
        cur.sSum += s * weight;
        cur.lSum += l * weight;
        buckets.set(bin, cur);
      }
      if (!buckets.size) return "#f8fafc";
      let best = null;
      buckets.forEach((v) => {
        if (!best || v.w > best.w) best = v;
      });
      const avgH = best.hSum / best.w;
      const avgS = Math.min(0.88, Math.max(0.55, best.sSum / best.w));
      const avgL = Math.min(0.76, Math.max(0.62, best.lSum / best.w));
      return hslToHex(avgH, avgS, avgL);
    } catch {
      return null;
    }
  }

  function autoExtractAccentFromUrl(rawUrl) {
    if (!rawUrl) return;
    const imgUrl =
      rawUrl.startsWith("http://") || rawUrl.startsWith("https://")
        ? `/api/img?url=${encodeURIComponent(rawUrl)}`
        : rawUrl;

    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      const hex = extractAccentFromSource(img);
      if (hex) applyTheme({ accent: hex });
    };
    img.src = imgUrl;
  }

  function hexToRgb(hex) {
    const clean = hex.replace("#", "");
    const num = parseInt(clean, 16);
    if (Number.isNaN(num)) return "30, 215, 96";
    return `${(num >> 16) & 255}, ${(num >> 8) & 255}, ${num & 255}`;
  }

  function applyTheme(patch = {}) {
    state = { ...state, ...patch };
    const root = document.documentElement;
    const rgb = hexToRgb(state.accent);

    root.style.setProperty("--accent", state.accent);
    root.style.setProperty("--accent-rgb", rgb);
    root.style.setProperty("--glass-opacity", (state.glassOpacity / 100).toFixed(2));
    root.style.setProperty("--glass-blur", `${state.glassBlur}px`);
    root.style.setProperty("--bg-dim", (state.bgDim / 100).toFixed(2));
    root.style.setProperty("--bg-blur", `${state.bgBlur}px`);
    root.style.setProperty("--radius", `${state.radius}px`);
    root.style.setProperty("--font-main", state.font);

    if (Array.isArray(state.meshColors) && state.meshColors.length >= 3) {
      root.style.setProperty("--mesh-c1", state.meshColors[0]);
      root.style.setProperty("--mesh-c2", state.meshColors[1]);
      root.style.setProperty("--mesh-c3", state.meshColors[2]);
    }

    // Background layers (Mesh / Static Image / Pure MP4 Live Video)
    const bgMesh = document.getElementById("bg-mesh");
    const bgImage = document.getElementById("bg-image");
    const bgVideo = document.getElementById("bg-video");

    // Clear any legacy YouTube URL saved before removal
    if (state.bgUrl && /youtube\.com|youtu\.be/i.test(state.bgUrl)) {
      state.bgMode = "mesh";
      state.bgUrl = "";
    }

    bgMesh.classList.toggle("active", state.bgMode === "mesh");
    bgImage.classList.toggle("active", state.bgMode === "image");
    bgVideo.classList.toggle("active", state.bgMode === "video");
    document.body.classList.toggle("video-bg-active", state.bgMode === "video");

    // Only apply CSS blur filter & overscan when bgBlur > 0 so wallpapers stay razor-sharp at 0px
    const hasBlur = Number(state.bgBlur) > 0;
    [bgMesh, bgImage, bgVideo].forEach((layer) => {
      if (layer) layer.classList.toggle("has-blur", hasBlur);
    });

    if (state.bgMode === "image") {
      const url = state.bgUrl || SAMPLE_BACKGROUNDS[0].url;
      bgImage.style.backgroundImage = `url("${url}")`;
      bgVideo.pause();
    } else if (state.bgMode === "video" && state.bgUrl) {
      // Match video resolution to screen: 1080p HD on Full HD laptops (4x less GPU decode, identical sharpness), 4K on 2K/4K displays
      const isHiResDisplay = (window.screen?.width || 1920) >= 2400;
      const effectiveUrl = !isHiResDisplay && state.bgUrl.includes("motionbgs.com/dl/4k/")
        ? state.bgUrl.replace("motionbgs.com/dl/4k/", "motionbgs.com/dl/hd/")
        : state.bgUrl;
      if (bgVideo.src !== effectiveUrl) {
        bgVideo.src = effectiveUrl;
        if (!document.hidden && document.hasFocus()) bgVideo.play().catch(() => {});
      }
    } else {
      bgVideo.pause();
    }

    // Vinyl toggle
    const coverWrap = document.getElementById("player-cover-wrap");
    if (coverWrap) coverWrap.classList.toggle("vinyl", Boolean(state.vinyl));

    // Sync default cover art color with active Accent color when no track is playing
    const defaultCover = buildAccentCoverDataUri(state.accent);
    const playerCover = document.getElementById("player-cover");
    const zenCover = document.getElementById("zen-cover");
    if (playerCover && (!window.__haeHasActiveTrack || playerCover.src.startsWith("data:image/svg+xml") || playerCover.src.endsWith("haefm-cover.svg"))) {
      playerCover.src = defaultCover;
    }
    if (zenCover && (!window.__haeHasActiveTrack || zenCover.src.startsWith("data:image/svg+xml") || zenCover.src.endsWith("haefm-cover.svg"))) {
      zenCover.src = defaultCover;
    }

    // Effects & Visualizer
    window.AuraEffects.setMode(state.effect);
    window.AuraEffects.setIntensity(state.effectIntensity);
    window.AuraEffects.setAccentRGB(rgb);

    window.AuraVisualizer.setStyle(state.visualizer);
    window.AuraVisualizer.setOpacity(state.visOpacity);
    window.AuraVisualizer.setAccentRGB(rgb);

    syncControlsUI();
    saveTheme();
  }

  function syncControlsUI() {
    // BG Mode (Studio + Settings)
    document.querySelectorAll("#bg-mode-control button, #settings-bg-mode button").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.bgMode === state.bgMode);
    });
    const customPanel = document.getElementById("bg-custom-controls");
    if (customPanel) customPanel.classList.toggle("hidden", state.bgMode === "mesh");

    // Effect chips (Studio + Settings)
    document.querySelectorAll("#effect-selector button, #settings-effect-selector button").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.effect === state.effect);
    });

    // Visualizer chips (Studio + Settings)
    document.querySelectorAll("#visualizer-selector button, #settings-vis-selector button").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.vis === state.visualizer);
    });

    // Sync Settings bound sliders & labels
    const suffixes = { bgDim: "%", bgBlur: "px", effectIntensity: "%", visOpacity: "%", glassOpacity: "%", glassBlur: "px", radius: "px" };
    document.querySelectorAll("[data-bind-range]").forEach((el) => {
      const k = el.dataset.bindRange;
      if (state[k] !== undefined) el.value = state[k];
    });
    document.querySelectorAll("[data-bind-label]").forEach((el) => {
      const k = el.dataset.bindLabel;
      if (state[k] !== undefined) el.textContent = `${state[k]}${suffixes[k] || ""}`;
    });
    const settingsVinyl = document.getElementById("settings-toggle-vinyl");
    if (settingsVinyl) settingsVinyl.checked = Boolean(state.vinyl);

    // Sliders & labels
    const bindVal = (id, valId, value, suffix = "") => {
      const el = document.getElementById(id);
      const lbl = document.getElementById(valId);
      if (el) el.value = value;
      if (lbl) lbl.textContent = `${value}${suffix}`;
    };
    bindVal("slider-bg-dim", "val-bg-dim", state.bgDim, "%");
    bindVal("slider-bg-blur", "val-bg-blur", state.bgBlur, "px");
    bindVal("slider-effect-intensity", "val-effect-intensity", state.effectIntensity, "%");
    bindVal("slider-vis-opacity", "val-vis-opacity", state.visOpacity, "%");
    bindVal("slider-glass-opacity", "val-glass-opacity", state.glassOpacity, "%");
    bindVal("slider-glass-blur", "val-glass-blur", state.glassBlur, "px");
    bindVal("slider-radius", "val-radius", state.radius, "px");

    const picker = document.getElementById("picker-accent");
    if (picker) picker.value = state.accent;
    const settingsPicker = document.getElementById("settings-picker-accent");
    if (settingsPicker) settingsPicker.value = state.accent;
    const fontSel = document.getElementById("select-font");
    if (fontSel) fontSel.value = state.font;
    const vinylToggle = document.getElementById("toggle-vinyl");
    if (vinylToggle) vinylToggle.checked = Boolean(state.vinyl);
  }

  function shiftMeshFromTrackSeed(seedStr) {
    if (state.bgMode !== "mesh" || !seedStr) return;
    let hash = 0;
    for (let i = 0; i < seedStr.length; i++) {
      hash = (hash * 31 + seedStr.charCodeAt(i)) % 360;
    }
    const c1 = `hsl(${hash}, 72%, 34%)`;
    const c2 = `hsl(${(hash + 55) % 360}, 76%, 32%)`;
    const c3 = `hsl(${(hash + 135) % 360}, 68%, 28%)`;
    document.documentElement.style.setProperty("--mesh-c1", c1);
    document.documentElement.style.setProperty("--mesh-c2", c2);
    document.documentElement.style.setProperty("--mesh-c3", c3);
  }

  function initUI() {
    const tr = (key, vars) => (window.AuraI18n ? window.AuraI18n.t(key, vars) : key);

    // Render presets in Studio, Hero & Settings
    const studioGrid = document.getElementById("studio-presets-grid");
    const heroGrid = document.getElementById("hero-preset-buttons");
    const settingsPresetGrid = document.getElementById("settings-presets-grid");

    PRESETS.forEach((p) => {
      const makeCard = () => {
        const card = document.createElement("button");
        card.className = "preset-card";
        card.innerHTML = `<span class="preset-card-name">${p.name}</span><span class="preset-card-desc">${p.desc}</span>`;
        card.onclick = () => {
          applyTheme({ ...p.config });
          window.showToast?.(tr("toast_applied_preset", { name: p.name }));
        };
        return card;
      };
      if (studioGrid) studioGrid.appendChild(makeCard());
      if (settingsPresetGrid) settingsPresetGrid.appendChild(makeCard());

      if (heroGrid) {
        const quick = document.createElement("button");
        quick.className = "quick-preset-btn";
        quick.textContent = p.name;
        quick.onclick = () => {
          applyTheme({ ...p.config });
          window.showToast?.(tr("toast_applied_preset", { name: p.name }));
        };
        heroGrid.appendChild(quick);
      }
    });

    // Render sample background gallery (Studio + Settings)
    const gallery = document.getElementById("bg-sample-gallery");
    const settingsGallery = document.getElementById("settings-bg-gallery");
    SAMPLE_BACKGROUNDS.forEach((bg) => {
      const makeThumb = () => {
        const thumb = document.createElement("button");
        thumb.className = "mini-bg-thumb";
        thumb.title = bg.label;
        thumb.style.backgroundImage = `url("${bg.url}")`;
        thumb.onclick = () => {
          applyTheme({ bgMode: "image", bgUrl: bg.url });
          autoExtractAccentFromUrl(bg.url);
        };
        return thumb;
      };
      if (gallery) gallery.appendChild(makeThumb());
      if (settingsGallery) settingsGallery.appendChild(makeThumb());
    });

    // Background mode switch (Studio + Settings)
    document.querySelectorAll("#bg-mode-control button, #settings-bg-mode button").forEach((btn) => {
      btn.onclick = () => applyTheme({ bgMode: btn.dataset.bgMode });
    });

    // Settings bound range sliders
    document.querySelectorAll("[data-bind-range]").forEach((el) => {
      el.oninput = (e) => applyTheme({ [el.dataset.bindRange]: Number(e.target.value) });
    });

    // Settings tabs
    document.querySelectorAll(".settings-tab").forEach((tab) => {
      tab.onclick = () => {
        document.querySelectorAll(".settings-tab").forEach((t) => t.classList.toggle("active", t === tab));
        document.querySelectorAll(".settings-pane").forEach((p) => {
          p.classList.toggle("active", p.id === `settings-tab-${tab.dataset.settingsTab}`);
        });
      };
    });

    // Settings vinyl, reset, export
    const sVinyl = document.getElementById("settings-toggle-vinyl");
    if (sVinyl) sVinyl.onchange = (e) => applyTheme({ vinyl: e.target.checked });
    const sMv = document.getElementById("settings-toggle-mv");
    if (sMv) {
      sMv.onchange = (e) => {
        const stage = document.getElementById("yt-stage-wrapper");
        stage.classList.toggle("collapsed", !e.target.checked);
      };
    }
    const exportThemeJson = () => {
      const blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "haefm-theme.json";
      a.click();
      window.showToast?.(tr("toast_exported_theme"));
    };

    const btnReset = document.getElementById("btn-reset-theme");
    if (btnReset) {
      btnReset.onclick = () => {
        applyTheme({ ...PRESETS[0].config });
        window.showToast?.(tr("toast_reset_theme"));
      };
    }
    const sExport = document.getElementById("settings-btn-export");
    if (sExport) sExport.onclick = exportThemeJson;

    const btnFullSettings = document.getElementById("btn-open-full-settings");
    if (btnFullSettings) {
      btnFullSettings.onclick = () => {
        document.querySelector('.nav-item[data-view="settings"]')?.click();
        document.querySelector('.settings-tab[data-settings-tab="custom"]')?.click();
      };
    }

    // Upload image/video from PC + persist in IndexedDB + auto-sync icon/accent color!
    document.getElementById("bg-upload-input").addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      if (currentLocalObjectUrl) URL.revokeObjectURL(currentLocalObjectUrl);
      const url = URL.createObjectURL(file);
      currentLocalObjectUrl = url;
      await saveLocalWallpaperBlob(file);
      const isVideo = file.type.startsWith("video/");
      applyTheme({ bgMode: isVideo ? "video" : "image", bgUrl: url });
      if (isVideo) {
        const bgVideo = document.getElementById("bg-video");
        bgVideo.addEventListener(
          "loadeddata",
          () => {
            const hex = extractAccentFromSource(bgVideo);
            if (hex) applyTheme({ accent: hex });
          },
          { once: true }
        );
      } else {
        autoExtractAccentFromUrl(url);
      }
      // Also upload to Supabase Storage ("wallpapers" bucket) if signed in so it syncs across devices!
      if (window.AuraAuth?.uploadWallpaperToCloud) {
        window.AuraAuth.uploadWallpaperToCloud(file).then((cloudUrl) => {
          if (cloudUrl) {
            applyTheme({ bgMode: isVideo ? "video" : "image", bgUrl: cloudUrl });
            window.showToast?.("Wallpaper uploaded to cloud & synced across devices ✓");
          } else {
            window.showToast?.(isVideo ? "Live MP4 saved locally & color synced!" : "Wallpaper saved locally & color synced!");
          }
        });
      } else {
        window.showToast?.(isVideo ? "Live MP4 wallpaper saved & color synced!" : "Wallpaper saved & icon color synced!");
      }
    });

    // Apply URL (Direct Image, GIF, or MP4/WebM only — YouTube wallpaper removed)
    const applyCustomBgUrl = (rawUrl) => {
      const url = (rawUrl || "").trim();
      if (!url) return;
      if (/youtube\.com|youtu\.be/i.test(url)) {
        window.showToast?.("Use the Live Video Library below for clean, watermark-free MP4 wallpapers!");
        return;
      }
      const isVideo = /\.(mp4|webm|ogg)(\?.*)?$/i.test(url);
      applyTheme({ bgMode: isVideo ? "video" : "image", bgUrl: url });
      if (!isVideo) autoExtractAccentFromUrl(url);
      window.showToast?.("Wallpaper updated & icon color synced!");
    };

    // Integrated Clean MP4 Live Wallpaper Library
    async function loadLiveWallpapers(query) {
      const grid = document.getElementById("live-wp-grid");
      if (!grid) return;
      grid.innerHTML = `<div style="grid-column:1/-1;font-size:12px;color:var(--text-muted);padding:10px 0">${tr("live_wp_searching")}</div>`;
      try {
        const res = await fetch(`/api/wallpapers?q=${encodeURIComponent(query)}`);
        const data = await res.json();
        const vids = data.videos || [];
        if (!vids.length) {
          grid.innerHTML = `<div style="grid-column:1/-1;font-size:12px;color:var(--text-muted);padding:10px 0">${tr("live_wp_empty")}</div>`;
          return;
        }
        grid.innerHTML = vids
          .map(
            (v, i) => `
          <button class="live-wp-card" data-wp-idx="${i}" title="${v.title || "Live Wallpaper"} (${v.quality || "HD"})">
            <img src="${v.thumb}" alt="" loading="lazy" />
            <span class="live-wp-badge">${v.quality || "HD"}</span>
          </button>`
          )
          .join("");
        grid.querySelectorAll(".live-wp-card").forEach((card) => {
          card.onclick = () => {
            const v = vids[Number(card.dataset.wpIdx)];
            const isHiResDisplay = (window.screen?.width || 1920) >= 2400;
            const chosenUrl = !isHiResDisplay && v.fallbackUrl ? v.fallbackUrl : v.url;
            const bgVid = document.getElementById("bg-video");
            if (bgVid && v.fallbackUrl && v.fallbackUrl !== chosenUrl) {
              bgVid.onerror = () => {
                bgVid.onerror = null;
                applyTheme({ bgMode: "video", bgUrl: v.fallbackUrl });
              };
            }
            applyTheme({ bgMode: "video", bgUrl: chosenUrl });
            autoExtractAccentFromUrl(v.thumb);
            window.showToast?.(`Applied ${isHiResDisplay ? (v.quality || "HD") : "1080p HD"} Live Wallpaper & synced color ✓`);
          };
        });
      } catch {
        grid.innerHTML = `<div style="grid-column:1/-1;font-size:12px;color:var(--text-muted)">${tr("live_wp_error")}</div>`;
      }
    }

    const wpInput = document.getElementById("live-wp-search-input");
    const wpSearchBtn = document.getElementById("btn-live-wp-search");
    if (wpSearchBtn && wpInput) {
      wpSearchBtn.onclick = () => loadLiveWallpapers(wpInput.value.trim() || "anime");
      wpInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter") loadLiveWallpapers(wpInput.value.trim() || "anime");
      });
    }
    document.querySelectorAll("#live-wp-chips button").forEach((btn) => {
      btn.onclick = () => {
        document.querySelectorAll("#live-wp-chips button").forEach((b) => b.classList.toggle("active", b === btn));
        if (wpInput) wpInput.value = btn.dataset.wpQ;
        loadLiveWallpapers(btn.dataset.wpQ);
      };
    });
    loadLiveWallpapers("anime");

    const applyBgBtn = document.getElementById("btn-apply-bg-url");
    if (applyBgBtn) {
      applyBgBtn.onclick = () => {
        applyCustomBgUrl(document.getElementById("bg-url-input")?.value);
      };
    }
    const settingsBgBtn = document.getElementById("btn-settings-apply-bg-url");
    if (settingsBgBtn) {
      settingsBgBtn.onclick = () => {
        applyCustomBgUrl(document.getElementById("settings-bg-url-input")?.value);
      };
    }

    // Effect & visualizer buttons (Studio + Settings)
    document.querySelectorAll("#effect-selector button, #settings-effect-selector button").forEach((btn) => {
      btn.onclick = () => applyTheme({ effect: btn.dataset.effect });
    });
    document.querySelectorAll("#visualizer-selector button, #settings-vis-selector button").forEach((btn) => {
      btn.onclick = () => applyTheme({ visualizer: btn.dataset.vis });
    });

    // GPU Auto-Sleep when window is minimized or user switches to another app/game (music keeps playing at ~0% GPU!)
    function syncWindowGpuActivity(isActive) {
      document.body.classList.toggle("window-inactive", !isActive);
      window.AuraEffects?.setActive(isActive);
      window.AuraVisualizer?.setActive(isActive);
      const bgVideo = document.getElementById("bg-video");
      if (bgVideo && state.bgMode === "video") {
        if (isActive) bgVideo.play().catch(() => {});
        else bgVideo.pause();
      }
    }
    document.addEventListener("visibilitychange", () => {
      syncWindowGpuActivity(!document.hidden && document.hasFocus());
    });
    window.addEventListener("blur", () => syncWindowGpuActivity(false));
    window.addEventListener("focus", () => syncWindowGpuActivity(!document.hidden));

    // Sliders (null-safe for simplified Studio panel)
    const bindSlider = (id, key) => {
      const el = document.getElementById(id);
      if (el) el.oninput = (e) => applyTheme({ [key]: Number(e.target.value) });
    };
    bindSlider("slider-bg-dim", "bgDim");
    bindSlider("slider-bg-blur", "bgBlur");
    bindSlider("slider-effect-intensity", "effectIntensity");
    bindSlider("slider-vis-opacity", "visOpacity");
    bindSlider("slider-glass-opacity", "glassOpacity");
    bindSlider("slider-glass-blur", "glassBlur");
    bindSlider("slider-radius", "radius");

    // Color swatches & pickers
    document.querySelectorAll(".swatch").forEach((s) => {
      s.onclick = () => applyTheme({ accent: s.dataset.color });
    });
    const pickerAccent = document.getElementById("picker-accent");
    if (pickerAccent) pickerAccent.oninput = (e) => applyTheme({ accent: e.target.value });
    const settingsPickerAccent = document.getElementById("settings-picker-accent");
    if (settingsPickerAccent) settingsPickerAccent.oninput = (e) => applyTheme({ accent: e.target.value });

    // Font & Vinyl
    const selectFont = document.getElementById("select-font");
    if (selectFont) selectFont.onchange = (e) => applyTheme({ font: e.target.value });
    const toggleVinyl = document.getElementById("toggle-vinyl");
    if (toggleVinyl) toggleVinyl.onchange = (e) => applyTheme({ vinyl: e.target.checked });

    // Export / Import Theme JSON
    const btnExportTheme = document.getElementById("btn-export-theme");
    if (btnExportTheme) btnExportTheme.onclick = exportThemeJson;

    const importThemeInput = document.getElementById("import-theme-input");
    if (importThemeInput) {
      importThemeInput.addEventListener("change", (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => {
          try {
            const imported = JSON.parse(reader.result);
            applyTheme(imported);
            window.showToast?.(tr("toast_imported_theme"));
          } catch {
            window.showToast?.(tr("toast_invalid_json"));
          }
        };
        reader.readAsText(file);
      });
    }

    if (state.bgUrl === "__idb_local__") {
      loadLocalWallpaperBlob().then((blob) => {
        if (blob) {
          currentLocalObjectUrl = URL.createObjectURL(blob);
          applyTheme({ bgUrl: currentLocalObjectUrl });
        } else {
          applyTheme({ bgMode: "mesh", bgUrl: "" });
        }
      });
    } else {
      applyTheme();
    }
  }

  return { initUI, applyTheme, shiftMeshFromTrackSeed, getDefaultCover };
})();
