// haeFM Supabase Auth (Email/Password + Google + Facebook) & Cloud Sync
window.AuraAuth = (() => {
  const CFG_KEY = "haefm_supabase_cfg_v1";
  let client = null;
  let currentUser = null;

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
    try {
      return JSON.parse(localStorage.getItem(CFG_KEY) || "{}");
    } catch {
      return {};
    }
  }

  function saveCfg(url, anonKey) {
    localStorage.setItem(CFG_KEY, JSON.stringify({ url: url.trim(), anonKey: anonKey.trim() }));
  }

  function initClient() {
    const cfg = loadCfg();
    const statusEl = document.getElementById("supabase-status-text");
    if (cfg.url && cfg.anonKey && window.supabase?.createClient) {
      try {
        client = window.supabase.createClient(cfg.url, cfg.anonKey);
        if (statusEl) statusEl.textContent = "Connected to Supabase ✓";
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
    if (statusEl) statusEl.textContent = "Not connected — paste your free Supabase URL & Anon Key in Settings.";
    return false;
  }

  function setUser(user) {
    currentUser = user;
    const btn = document.getElementById("btn-auth-topbar");
    const signedInBox = document.getElementById("auth-signed-in-box");
    const formBox = document.getElementById("auth-form-box");
    const emailLabel = document.getElementById("auth-user-email");

    if (user) {
      const name = user.user_metadata?.full_name || user.email?.split("@")[0] || "Account";
      if (btn) {
        btn.innerHTML = `<i data-lucide="user-check"></i><span>${name}</span>`;
        lucide.createIcons({ nodes: [btn] });
      }
      if (signedInBox) signedInBox.classList.remove("hidden");
      if (formBox) formBox.classList.add("hidden");
      if (emailLabel) emailLabel.textContent = user.email || name;
      pullCloudData();
    } else {
      if (btn) {
        const label = window.AuraI18n ? window.AuraI18n.t("sign_in") : "Sign In";
        btn.innerHTML = `<i data-lucide="user"></i><span data-i18n="sign_in">${label}</span>`;
        lucide.createIcons({ nodes: [btn] });
      }
      if (signedInBox) signedInBox.classList.add("hidden");
      if (formBox) formBox.classList.remove("hidden");
    }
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
    if (!client || !currentUser) return;
    try {
      const theme = JSON.parse(localStorage.getItem("aurastream_theme_v1") || "{}");
      const playlists = JSON.parse(localStorage.getItem("aurastream_playlists_v1") || "[]");
      const liked = JSON.parse(localStorage.getItem("aurastream_liked_v1") || "[]");
      await client.from("haefm_user_data").upsert({
        user_id: currentUser.id,
        theme,
        playlists,
        liked,
        updated_at: new Date().toISOString(),
      });
      window.showToast?.("Synced theme & playlists to cloud ✓");
    } catch (e) {
      window.showToast?.("Cloud sync skipped (check Supabase table setup).");
    }
  }

  function requireClient() {
    if (client) return true;
    window.showToast?.("Paste your Supabase Project URL & Anon Key in Settings → Account first!");
    return false;
  }

  function bindUI() {
    const modal = document.getElementById("auth-modal");
    const openModal = () => modal?.classList.remove("hidden");
    const closeModal = () => modal?.classList.add("hidden");

    document.getElementById("btn-auth-topbar")?.addEventListener("click", openModal);
    document.getElementById("btn-auth-close")?.addEventListener("click", closeModal);
    document.getElementById("btn-open-auth-from-settings")?.addEventListener("click", openModal);

    // OAuth Google & Facebook
    document.getElementById("btn-oauth-google")?.addEventListener("click", async () => {
      if (!requireClient()) return;
      const { error } = await client.auth.signInWithOAuth({
        provider: "google",
        options: { redirectTo: window.location.origin },
      });
      if (error) window.showToast?.(error.message);
    });

    document.getElementById("btn-oauth-facebook")?.addEventListener("click", async () => {
      if (!requireClient()) return;
      const { error } = await client.auth.signInWithOAuth({
        provider: "facebook",
        options: { redirectTo: window.location.origin },
      });
      if (error) window.showToast?.(error.message);
    });

    // Email Sign In & Sign Up
    const emailInput = document.getElementById("auth-email-input");
    const passInput = document.getElementById("auth-password-input");

    document.getElementById("btn-email-signin")?.addEventListener("click", async () => {
      if (!requireClient()) return;
      const { error } = await client.auth.signInWithPassword({
        email: emailInput.value.trim(),
        password: passInput.value,
      });
      if (error) window.showToast?.(error.message);
      else {
        window.showToast?.("Signed in successfully!");
        closeModal();
      }
    });

    document.getElementById("btn-email-signup")?.addEventListener("click", async () => {
      if (!requireClient()) return;
      const { error } = await client.auth.signUp({
        email: emailInput.value.trim(),
        password: passInput.value,
      });
      if (error) window.showToast?.(error.message);
      else window.showToast?.("Account created! Check your email to confirm.");
    });

    document.getElementById("btn-auth-signout")?.addEventListener("click", async () => {
      if (!client) return;
      await client.auth.signOut();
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
