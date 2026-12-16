// haeFM Auth: Dedicated Sign In & Create Account screens (Supabase Cloud + Local Account fallback)
window.AuraAuth = (() => {
  const CFG_KEY = "haefm_supabase_cfg_v1";
  const LOCAL_USERS_KEY = "haefm_local_users_v1";
  const LOCAL_SESSION_KEY = "haefm_local_session_v1";

  let client = null;
  let currentUser = null;
  let authScreen = "signin"; // signin | signup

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
      if (sub) sub.textContent = client ? "Synced with Supabase Cloud" : "Local haeFM Account";
      signInView?.classList.add("hidden");
      signUpView?.classList.add("hidden");
      signedInBox?.classList.remove("hidden");
      return;
    }

    signedInBox?.classList.add("hidden");
    if (mode === "signup") {
      if (heading) heading.textContent = "Create Account";
      if (sub) sub.textContent = "Join haeFM and customize your personal music space";
      signInView?.classList.add("hidden");
      signUpView?.classList.remove("hidden");
    } else {
      if (heading) heading.textContent = "Welcome back";
      if (sub) sub.textContent = "Sign in to your haeFM personal space";
      signUpView?.classList.add("hidden");
      signInView?.classList.remove("hidden");
    }
  }

  function setUser(user) {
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
      if (client) pullCloudData();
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
    // Auto-load global Supabase config from server environment (for all visitors across all browsers/devices)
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
        if (statusEl) statusEl.textContent = "Connected to Supabase Cloud ✓";
        client.auth.getSession().then(({ data }) => {
          setUser(data?.session?.user || null);
        });
        client.auth.onAuthStateChange((_event, session) => {
          setUser(session?.user || null);
        });
        return true;
      } catch (e) {
        console.warn("Supabase init failed:", e);
      }
    }
    client = null;
    if (statusEl) {
      statusEl.textContent = "Local account mode active. Connect Supabase to enable Google/Facebook & cloud sync.";
    }
    try {
      const savedLocal = JSON.parse(localStorage.getItem(LOCAL_SESSION_KEY) || "null");
      if (savedLocal) setUser(savedLocal);
    } catch (_) {}
    return false;
  }

  async function pullCloudData() {
    if (!client || !currentUser) return;
    try {
      const { data } = await client
        .from("haefm_user_data")
        .select("*")
        .eq("user_id", currentUser.id)
        .maybeSingle();
      if (data?.theme && Object.keys(data.theme).length) {
        window.AuraStudio?.applyTheme(data.theme);
      }
      if (Array.isArray(data?.playlists)) {
        localStorage.setItem("aurastream_playlists_v1", JSON.stringify(data.playlists));
      }
      if (Array.isArray(data?.liked)) {
        localStorage.setItem("aurastream_liked_v1", JSON.stringify(data.liked));
      }
    } catch (_) {}
  }

  async function pushCloudData() {
    if (!client || !currentUser) {
      window.showToast?.("Saved locally! Connect Supabase in Settings to sync across devices.");
      return;
    }
    try {
      const theme = JSON.parse(localStorage.getItem("haefm_theme_v2") || "{}");
      const playlists = JSON.parse(localStorage.getItem("aurastream_playlists_v1") || "[]");
      const liked = JSON.parse(localStorage.getItem("aurastream_liked_v1") || "[]");
      await client.from("haefm_user_data").upsert({
        user_id: currentUser.id,
        theme,
        playlists,
        liked,
        updated_at: new Date().toISOString(),
      });
      window.showToast?.("Synced theme & playlists to Supabase Cloud ✓");
    } catch {
      window.showToast?.("Cloud sync skipped (check Supabase SQL table).");
    }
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

    // Switch between Sign In & Create Account pages
    document.getElementById("btn-go-signup")?.addEventListener("click", () => setAuthScreen("signup"));
    document.getElementById("btn-go-signin")?.addEventListener("click", () => setAuthScreen("signin"));

    // OAuth Google & Facebook
    ["btn-oauth-google", "btn-oauth-google-2"].forEach((id) => {
      document.getElementById(id)?.addEventListener("click", () => handleOAuth("google"));
    });
    ["btn-oauth-facebook", "btn-oauth-facebook-2"].forEach((id) => {
      document.getElementById(id)?.addEventListener("click", () => handleOAuth("facebook"));
    });

    // Sign In submit
    document.getElementById("btn-email-signin")?.addEventListener("click", async () => {
      const email = document.getElementById("signin-email-input").value.trim().toLowerCase();
      const pass = document.getElementById("signin-password-input").value;
      if (!email || !pass) {
        window.showToast?.("Please enter email and password.");
        return;
      }
      if (client) {
        const { error } = await client.auth.signInWithPassword({ email, password: pass });
        if (error) window.showToast?.(error.message);
        else {
          window.showToast?.("Welcome back to haeFM!");
          closeModal();
        }
        return;
      }
      // Local account fallback
      const users = getLocalUsers();
      const rec = users[email];
      const hash = await sha256(`${email}:${pass}`);
      if (!rec || rec.hash !== hash) {
        window.showToast?.("Invalid email or password.");
        return;
      }
      const userObj = { id: rec.id, email, name: rec.name };
      localStorage.setItem(LOCAL_SESSION_KEY, JSON.stringify(userObj));
      setUser(userObj);
      window.showToast?.(`Welcome back, ${rec.name}!`);
      closeModal();
    });

    // Create Account submit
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
        const { error } = await client.auth.signUp({
          email,
          password: pass,
          options: { data: { full_name: name } },
        });
        if (error) window.showToast?.(error.message);
        else {
          window.showToast?.("Account created! Check your email to confirm.");
          setAuthScreen("signin");
        }
        return;
      }

      // Local account fallback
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
      setUser(userObj);
      window.showToast?.(`Account created! Welcome, ${name} 🌸`);
      closeModal();
    });

    document.getElementById("btn-auth-signout")?.addEventListener("click", async () => {
      if (client) await client.auth.signOut();
      localStorage.removeItem(LOCAL_SESSION_KEY);
      setUser(null);
      window.showToast?.("Signed out.");
      closeModal();
    });

    document.getElementById("btn-auth-sync-now")?.addEventListener("click", () => pushCloudData());

    // Supabase Config Save in Settings
    const cfg = loadCfg();
    const urlEl = document.getElementById("supabase-url-input");
    const keyEl = document.getElementById("supabase-key-input");
    if (urlEl && cfg.url) urlEl.value = cfg.url;
    if (keyEl && cfg.anonKey) keyEl.value = cfg.anonKey;

    document.getElementById("btn-save-supabase")?.addEventListener("click", () => {
      saveCfg(urlEl?.value || "", keyEl?.value || "");
      const ok = initClient();
      window.showToast?.(ok ? "Supabase connected ✓" : "Invalid Supabase URL or Key.");
    });

    document.getElementById("btn-copy-sql")?.addEventListener("click", () => {
      navigator.clipboard?.writeText(SQL_SCHEMA).then(() => {
        window.showToast?.("Copied Supabase SQL schema to clipboard!");
      });
    });

    initClient();
  }

  return { bindUI, pushCloudData };
})();
