import os
import socket
import sys
import threading
import time
from pathlib import Path

# Support both direct Python run and PyInstaller frozen .exe
BASE_DIR = Path(getattr(sys, "_MEIPASS", Path(__file__).parent))
sys.path.insert(0, str(BASE_DIR))

import server as haefm_server  # noqa: E402


def find_free_port(preferred: int = 8765) -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        if s.connect_ex(("127.0.0.1", preferred)) != 0:
            return preferred
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def start_embedded_server(port: int):
    haefm_server.PUBLIC_DIR = BASE_DIR / "public"
    # Pre-configure live Supabase Cloud sync if not overridden by env
    os.environ.setdefault("SUPABASE_URL", "https://fimiyxlemywcftzkrgen.supabase.co")
    httpd = haefm_server.ThreadingHTTPServer(("127.0.0.1", port), haefm_server.AuraHandler)
    httpd.serve_forever()


def main():
    port = find_free_port(8765)
    t = threading.Thread(target=start_embedded_server, args=(port,), daemon=True)
    t.start()

    url = f"http://127.0.0.1:{port}"
    for _ in range(40):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            if s.connect_ex(("127.0.0.1", port)) == 0:
                break
        time.sleep(0.08)

    try:
        import webview  # pywebview native Windows WebView2 window

        storage_dir = Path(os.environ.get("LOCALAPPDATA", BASE_DIR)) / "haeFM_Desktop_Data"
        storage_dir.mkdir(parents=True, exist_ok=True)

        webview.create_window(
            title="haeFM — Personal Music Space",
            url=url,
            width=1360,
            height=860,
            min_size=(960, 640),
            background_color="#07090f",
            text_select=False,
        )
        webview.start(
            gui="edgechromium",
            private_mode=False,
            storage_path=str(storage_dir),
        )
    except Exception:
        # Graceful fallback to standalone desktop browser window if WebView2 unavailable
        import haeFM_Desktop
        haeFM_Desktop.main()


if __name__ == "__main__":
    main()
