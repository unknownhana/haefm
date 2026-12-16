import os
import shutil
import socket
import subprocess
import sys
import threading
import time
import webbrowser
from pathlib import Path

# Support both normal Python run and PyInstaller frozen .exe
BASE_DIR = Path(getattr(sys, "_MEIPASS", Path(__file__).parent))
sys.path.insert(0, str(BASE_DIR))

import server as haefm_server  # noqa: E402

PORT = 8765
URL = f"http://127.0.0.1:{PORT}"


def is_port_open(port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.settimeout(0.3)
        return s.connect_ex(("127.0.0.1", port)) == 0


def start_backend():
    haefm_server.PUBLIC_DIR = BASE_DIR / "public"
    httpd = haefm_server.ThreadingHTTPServer(("127.0.0.1", PORT), haefm_server.AuraHandler)
    httpd.serve_forever()


def find_chromium_browser():
    candidates = [
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
        os.path.expandvars(r"%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe"),
        os.path.expandvars(r"%LOCALAPPDATA%\BraveSoftware\Brave-Browser\Application\brave.exe"),
    ]
    for path in candidates:
        if os.path.exists(path):
            return path
    return shutil.which("msedge") or shutil.which("chrome")


def main():
    started_here = False
    if not is_port_open(PORT):
        t = threading.Thread(target=start_backend, daemon=True)
        t.start()
        started_here = True
        for _ in range(30):
            if is_port_open(PORT):
                break
            time.sleep(0.1)

    browser = find_chromium_browser()
    profile_dir = Path(os.environ.get("LOCALAPPDATA", BASE_DIR)) / "haeFM_Beta_Profile"
    profile_dir.mkdir(parents=True, exist_ok=True)

    if browser:
        proc = subprocess.Popen(
            [
                browser,
                f"--app={URL}",
                f"--user-data-dir={profile_dir}",
                "--window-size=1360,860",
                "--disable-features=TranslateUI",
            ],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        if started_here:
            proc.wait()
    else:
        webbrowser.open(URL)
        if started_here:
            try:
                while True:
                    time.sleep(1)
            except KeyboardInterrupt:
                pass


if __name__ == "__main__":
    main()
