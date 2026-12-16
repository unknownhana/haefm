// haeFM Auth & Automatic Cross-Device Cloud Sync (Supabase Auth user_metadata + Local fallback)
window.AuraAuth = (() => {
  const CFG_KEY = "haefm_supabase_cfg_v1";
  const LOCAL_USERS_KEY = "haefm_local_users_v1";
  const LOCAL_SESSION_KEY = "haefm_local_session_v1";

  let client = null;
  let currentUser = null;
  let authScreen = "signin";
  let syncTimer = null;
  let isApplyingCloud = false;

  const SQL_SCHEMA = `create table if not exists public.haefm_user_data (
  user_id uuid primary key references auth.users(id) on delete cascade,
  theme jsonb default '{}'::jsonb,
  playlists jsonb default '[]'::jsonb,
  liked jsonb default '[]'::jsonb,
  updated_at timestamptz default now()
);
alter table public.haefm_user_data enable row level security;
create policy "Users manage own haeFM data" on public.haefm_user_data
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);`;

  function loadCfg() {
    try { return JSON.parse(localStorage.getItem(CFG_KEY) || "{}"); } catch { return {}; }
  }

  function saveCfg(url, anonKey) {
    localStorage.setItem(CFG_KEY, JSON.stringify({ url: url.trim(), anonKey: anonKey.trim() }));
  }

  async function sha256(str) {
    const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(str));
    return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
  }

  function getLocalUsers() {
    try { return JSON.parse(localStorage.getItem(LOCAL_USERS_KEY) || "{}"); } catch { return {}; }
  }

  function saveLocalUsers(users) {
    localStorage.setItem(LOCAL_USERS_KEY, JSON.stringify(users));
  }

  function setAuthScreen(mode) {
    authScreen = mode;
    const heading = document.getElementById("auth-modal-heading");
    const sub = document.getElementById("auth-modal-sub");
    const signInView = document.getElementById("auth-signin-view");
    const signUpView = document.getElementById("auth-signup-view");
    const signedInBox = document.getElementById("auth-signed-in-box");

    if (currentUser) {
      if (heading) heading.textContent = "haeFM Profile";
      if (sub) sub.textContent = client ? "Auto-Synced with Supabase Cloud ✓" : "Local haeFM Account";
      signInView?.classList.add("hidden");
      signUpView?.classList.add("hidden");
      signedInBox?.classList.remove("hidden");
      return;
    }

    signedInBox?.classList.add("hidden");
    if (mode === "signup") {
      if (heading) heading.textContent = "Create Account";
      if (sub) sub.textContent = "Join haeFM and sync your personal space everywhere";
      signInView?.classList.add("hidden");
      signUpView?.classList.remove("hidden");
    } else {
      if (heading) heading.textContent = "Welcome back";
      if (sub) sub.textContent = "Sign in to sync your haeFM personal space";
      signUpView?.classList.add("hidden");
      signInView?.classList.remove("hidden");
    }
  }

  function setUser(user, shouldPull = true) {
    const prevId = currentUser?.id;
    currentUser = user;
    const btn = document.getElementById("btn-auth-topbar");
    const nameEl = document.getElementById("auth-user-name");
    const emailEl = document.getElementById("auth-user-email");
    const avatarEl = document.getElementById("auth-user-avatar");

    if (user) {
      const displayName = user.user_metadata?.full_name || user.name || user.email?.split("@")[0] || "Account";
      if (btn) {
        btn.innerHTML = `<i data-lucide="user-check"></i><span>${displayName}</span>`;
        lucide.createIcons({ nodes: [btn] });
      }
      if (nameEl) nameEl.textContent = displayName;
      if (emailEl) emailEl.textContent = user.email || "";
      if (avatarEl) avatarEl.textContent = displayName.charAt(0).toUpperCase();
      if (client && shouldPull && prevId !== user.id) {
        pullCloudData(user);
      }
    } else {
      if (btn) {
        const label = window.AuraI18n ? window.AuraI18n.t("sign_in") : "Sign In";
        btn.innerHTML = `<i data-lucide="user"></i><span data-i18n="sign_in">${label}</span>`;
        lucide.createIcons({ nodes: [btn] });
      }
    }
    setAuthScreen(authScreen);
  }

  async function initClient() {
    let cfg = loadCfg();
    if (!cfg.url || !cfg.anonKey) {
      try {
        const res = await fetch("/api/config");
        const srv = await res.json();
        if (srv.supabaseUrl && srv.supabaseAnonKey) {
          cfg = { url: srv.supabaseUrl, anonKey: srv.supabaseAnonKey };
        }
      } catch (_) {}
    }
    const statusEl = document.getElementById("supabase-status-text");
    if (cfg.url && cfg.anonKey && window.supabase?.createClient) {
      try {
        client = window.supabase.createClient(cfg.url, cfg.anonKey);
        if (statusEl) statusEl.textContent = "Connected to Supabase Cloud ✓ (Auto-sync active)";
        // Clear any legacy local-only session now that Supabase Cloud is active
        localStorage.removeItem(LOCAL_SESSION_KEY);
        const { data } = await client.auth.getSession();
        setUser(data?.session?.user || null, true);
        client.auth.onAuthStateChange((event, session) => {
          const pull = event === "SIGNED_IN" || event === "INITIAL_SESSION";
          setUser(session?.user || null, pull);
        });
        return true;
      } catch (e) {
        console.warn("Supabase init failed:", e);
      }
    }
    client = null;
    if (statusEl) {
      statusEl.textContent = "Local account mode active. Connect Supabase to sync across devices.";
    }
    try {
      const savedLocal = JSON.parse(localStorage.getItem(LOCAL_SESSION_KEY) || "null");
      if (savedLocal) setUser(savedLocal, false);
    } catch (_) {}
    return false;
  }

  function applySyncedPayload(payload) {
    if (!payload) return;
    isApplyingCloud = true;
    try {
      if (payload.lang && window.AuraI18n) {
        window.AuraI18n.applyLanguage(payload.lang, false);
      }
      if (payload.theme && Object.keys(payload.theme).length && window.AuraStudio) {
        window.AuraStudio.applyTheme(payload.theme);
      }
      if (Array.isArray(payload.playlists) || Array.isArray(payload.liked) || Array.isArray(payload.cloudTracks)) {
        window.AuraAppSync?.applyCloudLibrary?.({
          playlists: payload.playlists,
          liked: payload.liked,
          cloudTracks: payload.cloudTracks,
        });
      }
    } finally {
      setTimeout(() => { isApplyingCloud = false; }, 300);
    }
  }

  async function pullCloudData(userObj = currentUser) {
    if (!client || !userObj) return;
    try {
      // Refresh fresh user metadata from Supabase server (works with ZERO SQL table setup!)
      const { data: fresh } = await client.auth.getUser();
      const meta = fresh?.user?.user_metadata || userObj.user_metadata || {};

      if (meta.haefm_sync) {
        applySyncedPayload(meta.haefm_sync);
        return;
      }

      // Fallback: check custom table if user created it
      const { data } = await client
        .from("haefm_user_data")
        .select("*")
        .eq("user_id", userObj.id)
        .maybeSingle();
      if (data) {
        applySyncedPayload({
          theme: data.theme,
          playlists: data.playlists,
          liked: data.liked,
        });
      }
    } catch (_) {}
  }

  async function uploadWallpaperToCloud(file) {
    if (!client || !currentUser) return null;
    try {
      const { data: { session } } = await client.auth.getSession();
      if (!session) return null;
      const ext = (file.name.split(".").pop() || "jpg").toLowerCase().replace(/[^a-z0-9]/g, "");
      const path = `${session.user.id}/wallpaper_${Date.now()}.${ext}`;
      const { error } = await client.storage.from("wallpapers").upload(path, file, {
        upsert: true,
        contentType: file.type || "image/jpeg",
      });
      if (error) return null;
      const { data } = client.storage.from("wallpapers").getPublicUrl(path);
      return data?.publicUrl || null;
    } catch {
      return null;
    }
  }

  async function uploadAudioToCloud(file) {
    if (!client || !currentUser) return null;
    try {
      const { data: { session } } = await client.auth.getSession();
      if (!session) return null;
      const ext = (file.name.split(".").pop() || "mp3").toLowerCase().replace(/[^a-z0-9]/g, "");
      const path = `${session.user.id}/track_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.${ext}`;
      const { error } = await client.storage.from("music").upload(path, file, {
        upsert: true,
        contentType: file.type || "audio/mpeg",
      });
      if (error) return null;
      const { data } = client.storage.from("music").getPublicUrl(path);
      return data?.publicUrl ? { url: data.publicUrl, path } : null;
    } catch {
      return null;
    }
  }

  async function deleteAudioFromCloud(storagePath) {
    if (!client || !currentUser || !storagePath) return;
    try {
      await client.storage.from("music").remove([storagePath]);
    } catch (_) {}
  }

  async function pushCloudData(showNotification = false) {
    if (!client || !currentUser || isApplyingCloud) {
      if (showNotification) {
        window.showToast?.(client ? "Please Sign In to sync to cloud." : "Connect Supabase to sync across devices.");
      }
      return;
    }
    try {
      const { data: { session } } = await client.auth.getSession();
      if (!session) {
        if (showNotification) window.showToast?.("Session expired — please Sign Out and Sign In again!");
        return;
      }
      const theme = JSON.parse(localStorage.getItem("haefm_theme_v2") || "{}");
      if (theme.bgUrl === "__idb_local__" || (theme.bgUrl && theme.bgUrl.startsWith("blob:"))) {
        theme.bgUrl = "";
        theme.bgMode = "mesh";
      }
      const playlists = JSON.parse(localStorage.getItem("aurastream_playlists_v1") || "[]");
      const liked = JSON.parse(localStorage.getItem("aurastream_liked_v1") || "[]");
      const cloudTracks = JSON.parse(localStorage.getItem("haefm_cloud_tracks_v1") || "[]");
      const lang = localStorage.getItem("haefm_lang_v1") || "en";

      // Compact payload so user_metadata stays fast and lightweight
      const compactTrack = (t) => ({
        id: t.id,
        videoId: t.videoId,
        trackId: t.trackId,
        source: t.source,
        title: t.title,
        artist: t.artist,
        duration: t.duration,
        durationText: t.durationText,
        cover: t.cover,
        storagePath: t.storagePath,
        streamUrl: t.source === "local" ? undefined : t.streamUrl,
      });

      const syncPayload = {
        theme,
        lang,
        liked: liked.filter((t) => t.source !== "local").slice(0, 60).map(compactTrack),
        cloudTracks: cloudTracks.filter((t) => t.source === "cloud").slice(0, 80).map(compactTrack),
        playlists: playlists.slice(0, 15).map((p) => ({
          id: p.id,
          name: p.name,
          tracks: (p.tracks || []).filter((t) => t.source !== "local").slice(0, 40).map(compactTrack),
        })),
        updatedAt: Date.now(),
      };

      const { error } = await client.auth.updateUser({
        data: { haefm_sync: syncPayload },
      });

      if (error) {
        if (showNotification) window.showToast?.(`Sync error: ${error.message}`);
      } else if (showNotification) {
        window.showToast?.("Synced theme, playlists & liked songs to cloud ✓");
      }
    } catch (_) {
      if (showNotification) window.showToast?.("Sync failed. Please try again.");
    }
  }

  function scheduleAutoSync() {
    if (!client || !currentUser || isApplyingCloud) return;
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => pushCloudData(false), 800);
  }

  async function handleOAuth(provider) {
    if (!client) {
      window.showToast?.(`Connect Supabase in Settings to enable ${provider} login!`);
      return;
    }
    const { error } = await client.auth.signInWithOAuth({
      provider,
      options: { redirectTo: window.location.origin },
    });
    if (error) window.showToast?.(error.message);
  }

  function bindUI() {
    const modal = document.getElementById("auth-modal");
    const openModal = (screen = "signin") => {
      setAuthScreen(screen);
      modal?.classList.remove("hidden");
    };
    const closeModal = () => modal?.classList.add("hidden");

    document.getElementById("btn-auth-topbar")?.addEventListener("click", () => openModal("signin"));
    document.getElementById("btn-auth-close")?.addEventListener("click", closeModal);
    document.getElementById("btn-open-auth-from-settings")?.addEventListener("click", () => openModal("signin"));

    document.getElementById("btn-go-signup")?.addEventListener("click", () => setAuthScreen("signup"));
    document.getElementById("btn-go-signin")?.addEventListener("click", () => setAuthScreen("signin"));

    ["btn-oauth-google", "btn-oauth-google-2"].forEach((id) => {
      document.getElementById(id)?.addEventListener("click", () => handleOAuth("google"));
    });
    ["btn-oauth-facebook", "btn-oauth-facebook-2"].forEach((id) => {
      document.getElementById(id)?.addEventListener("click", () => handleOAuth("facebook"));
    });

    document.getElementById("btn-email-signin")?.addEventListener("click", async () => {
      const email = document.getElementById("signin-email-input").value.trim().toLowerCase();
      const pass = document.getElementById("signin-password-input").value;
      if (!email || !pass) {
        window.showToast?.("Please enter email and password.");
        return;
      }
      if (client) {
        const { data, error } = await client.auth.signInWithPassword({ email, password: pass });
        if (error) window.showToast?.(error.message);
        else {
          setUser(data.user, true);
          window.showToast?.("Signed in & synced your personal space ✓");
          closeModal();
        }
        return;
      }
      const users = getLocalUsers();
      const rec = users[email];
      const hash = await sha256(`${email}:${pass}`);
      if (!rec || rec.hash !== hash) {
        window.showToast?.("Invalid email or password.");
        return;
      }
      const userObj = { id: rec.id, email, name: rec.name };
      localStorage.setItem(LOCAL_SESSION_KEY, JSON.stringify(userObj));
      setUser(userObj, false);
      window.showToast?.(`Welcome back, ${rec.name}!`);
      closeModal();
    });

    document.getElementById("btn-email-signup")?.addEventListener("click", async () => {
      const name = document.getElementById("signup-name-input").value.trim();
      const email = document.getElementById("signup-email-input").value.trim().toLowerCase();
      const pass = document.getElementById("signup-password-input").value;
      const confirm = document.getElementById("signup-confirm-input").value;

      if (!name || !email || !pass) {
        window.showToast?.("Please fill in all fields.");
        return;
      }
      if (pass.length < 6) {
        window.showToast?.("Password must be at least 6 characters.");
        return;
      }
      if (pass !== confirm) {
        window.showToast?.("Passwords do not match!");
        return;
      }

      if (client) {
        const { data, error } = await client.auth.signUp({
          email,
          password: pass,
          options: { data: { full_name: name } },
        });
        if (error) window.showToast?.(error.message);
        else if (data?.session) {
          setUser(data.user, false);
          pushCloudData(false);
          window.showToast?.(`Welcome to haeFM, ${name} 🌸`);
          closeModal();
        } else {
          window.showToast?.("Account created! Check your email to confirm.");
          setAuthScreen("signin");
        }
        return;
      }

      const users = getLocalUsers();
      if (users[email]) {
        window.showToast?.("This email is already registered. Try signing in!");
        setAuthScreen("signin");
        return;
      }
      const hash = await sha256(`${email}:${pass}`);
      const id = `local_${Date.now()}`;
      users[email] = { id, name, email, hash };
      saveLocalUsers(users);
      const userObj = { id, name, email };
      localStorage.setItem(LOCAL_SESSION_KEY, JSON.stringify(userObj));
      setUser(userObj, false);
      window.showToast?.(`Account created! Welcome, ${name} 🌸`);
      closeModal();
    });

    document.getElementById("btn-auth-signout")?.addEventListener("click", async () => {
      if (client) await client.auth.signOut();
      localStorage.removeItem(LOCAL_SESSION_KEY);
      setUser(null, false);
      window.showToast?.("Signed out.");
      closeModal();
    });

    document.getElementById("btn-auth-sync-now")?.addEventListener("click", () => pushCloudData(true));

    const cfg = loadCfg();
    const urlEl = document.getElementById("supabase-url-input");
    const keyEl = document.getElementById("supabase-key-input");
    if (urlEl && cfg.url) urlEl.value = cfg.url;
    if (keyEl && cfg.anonKey) keyEl.value = cfg.anonKey;

    document.getElementById("btn-save-supabase")?.addEventListener("click", async () => {
      saveCfg(urlEl?.value || "", keyEl?.value || "");
      const ok = await initClient();
      window.showToast?.(ok ? "Supabase connected ✓" : "Invalid Supabase URL or Key.");
    });

    document.getElementById("btn-copy-sql")?.addEventListener("click", () => {
      navigator.clipboard?.writeText(SQL_SCHEMA).then(() => {
        window.showToast?.("Copied Supabase SQL schema to clipboard!");
      });
    });

    initClient();
  }

  return { bindUI, pushCloudData, scheduleAutoSync, uploadWallpaperToCloud, uploadAudioToCloud, deleteAudioFromCloud };
})();
