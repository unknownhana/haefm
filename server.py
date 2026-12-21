from concurrent.futures import ThreadPoolExecutor
import http.server
import json
import os
import re
import socketserver
import struct
import threading
import time
import unicodedata
import urllib.parse
import urllib.request
from pathlib import Path

TRENDING_CACHE = {}
WALLPAPER_CACHE = {}
RADIO_CACHE = {}
EMBED_CACHE = {}
CACHE_TTL_SECONDS = 600
EMBED_CACHE_TTL_SECONDS = 1800

PORT = int(os.environ.get("PORT", "8765"))
HOST = "0.0.0.0" if os.environ.get("PORT") else "127.0.0.1"
PUBLIC_DIR = Path(__file__).parent / "public"

HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) "
        "Chrome/124.0.0.0 Safari/537.36"
    ),
    "Accept-Language": "vi-VN,vi;q=0.9,en-US;q=0.8,en;q=0.7",
}


def http_get_text(url: str, timeout: int = 10) -> str:
    req = urllib.request.Request(url, headers=HEADERS)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read().decode("utf-8", errors="replace")


def parse_duration_to_seconds(text: str) -> int:
    if not text:
        return 0
    parts = [p for p in text.strip().split(":") if p.isdigit()]
    if len(parts) == 3:
        return int(parts[0]) * 3600 + int(parts[1]) * 60 + int(parts[2])
    if len(parts) == 2:
        return int(parts[0]) * 60 + int(parts[1])
    if len(parts) == 1:
        return int(parts[0])
    return 0


COMPILATION_PATTERN = re.compile(
    r"(top\s*\d+|liên khúc|lien khuc|tuyển tập|tuyen tap|bảng xếp hạng|bang xep hang|playlist|nonstop|1 giờ|1 hour|mix\b|compilation)",
    re.IGNORECASE,
)


def search_youtube(query: str, limit: int = 18, filter_compilations: bool = False) -> list:
    encoded = urllib.parse.quote_plus(query)
    url = f"https://www.youtube.com/results?search_query={encoded}"
    html = http_get_text(url, timeout=12)

    match = re.search(r"var ytInitialData = (\{.*?\});</script>", html, re.DOTALL)
    if not match:
        match = re.search(r"ytInitialData\s*=\s*(\{.*?\});", html, re.DOTALL)
    if not match:
        return []

    data = json.loads(match.group(1))
    results = []
    seen = set()

    def walk(obj):
        if len(results) >= limit:
            return
        if isinstance(obj, dict):
            if "videoRenderer" in obj:
                vr = obj["videoRenderer"]
                vid = vr.get("videoId")
                if vid and vid not in seen:
                    title_runs = vr.get("title", {}).get("runs", [])
                    title = "".join(r.get("text", "") for r in title_runs).strip()
                    owner_runs = vr.get("ownerText", {}).get("runs", [])
                    artist = "".join(r.get("text", "") for r in owner_runs).strip() or "YouTube"
                    dur_text = vr.get("lengthText", {}).get("simpleText", "")
                    duration = parse_duration_to_seconds(dur_text)
                    # Skip livestreams and long >10 min compilations for clean music tracks
                    if title and 60 <= duration <= 600:
                        if filter_compilations and COMPILATION_PATTERN.search(title):
                            return
                        seen.add(vid)
                        results.append({
                            "id": f"yt_{vid}",
                            "videoId": vid,
                            "source": "youtube",
                            "title": title,
                            "artist": artist,
                            "duration": duration,
                            "durationText": dur_text,
                            "cover": f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg",
                        })
            else:
                for v in obj.values():
                    walk(v)
        elif isinstance(obj, list):
            for item in obj:
                walk(item)

    walk(data)
    return results


def is_youtube_embeddable(video_id: str) -> bool:
    if not video_id:
        return False
    now = time.time()
    cached = EMBED_CACHE.get(video_id)
    if cached and (now - cached[0]) < EMBED_CACHE_TTL_SECONDS:
        return cached[1]
    try:
        html = http_get_text(f"https://www.youtube.com/watch?v={urllib.parse.quote(video_id)}", timeout=6)
        status_m = re.search(r'"playabilityStatus":\{"status":"([^"]+)"', html)
        embed_m = re.search(r'"playableInEmbed":(true|false)', html)
        status_ok = (status_m.group(1) == "OK") if status_m else True
        embed_ok = (embed_m.group(1) == "true") if embed_m else True
        ok = bool(status_ok and embed_ok)
    except Exception:
        ok = False
    EMBED_CACHE[video_id] = (now, ok)
    return ok


def clean_track_title(title: str) -> str:
    s = re.sub(r"[\(\[\{][^)\]\}]*(official|mv|m/v|video|audio|lyric|hd|4k|visualizer|live)[^)\]\}]*[\)\]\}]", " ", title or "", flags=re.IGNORECASE)
    s = re.sub(r"\b(official\s*m/?v|official\s*music\s*video|official\s*video|official\s*audio)\b", " ", s, flags=re.IGNORECASE)
    return re.sub(r"\s+", " ", s).strip() or (title or "").strip()


def pick_embeddable_youtube(candidates: list, exclude_ids: set = None):
    exclude = exclude_ids or set()
    filtered = [c for c in (candidates or []) if c.get("videoId") and c["videoId"] not in exclude]
    if not filtered:
        return None
    batch = filtered[:5]
    with ThreadPoolExecutor(max_workers=len(batch)) as ex:
        flags = list(ex.map(lambda c: is_youtube_embeddable(c["videoId"]), batch))
    for cand, ok in zip(batch, flags):
        if ok:
            return cand
    return None


def find_embeddable_youtube_fallback(title: str, artist: str = "", exclude_ids: set = None):
    exclude = set(exclude_ids or set())
    base_title = clean_track_title(title)
    clean_artist = (artist or "").strip()
    if clean_artist.lower() in ("youtube", "various artists", "unknown"):
        clean_artist = ""

    queries = []
    if clean_artist and clean_artist.lower() not in base_title.lower():
        queries.append(f"{base_title} {clean_artist} lyrics")
        queries.append(f"{base_title} {clean_artist} audio")
        queries.append(f"{base_title} {clean_artist}")
    else:
        queries.append(f"{base_title} lyrics")
        queries.append(f"{base_title} audio")
        queries.append(base_title)

    checked_ids = set(exclude)
    for q in queries:
        if not q.strip():
            continue
        try:
            hits = search_youtube(q, limit=6, filter_compilations=True)
            best = pick_embeddable_youtube(hits, checked_ids)
            if best:
                return best
            for h in hits[:5]:
                if h.get("videoId"):
                    checked_ids.add(h["videoId"])
        except Exception:
            continue
    return None


def normalize_vi(text: str) -> str:
    if not text:
        return ""
    s = text.lower().replace("đ", "d")
    s = unicodedata.normalize("NFD", s)
    s = "".join(ch for ch in s if unicodedata.category(ch) != "Mn")
    return re.sub(r"\s+", " ", re.sub(r"[^a-z0-9\s]", " ", s)).strip()


def matches_query_strict(query: str, title: str, artist: str) -> bool:
    nq = normalize_vi(query)
    if not nq:
        return True
    haystack = normalize_vi(f"{title} {artist}")
    # Exact word-boundary phrase match (prevents "hung" matching "chung" or "hungtito")
    return bool(re.search(rf"\b{re.escape(nq)}\b", haystack))


def search_audius(query: str, limit: int = 12, strict: bool = True) -> list:
    encoded = urllib.parse.quote_plus(query)
    url = (
        f"https://discoveryprovider.audius.co/v1/tracks/search"
        f"?query={encoded}&app_name=haeFM"
    )
    raw = http_get_text(url, timeout=10)
    payload = json.loads(raw)
    tracks = []
    for item in payload.get("data", []):
        tid = item.get("id")
        if not tid:
            continue
        title = item.get("title") or "Untitled"
        artist = (item.get("user") or {}).get("name") or "Audius Artist"
        if strict and not matches_query_strict(query, title, artist):
            continue
        artwork = item.get("artwork") or {}
        cover = (
            artwork.get("480x480")
            or artwork.get("150x150")
            or artwork.get("1000x1000")
            or ""
        )
        duration = int(item.get("duration") or 0)
        mins, secs = divmod(duration, 60)
        tracks.append({
            "id": f"au_{tid}",
            "trackId": tid,
            "source": "audius",
            "title": title,
            "artist": artist,
            "duration": duration,
            "durationText": f"{mins}:{secs:02d}",
            "cover": cover,
            "streamUrl": f"https://discoveryprovider.audius.co/v1/tracks/{tid}/stream?app_name=haeFM",
        })
        if len(tracks) >= limit:
            break
    return tracks


def get_audius_trending(limit: int = 12) -> list:
    url = "https://discoveryprovider.audius.co/v1/tracks/trending?app_name=haeFM"
    raw = http_get_text(url, timeout=10)
    payload = json.loads(raw)
    tracks = []
    for item in payload.get("data", [])[:limit]:
        tid = item.get("id")
        if not tid:
            continue
        artwork = item.get("artwork") or {}
        cover = (
            artwork.get("480x480")
            or artwork.get("150x150")
            or artwork.get("1000x1000")
            or ""
        )
        duration = int(item.get("duration") or 0)
        mins, secs = divmod(duration, 60)
        tracks.append({
            "id": f"au_{tid}",
            "trackId": tid,
            "source": "audius",
            "title": item.get("title") or "Untitled",
            "artist": (item.get("user") or {}).get("name") or "Audius Artist",
            "duration": duration,
            "durationText": f"{mins}:{secs:02d}",
            "cover": cover,
            "streamUrl": f"https://discoveryprovider.audius.co/v1/tracks/{tid}/stream?app_name=haeFM",
        })
    return tracks


def search_albums_itunes(query: str, limit: int = 8) -> list:
    encoded = urllib.parse.quote_plus(query)
    albums = []
    seen = set()

    for country in ("vn", "us"):
        if len(albums) >= limit:
            break
        try:
            url = (
                f"https://itunes.apple.com/search"
                f"?term={encoded}&entity=album&country={country}&limit={limit}"
            )
            data = json.loads(http_get_text(url, timeout=8))
            for item in data.get("results", []):
                cid = item.get("collectionId")
                name = item.get("collectionName")
                if not cid or not name or cid in seen:
                    continue
                seen.add(cid)
                art = (item.get("artworkUrl100") or "").replace("100x100bb", "480x480bb")
                year = (item.get("releaseDate") or "")[:4]
                albums.append({
                    "id": str(cid),
                    "title": name,
                    "artist": item.get("artistName") or query,
                    "cover": art,
                    "year": year,
                    "trackCount": int(item.get("trackCount") or 0),
                    "isAutoMix": False,
                })
                if len(albums) >= limit:
                    break
        except Exception:
            continue
    return albums


def get_album_tracks_itunes(collection_id: str) -> dict:
    for country in ("vn", "us"):
        try:
            url = f"https://itunes.apple.com/lookup?id={urllib.parse.quote_plus(collection_id)}&entity=song&country={country}"
            data = json.loads(http_get_text(url, timeout=8))
            results = data.get("results", [])
            if not results:
                continue
            info = results[0]
            art = (info.get("artworkUrl100") or "").replace("100x100bb", "480x480bb")
            tracks = []
            for item in results[1:]:
                if item.get("wrapperType") != "track":
                    continue
                ms = int(item.get("trackTimeMillis") or 0)
                dur = ms // 1000
                mins, secs = divmod(dur, 60)
                tracks.append({
                    "id": f"it_{item.get('trackId')}",
                    "source": "itunes_pending",
                    "title": item.get("trackName") or "Untitled",
                    "artist": item.get("artistName") or info.get("artistName") or "",
                    "duration": dur,
                    "durationText": f"{mins}:{secs:02d}" if dur > 0 else "",
                    "cover": (item.get("artworkUrl100") or art).replace("100x100bb", "480x480bb"),
                })
            if tracks:
                return {
                    "id": str(collection_id),
                    "title": info.get("collectionName") or "Album",
                    "artist": info.get("artistName") or "",
                    "cover": art,
                    "year": (info.get("releaseDate") or "")[:4],
                    "tracks": tracks,
                }
        except Exception:
            continue
    return {"id": str(collection_id), "title": "Album", "artist": "", "cover": "", "tracks": []}


VI_CHAR_RE = re.compile(
    r"[àáảãạăằắẳẵặâầấẩẫậèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵđ]",
    re.IGNORECASE,
)
NON_VN_GENRES = {"k-pop", "j-pop", "mandopop", "cantopop", "c-pop", "anime", "latin"}
VN_ARTIST_HINTS = (
    "soobin", "binz", "grey d", "hieuthuhai", "rpt mck", "mck", "orange", "tlinh",
    "wren evans", "low g", "osad", "hngle", "dangrangto", "donal", "obito", "wxrdie",
    "congb", "rhyder", "amee", "min", "erik", "justatee", "andree", "karik", "rhymastic",
    "b ray", "2pillz", "wean", "da lab", "chillies", "the masked singer", "say hi",
    "vstra", "marzuz", "mono", "son tung", "sơn tùng", "den", "đen", "vu.", "vũ.",
    "lyly", "anh tu", "hoa minzy", "toc tien", "bich phuong", "phuong ly", "jack",
    "phan manh quynh", "truc nhan", "noo phuoc thinh", "dong nhi", "bui truong linh",
    "quang hung", "captain boy", "phap kieu", "coolkid", "hurrykng", "negav", "duong domic",
)


def is_vietnamese_chart_track(item: dict) -> bool:
    genres = {str(g.get("name", "")).lower() for g in (item.get("genres") or [])}
    if genres & NON_VN_GENRES:
        return False
    combined = f"{item.get('name', '')} {item.get('artistName', '')}"
    if VI_CHAR_RE.search(combined):
        return True
    lower_c = combined.lower()
    return any(hint in lower_c for hint in VN_ARTIST_HINTS)


def fetch_apple_top_50(country: str) -> list:
    limit_req = 100 if country == "vn" else 50
    url = f"https://rss.applemarketingtools.com/api/v2/{country}/music/most-played/{limit_req}/songs.json"
    data = json.loads(http_get_text(url, timeout=8))
    tracks = []
    for item in data.get("feed", {}).get("results", []):
        if country == "vn" and not is_vietnamese_chart_track(item):
            continue
        sid = item.get("id")
        name = item.get("name")
        artist = item.get("artistName") or ""
        if not sid or not name:
            continue
        art = (item.get("artworkUrl100") or "").replace("100x100bb", "480x480bb")
        tracks.append({
            "id": f"chart_{country}_{sid}",
            "source": "itunes_pending",
            "title": name,
            "artist": artist,
            "duration": 0,
            "durationText": "",
            "cover": art,
        })
        if len(tracks) >= 50:
            break
    return tracks


def fetch_itunes_50(term: str, country: str, vn_only: bool = False, limit: int = 50) -> list:
    url = (
        f"https://itunes.apple.com/search"
        f"?term={urllib.parse.quote_plus(term)}&entity=song&country={country}&limit={limit}"
    )
    data = json.loads(http_get_text(url, timeout=8))
    tracks = []
    seen = set()
    for item in data.get("results", []):
        tid = item.get("trackId")
        name = item.get("trackName")
        artist = item.get("artistName") or ""
        if vn_only:
            fake_chart_item = {
                "name": name or "",
                "artistName": artist,
                "genres": [{"name": item.get("primaryGenreName") or ""}],
            }
            if not is_vietnamese_chart_track(fake_chart_item):
                continue
        key = (name or "").lower()
        if not tid or not name or key in seen:
            continue
        seen.add(key)
        ms = int(item.get("trackTimeMillis") or 0)
        dur = ms // 1000
        mins, secs = divmod(dur, 60)
        art = (item.get("artworkUrl100") or "").replace("100x100bb", "480x480bb")
        tracks.append({
            "id": f"it_{tid}",
            "source": "itunes_pending",
            "title": name,
            "artist": artist,
            "duration": dur,
            "durationText": f"{mins}:{secs:02d}" if dur > 0 else "",
            "cover": art,
        })
        if len(tracks) >= limit:
            break
    return tracks


def fetch_itunes_multi(terms: list, country: str, vn_only: bool = False) -> list:
    tracks = []
    seen = set()

    def run_term(t):
        try:
            return fetch_itunes_50(t, country, vn_only=vn_only, limit=25)
        except Exception:
            return []

    with ThreadPoolExecutor(max_workers=4) as pool:
        batches = list(pool.map(run_term, terms))

    # Interleave results across artists/queries so the list feels diverse and rich
    max_len = max((len(b) for b in batches), default=0)
    for i in range(max_len):
        for b in batches:
            if i < len(b):
                tr = b[i]
                key = tr["title"].lower()
                if key not in seen:
                    seen.add(key)
                    tracks.append(tr)
                if len(tracks) >= 50:
                    return tracks
    return tracks


def fetch_trending_50(region: str, category: str) -> list:
    cache_key = (region, category)
    now = time.time()
    cached = TRENDING_CACHE.get(cache_key)
    if cached and (now - cached[0]) < CACHE_TTL_SECONDS:
        return cached[1]

    if region in ("audio_vn", "audio_intl", "audio"):
        queries_map = {
            ("audio_vn", "trending"): ["vpop", "vietnam", "son tung", "nhac tre", "vinahouse"],
            ("audio_vn", "new"): ["vietnam remix", "vpop", "rap viet", "nhac viet"],
            ("audio_vn", "chill"): ["lofi viet", "vietnam chill", "acoustic viet", "ballad viet"],
            ("audio_intl", "trending"): ["pop", "hits", "dance", "r&b"],
            ("audio_intl", "new"): ["indie pop", "electronic", "synthwave", "house"],
            ("audio_intl", "chill"): ["lofi", "chillhop", "ambient", "acoustic"],
        }
        key = ("audio_intl" if region == "audio" else region, category)
        q_list = queries_map.get(key, ["lofi", "chill", "pop"])

        tracks = []
        seen_ids = set()

        if key == ("audio_intl", "trending"):
            try:
                for t in get_audius_trending(limit=25):
                    if t["id"] not in seen_ids:
                        seen_ids.add(t["id"])
                        tracks.append(t)
            except Exception:
                pass

        def run_au(q):
            try:
                return search_audius(q, limit=18, strict=False)
            except Exception:
                return []

        with ThreadPoolExecutor(max_workers=4) as pool:
            for batch in pool.map(run_au, q_list):
                for t in batch:
                    if t["id"] not in seen_ids:
                        seen_ids.add(t["id"])
                        tracks.append(t)
                    if len(tracks) >= 50:
                        break
                if len(tracks) >= 50:
                    break

        tracks = tracks[:50]
        TRENDING_CACHE[cache_key] = (now, tracks)
        return tracks

    country = "vn" if region == "vn" else "us"
    tracks = []

    try:
        if category == "trending":
            tracks = fetch_apple_top_50(country)
            if len(tracks) < 40:
                tracks = fetch_itunes_50("V-Pop" if region == "vn" else "Top Hits Pop", country, vn_only=(region == "vn"))
        elif category == "new":
            if region == "vn":
                tracks = fetch_itunes_multi(
                    ["Sơn Tùng", "SOOBIN", "HIEUTHUHAI", "tlinh", "GREY D", "Wren Evans"],
                    "vn",
                    vn_only=True,
                )
            else:
                tracks = fetch_itunes_50("Pop Hits", country)
        elif category == "chill":
            if region == "vn":
                tracks = fetch_itunes_multi(
                    ["Vũ.", "Chillies", "Ngọt", "Hoàng Dũng", "Thịnh Suy", "Hà Anh Tuấn", "Đen"],
                    "vn",
                    vn_only=True,
                )
            else:
                tracks = fetch_itunes_50("Chill Indie Pop", country)
    except Exception:
        try:
            tracks = fetch_itunes_50("V-Pop" if region == "vn" else "Top Hits Pop", country, vn_only=(region == "vn"))
        except Exception:
            tracks = []

    # Fallback to YouTube if Apple/iTunes returns fewer than 20 tracks
    if len(tracks) < 20:
        fallback_q = "official mv nhac tre viet nam hot" if region == "vn" else "official music video pop hits"
        try:
            tracks.extend(search_youtube(fallback_q, limit=30, filter_compilations=True))
        except Exception:
            pass

    tracks = tracks[:50]
    TRENDING_CACHE[cache_key] = (now, tracks)
    return tracks


def search_live_wallpapers(query: str, limit: int = 24) -> list:
    raw_q = normalize_vi(query or "anime")
    tag_aliases = {
        "nature": "anime-nature",
        "thien nhien": "anime-nature",
        "mua": "rain",
        "sao troi": "night",
        "stars": "night",
        "may troi": "sky",
        "clouds": "sky",
        "thanh pho": "cyberpunk",
        "city": "cyberpunk",
        "hoa anh dao": "sakura",
        "de thuong": "cute",
        "ao": "fantasy",
    }
    slug = tag_aliases.get(raw_q) or re.sub(r"[^a-z0-9]+", "-", raw_q).strip("-") or "anime"

    now = time.time()
    cached = WALLPAPER_CACHE.get(slug)
    if cached and (now - cached[0]) < CACHE_TTL_SECONDS:
        return cached[1][:limit]

    items = []
    seen = set()
    urls_to_try = [
        f"https://motionbgs.com/tag:{slug}",
        f"https://motionbgs.com/search?q={urllib.parse.quote_plus(query or 'anime')}",
        "https://motionbgs.com/tag:anime",
    ]
    for url in urls_to_try:
        try:
            html = http_get_text(url, timeout=8)
            matches = re.findall(
                r"/i/c/364x205(/media/(\d+)/([a-z0-9-]+?)(?:\.\d+x\d+)?\.jpg)",
                html,
            )
            for thumb_rel, mid, mslug in matches:
                if mid in seen:
                    continue
                seen.add(mid)
                is_4k = "3840x2160" in thumb_rel
                items.append({
                    "id": mid,
                    "title": mslug.replace("-", " ").title(),
                    "quality": "4K" if is_4k else "HD",
                    "url": f"https://motionbgs.com/dl/4k/{mid}" if is_4k else f"https://motionbgs.com/dl/hd/{mid}",
                    "fallbackUrl": f"https://motionbgs.com/dl/hd/{mid}",
                    "thumb": f"https://motionbgs.com/i/c/364x205{thumb_rel}",
                })
                if len(items) >= limit:
                    break
            if items:
                break
        except Exception:
            continue

    WALLPAPER_CACHE[slug] = (now, items)
    return items


def fetch_radio_stations(tag: str = "vn", query: str = "", limit: int = 30) -> list:
    cache_key = (tag.lower(), query.strip().lower())
    now = time.time()
    cached = RADIO_CACHE.get(cache_key)
    if cached and (now - cached[0]) < CACHE_TTL_SECONDS:
        return cached[1]

    hosts = [
        "https://de1.api.radio-browser.info",
        "https://nl1.api.radio-browser.info",
        "https://at1.api.radio-browser.info",
    ]

    if query.strip():
        path = f"/json/stations/byname/{urllib.parse.quote(query.strip())}?hidebroken=true&order=clickcount&reverse=true&limit=50"
    elif tag == "vn":
        path = "/json/stations/bycountrycodeexact/VN?hidebroken=true&order=clickcount&reverse=true&limit=50"
    else:
        tag_map = {
            "lofi": "lofi",
            "chill": "chillout",
            "anime": "anime",
            "kpop": "kpop",
            "jazz": "jazz",
            "pop": "pop",
        }
        t_val = tag_map.get(tag, tag)
        path = f"/json/stations/bytag/{urllib.parse.quote(t_val)}?hidebroken=true&order=clickcount&reverse=true&limit=50"

    raw_list = []
    for host in hosts:
        try:
            req = urllib.request.Request(
                f"{host}{path}",
                headers={"User-Agent": "haeFM/1.0 (https://haefm.onrender.com)"},
            )
            with urllib.request.urlopen(req, timeout=8) as resp:
                raw_list = json.loads(resp.read().decode("utf-8", errors="replace"))
            if raw_list:
                break
        except Exception:
            continue

    stations = []
    seen_urls = set()
    for s in raw_list:
        stream_url = (s.get("url_resolved") or s.get("url") or "").strip()
        if not stream_url.startswith("https://") or stream_url in seen_urls:
            continue
        name = (s.get("name") or "").strip()
        if not name:
            continue
        seen_urls.add(stream_url)
        favicon = (s.get("favicon") or "").strip()
        if favicon and not favicon.startswith("https://"):
            favicon = ""
        bitrate = int(s.get("bitrate") or 0)
        country = (s.get("country") or "").strip()
        meta_parts = [p for p in [country, f"{bitrate}kbps" if bitrate else ""] if p]
        stations.append({
            "id": f"radio_{s.get('stationuuid') or len(stations)}",
            "source": "radio",
            "isLive": True,
            "title": name,
            "artist": " • ".join(meta_parts) or "Live FM 24/7",
            "duration": 0,
            "durationText": "LIVE",
            "cover": favicon,
            "streamUrl": stream_url,
        })
        if len(stations) >= limit:
            break

    RADIO_CACHE[cache_key] = (now, stations)
    return stations


def import_spotify_playlist(url: str) -> dict:
    m = re.search(r"spotify\.com/(?:intl-[a-z]{2}/)?(?:embed/)?(playlist|album|track)/([a-zA-Z0-9]+)", url or "")
    if not m:
        return {"found": False, "error": "Invalid Spotify playlist, album, or track URL"}
    kind, pid = m.group(1), m.group(2)
    embed_url = f"https://open.spotify.com/embed/{kind}/{pid}"
    html = http_get_text(embed_url, timeout=12)

    next_match = re.search(r'<script id="__NEXT_DATA__" type="application/json">(.*?)</script>', html, re.DOTALL)
    if not next_match:
        return {"found": False, "error": "Could not read public Spotify data"}

    payload = json.loads(next_match.group(1))
    entity = (
        payload.get("props", {})
        .get("pageProps", {})
        .get("state", {})
        .get("data", {})
        .get("entity", {})
    )
    pl_name = entity.get("name") or entity.get("title") or "Spotify Import"
    cover_sources = (
        (entity.get("coverArt") or {}).get("sources")
        or (entity.get("visualIdentity") or {}).get("image")
        or []
    )
    pl_cover = cover_sources[0].get("url", "") if cover_sources else ""

    if kind == "track":
        artists = ", ".join(a.get("name", "") for a in (entity.get("artists") or []) if isinstance(a, dict)).strip()
        dur = int(entity.get("duration") or 0) // 1000
        mins, secs = divmod(dur, 60)
        track = {
            "id": f"sp_tr_{pid}",
            "source": "itunes_pending",
            "title": pl_name,
            "artist": artists or (entity.get("subtitle") or "Spotify Track"),
            "duration": dur,
            "durationText": f"{mins}:{secs:02d}" if dur > 0 else "",
            "cover": pl_cover,
        }
        return {"found": True, "title": pl_name, "cover": pl_cover, "tracks": [track], "platform": "Spotify"}

    track_list = entity.get("trackList") or []
    tracks = []
    for idx, item in enumerate(track_list[:100]):
        title = (item.get("title") or "").strip()
        artist = (item.get("subtitle") or "").strip()
        if not title:
            continue
        dur_ms = int(item.get("duration") or 0)
        dur = dur_ms // 1000
        mins, secs = divmod(dur, 60)
        tracks.append({
            "id": f"sp_{pid}_{idx}",
            "source": "itunes_pending",
            "title": title,
            "artist": artist or "Spotify Track",
            "duration": dur,
            "durationText": f"{mins}:{secs:02d}" if dur > 0 else "",
            "cover": pl_cover,
        })

    return {"found": bool(tracks), "title": pl_name, "cover": pl_cover, "tracks": tracks, "platform": "Spotify"}


def import_youtube_single(url: str) -> dict:
    m = re.search(r"(?:[?&]v=|youtu\.be/|youtube\.com/shorts/)([a-zA-Z0-9_-]{11})", url or "")
    if not m:
        return {"found": False, "error": "Invalid YouTube video URL"}
    vid = m.group(1)
    title, artist = "YouTube Track", "YouTube"
    try:
        oembed_url = f"https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v={vid}&format=json"
        data = json.loads(http_get_text(oembed_url, timeout=8))
        title = (data.get("title") or title).strip()
        artist = (data.get("author_name") or artist).strip()
    except Exception:
        pass
    cover = f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg"
    return {
        "found": True,
        "title": title,
        "cover": cover,
        "tracks": [{
            "id": f"yt_{vid}",
            "videoId": vid,
            "source": "youtube",
            "title": title,
            "artist": artist,
            "duration": 0,
            "durationText": "",
            "cover": cover,
        }],
        "platform": "YouTube",
    }


_SC_CLIENT_ID_CACHE = {"id": "", "ts": 0.0}


def _get_soundcloud_client_id(html: str) -> str:
    now = time.time()
    if _SC_CLIENT_ID_CACHE["id"] and now - _SC_CLIENT_ID_CACHE["ts"] < 3600:
        return _SC_CLIENT_ID_CACHE["id"]
    js_urls = re.findall(r'https://a-v2\.sndcdn\.com/assets/[^"\']+\.js', html or "")
    for js_url in reversed(js_urls[-6:]):
        try:
            js = http_get_text(js_url, timeout=8)
            m = re.search(r'client_id["\']?\s*[:=]\s*["\']([a-zA-Z0-9]{20,40})["\']', js)
            if m:
                _SC_CLIENT_ID_CACHE["id"] = m.group(1)
                _SC_CLIENT_ID_CACHE["ts"] = now
                return m.group(1)
        except Exception:
            continue
    return ""


def import_soundcloud_url(url: str) -> dict:
    html = http_get_text(url, timeout=12)
    pl_name = "SoundCloud Import"
    pl_cover = ""
    tracks = []

    sc_match = re.search(r"window\.__sc_hydration\s*=\s*(\[.*?\]);", html, re.DOTALL)
    if sc_match:
        try:
            hyd = json.loads(sc_match.group(1))
            for entry in hyd:
                if not isinstance(entry, dict):
                    continue
                kind = entry.get("hydratable")
                d = entry.get("data") or {}
                if kind == "sound" and d.get("title"):
                    t = (d.get("title") or "").strip()
                    a = ((d.get("user") or {}).get("username") or "SoundCloud").strip()
                    dur = int(d.get("duration") or 0) // 1000
                    mins, secs = divmod(dur, 60)
                    cov = (d.get("artwork_url") or (d.get("user") or {}).get("avatar_url") or "").replace("-large.", "-t500x500.")
                    return {
                        "found": True,
                        "title": t,
                        "cover": cov,
                        "tracks": [{
                            "id": f"sc_{d.get('id') or abs(hash(t)) % 1000000}",
                            "source": "itunes_pending",
                            "title": t,
                            "artist": a,
                            "duration": dur,
                            "durationText": f"{mins}:{secs:02d}" if dur > 0 else "",
                            "cover": cov,
                        }],
                        "platform": "SoundCloud",
                    }
                if kind == "playlist":
                    pl_name = d.get("title") or pl_name
                    pl_cover = (d.get("artwork_url") or pl_cover or "").replace("-large.", "-t500x500.")
                    raw_tracks = (d.get("tracks") or [])[:100]
                    by_id = {}
                    missing_ids = []
                    for tr in raw_tracks:
                        if not isinstance(tr, dict):
                            continue
                        tid = tr.get("id")
                        if tr.get("title"):
                            by_id[tid] = tr
                        elif tid:
                            missing_ids.append(str(tid))

                    # SoundCloud hydration only populates first ~5 tracks; fetch remaining stub IDs via api-v2
                    if missing_ids:
                        cid = _get_soundcloud_client_id(html)
                        if cid:
                            for i in range(0, len(missing_ids), 50):
                                batch = ",".join(missing_ids[i:i + 50])
                                try:
                                    api_url = f"https://api-v2.soundcloud.com/tracks?ids={batch}&client_id={cid}"
                                    resolved = json.loads(http_get_text(api_url, timeout=10))
                                    if isinstance(resolved, list):
                                        for rtr in resolved:
                                            if isinstance(rtr, dict) and rtr.get("id") and rtr.get("title"):
                                                by_id[rtr["id"]] = rtr
                                except Exception:
                                    continue

                    for idx, tr in enumerate(raw_tracks):
                        if not isinstance(tr, dict):
                            continue
                        full = by_id.get(tr.get("id")) or tr
                        t = (full.get("title") or "").strip()
                        if not t:
                            continue
                        a = ((full.get("user") or {}).get("username") or "SoundCloud").strip()
                        dur = int(full.get("duration") or 0) // 1000
                        mins, secs = divmod(dur, 60)
                        cov = (full.get("artwork_url") or pl_cover or "").replace("-large.", "-t500x500.")
                        tracks.append({
                            "id": f"sc_{full.get('id') or idx}",
                            "source": "itunes_pending",
                            "title": t,
                            "artist": a,
                            "duration": dur,
                            "durationText": f"{mins}:{secs:02d}" if dur > 0 else "",
                            "cover": cov,
                        })
                    break
        except Exception:
            pass

    # Fallback: parse SoundCloud <noscript> <article itemprop="track"> list if some tracks were still missing
    if len(tracks) < 6:
        noscript_tracks = []
        for idx, art in enumerate(re.finditer(r'<article[^>]+itemprop=["\']track["\'][^>]*>(.*?)</article>', html, re.DOTALL | re.IGNORECASE)):
            block = art.group(1)
            tm = re.search(r'<a[^>]+itemprop=["\']url["\'][^>]*>(.*?)</a>', block, re.DOTALL | re.IGNORECASE)
            am = re.search(r'by\s*<a[^>]*>(.*?)</a>', block, re.DOTALL | re.IGNORECASE)
            if tm:
                t = html_unescape(re.sub(r"<[^>]+>", "", tm.group(1))).strip()
                a = html_unescape(re.sub(r"<[^>]+>", "", am.group(1))).strip() if am else "SoundCloud"
                if t:
                    noscript_tracks.append({
                        "id": f"sc_ns_{idx}_{abs(hash((t, a))) % 1000000}",
                        "source": "itunes_pending",
                        "title": t,
                        "artist": a or "SoundCloud",
                        "duration": 0,
                        "durationText": "",
                        "cover": pl_cover,
                    })
        if len(noscript_tracks) > len(tracks):
            tracks = noscript_tracks[:100]

    # Final fallback: SoundCloud oEmbed for single tracks
    if not tracks:
        try:
            oe = json.loads(http_get_text(f"https://soundcloud.com/oembed?format=json&url={urllib.parse.quote_plus(url)}", timeout=8))
            t = (oe.get("title") or "").strip()
            a = (oe.get("author_name") or "SoundCloud").strip()
            cov = oe.get("thumbnail_url") or pl_cover
            if t:
                tracks = [{
                    "id": f"sc_oe_{abs(hash(t)) % 1000000}",
                    "source": "itunes_pending",
                    "title": t,
                    "artist": a,
                    "duration": 0,
                    "durationText": "",
                    "cover": cov,
                }]
                pl_name = t
                pl_cover = cov
        except Exception:
            pass

    return {"found": bool(tracks), "title": pl_name, "cover": pl_cover, "tracks": tracks, "platform": "SoundCloud"}


def import_youtube_playlist(url: str) -> dict:
    m = re.search(r"[?&]list=([a-zA-Z0-9_-]+)", url or "")
    if not m:
        return {"found": False, "error": "Invalid YouTube playlist URL (missing list= ID)"}
    list_id = m.group(1)
    yt_url = f"https://www.youtube.com/playlist?list={urllib.parse.quote(list_id)}&hl=en"
    html = http_get_text(yt_url, timeout=12)

    data = None
    for pat in (
        r"var\s+ytInitialData\s*=\s*(\{.*?\});\s*</script>",
        r"window\[\"ytInitialData\"\]\s*=\s*(\{.*?\});\s*",
    ):
        mm = re.search(pat, html, re.DOTALL)
        if mm:
            try:
                data = json.loads(mm.group(1))
                break
            except Exception:
                continue
    if not data:
        return {"found": False, "error": "Could not read YouTube playlist (make sure it is Public or Unlisted)"}

    pl_name = (
        data.get("metadata", {})
        .get("playlistMetadataRenderer", {})
        .get("title")
        or "YouTube Playlist"
    )
    tracks = []
    seen = set()

    def walk(node):
        if len(tracks) >= 100:
            return
        if isinstance(node, dict):
            pvr = (
                node.get("playlistVideoRenderer")
                or node.get("playlistPanelVideoRenderer")
                or node.get("videoRenderer")
            )
            if not isinstance(pvr, dict) and isinstance(node.get("videoId"), str) and isinstance(node.get("title"), dict):
                pvr = node
            if isinstance(pvr, dict):
                vid = pvr.get("videoId")
                if vid and vid not in seen:
                    seen.add(vid)
                    title_obj = pvr.get("title") or {}
                    title_runs = title_obj.get("runs") or []
                    title = "".join(r.get("text", "") for r in title_runs).strip() or (title_obj.get("simpleText") or "").strip()
                    byline_obj = pvr.get("shortBylineText") or pvr.get("longBylineText") or pvr.get("ownerText") or {}
                    byline_runs = byline_obj.get("runs") or []
                    artist = "".join(r.get("text", "") for r in byline_runs).strip() or (byline_obj.get("simpleText") or "").strip() or "YouTube"
                    dur = int(pvr.get("lengthSeconds") or 0)
                    dur_text = (pvr.get("lengthText") or {}).get("simpleText", "")
                    if not dur_text and dur > 0:
                        mins, secs = divmod(dur, 60)
                        dur_text = f"{mins}:{secs:02d}"
                    if title and title.lower() not in ("[deleted video]", "[private video]"):
                        tracks.append({
                            "id": f"yt_{vid}",
                            "videoId": vid,
                            "source": "youtube",
                            "title": title,
                            "artist": artist,
                            "duration": dur,
                            "durationText": dur_text,
                            "cover": f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg",
                        })
            lvm = node.get("lockupViewModel")
            if isinstance(lvm, dict):
                vid = lvm.get("contentId")
                if isinstance(vid, str) and len(vid) == 11 and vid not in seen:
                    seen.add(vid)
                    meta = (lvm.get("metadata") or {}).get("lockupMetadataViewModel") or {}
                    title = ((meta.get("title") or {}).get("content") or "").strip()
                    artist = "YouTube"
                    rows = (((meta.get("metadata") or {}).get("contentMetadataViewModel") or {}).get("metadataRows") or [])
                    if rows and isinstance(rows[0], dict):
                        parts = rows[0].get("metadataParts") or []
                        if parts and isinstance(parts[0], dict):
                            artist = ((parts[0].get("text") or {}).get("content") or "YouTube").strip()
                    if title:
                        tracks.append({
                            "id": f"yt_{vid}",
                            "videoId": vid,
                            "source": "youtube",
                            "title": title,
                            "artist": artist,
                            "duration": 0,
                            "durationText": "",
                            "cover": f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg",
                        })
            for v in node.values():
                walk(v)
        elif isinstance(node, list):
            for item in node:
                walk(item)

    walk(data)
    pl_cover = tracks[0]["cover"] if tracks else ""
    return {"found": bool(tracks), "title": pl_name, "cover": pl_cover, "tracks": tracks, "platform": "YouTube"}


def import_generic_url_playlist(url: str) -> dict:
    html = http_get_text(url, timeout=12)
    tracks = []
    pl_name = "Imported Playlist"
    pl_cover = ""

    og_title = re.search(r'<meta[^>]+property=["\']og:title["\'][^>]+content=["\']([^"\']+)["\']', html, re.IGNORECASE)
    if og_title:
        pl_name = html_unescape(og_title.group(1)).strip()
    og_img = re.search(r'<meta[^>]+property=["\']og:image["\'][^>]+content=["\']([^"\']+)["\']', html, re.IGNORECASE)
    if og_img:
        pl_cover = html_unescape(og_img.group(1)).strip()

    # 1. Try JSON-LD (Apple Music, SoundCloud, Deezer, Bandcamp, etc.)
    for ld_match in re.finditer(r'<script[^>]+type=["\']application/ld\+json["\'][^>]*>(.*?)</script>', html, re.DOTALL | re.IGNORECASE):
        try:
            obj = json.loads(ld_match.group(1).strip())
            nodes = obj if isinstance(obj, list) else [obj]
            for node in nodes:
                if not isinstance(node, dict):
                    continue
                if node.get("name") and pl_name == "Imported Playlist":
                    pl_name = str(node.get("name")).strip()
                tlist = node.get("track") or (node.get("tracks") or {}).get("items") or []
                if isinstance(tlist, dict):
                    tlist = tlist.get("itemListElement") or []
                if isinstance(tlist, list):
                    for idx, item in enumerate(tlist[:100]):
                        rec = item.get("item") if isinstance(item, dict) and isinstance(item.get("item"), dict) else item
                        if not isinstance(rec, dict):
                            continue
                        t = (rec.get("name") or rec.get("title") or "").strip()
                        by = rec.get("byArtist") or rec.get("author") or {}
                        if isinstance(by, list):
                            a = ", ".join(x.get("name", "") for x in by if isinstance(x, dict)).strip()
                        elif isinstance(by, dict):
                            a = (by.get("name") or "").strip()
                        else:
                            a = str(by or "").strip()
                        if t:
                            tracks.append({
                                "id": f"imp_{abs(hash((t, a, idx))) % 10000000}",
                                "source": "itunes_pending",
                                "title": t,
                                "artist": a or pl_name,
                                "duration": 0,
                                "durationText": "",
                                "cover": pl_cover,
                            })
        except Exception:
            continue
        if tracks:
            break

    # 2. Try SoundCloud hydration JSON
    if not tracks and "soundcloud.com" in url.lower():
        sc_match = re.search(r"window\.__sc_hydration\s*=\s*(\[.*?\]);", html, re.DOTALL)
        if sc_match:
            try:
                hyd = json.loads(sc_match.group(1))
                for entry in hyd:
                    if isinstance(entry, dict) and entry.get("hydratable") in ("playlist", "sound"):
                        d = entry.get("data") or {}
                        pl_name = d.get("title") or pl_name
                        pl_cover = (d.get("artwork_url") or pl_cover or "").replace("-large.", "-t500x500.")
                        for idx, tr in enumerate((d.get("tracks") or [])[:100]):
                            if not isinstance(tr, dict):
                                continue
                            t = (tr.get("title") or "").strip()
                            a = ((tr.get("user") or {}).get("username") or "").strip()
                            if t:
                                dur = int(tr.get("duration") or 0) // 1000
                                mins, secs = divmod(dur, 60)
                                tracks.append({
                                    "id": f"sc_{tr.get('id') or idx}",
                                    "source": "itunes_pending",
                                    "title": t,
                                    "artist": a or "SoundCloud",
                                    "duration": dur,
                                    "durationText": f"{mins}:{secs:02d}" if dur > 0 else "",
                                    "cover": (tr.get("artwork_url") or pl_cover or "").replace("-large.", "-t500x500."),
                                })
            except Exception:
                pass

    return {"found": bool(tracks), "title": pl_name, "cover": pl_cover, "tracks": tracks, "platform": "Web"}


def html_unescape(s: str) -> str:
    import html as _html
    return _html.unescape(s or "")


def import_text_playlist(text: str, name: str = "") -> dict:
    tracks = []
    lines = (text or "").splitlines()
    for idx, raw in enumerate(lines):
        line = raw.strip()
        if not line:
            continue
        if line.startswith("#EXTM3U") or line.startswith("#EXT-X-"):
            continue
        if line.startswith("#EXTINF:"):
            parts = line.split(",", 1)
            line = parts[1].strip() if len(parts) > 1 else ""
            if not line:
                continue
        elif line.startswith("#") or re.match(r"^(https?://|[a-zA-Z]:\\|/)", line):
            continue

        # Strip leading numbering like "1. ", "01) ", "- "
        line = re.sub(r"^\s*(?:\d+[\.\)\-:]\s*|[-•*]\s+)", "", line).strip()
        if not line:
            continue

        title, artist = line, ""
        # CSV format: "Title","Artist" or Title,Artist
        if "," in line and " - " not in line and " – " not in line:
            cols = [c.strip().strip('"').strip("'") for c in line.split(",")]
            if len(cols) >= 2 and cols[0].lower() not in ("title", "track", "song", "name"):
                title, artist = cols[0], cols[1]
            elif cols[0].lower() in ("title", "track", "song", "name"):
                continue
        else:
            for sep in (" - ", " – ", " — ", " | "):
                if sep in line:
                    p1, p2 = line.split(sep, 1)
                    artist, title = p1.strip(), p2.strip()
                    break

        if title:
            tracks.append({
                "id": f"txt_{idx}_{abs(hash((title, artist))) % 1000000}",
                "source": "itunes_pending",
                "title": title[:160],
                "artist": (artist or "Imported")[:120],
                "duration": 0,
                "durationText": "",
                "cover": "",
            })
        if len(tracks) >= 100:
            break

    return {
        "found": bool(tracks),
        "title": (name or "").strip() or "Imported Playlist",
        "cover": "",
        "tracks": tracks,
        "platform": "Text",
    }


def import_any_playlist(url: str = "", text: str = "", name: str = "") -> dict:
    url = (url or "").strip()
    text = (text or "").strip()
    custom_name = (name or "").strip()

    if text:
        return import_text_playlist(text, custom_name)
    if not url:
        return {"found": False, "error": "Please provide a playlist URL or paste a tracklist"}

    low = url.lower()
    if "spotify.com" in low:
        res = import_spotify_playlist(url)
    elif "soundcloud.com" in low or "on.soundcloud.com" in low:
        res = import_soundcloud_url(url)
    elif "youtube.com" in low or "youtu.be" in low:
        if "list=" in low:
            res = import_youtube_playlist(url)
            if not res.get("found") and ("v=" in low or "youtu.be/" in low):
                res = import_youtube_single(url)
        else:
            res = import_youtube_single(url)
    else:
        res = import_generic_url_playlist(url)

    if res.get("found") and custom_name:
        res["title"] = custom_name
    return res


def search_lyrics(track: str, artist: str = "") -> dict:
    # Clean common YouTube suffixes like (Official MV), [Lyrics], | ...
    clean_track = re.sub(
        r"(\[.*?\]|\(.*?(official|mv|video|lyric|audio|remaster|hd|4k|live).*?\)|\|.*$)",
        "",
        track,
        flags=re.IGNORECASE,
    ).strip()
    q = f"{clean_track} {artist}".strip() if artist and artist.lower() != "youtube" else clean_track
    encoded = urllib.parse.quote_plus(q)
    url = f"https://lrclib.net/api/search?q={encoded}"
    raw = http_get_text(url, timeout=8)
    items = json.loads(raw)
    if not items and clean_track != q:
        url2 = f"https://lrclib.net/api/search?q={urllib.parse.quote_plus(clean_track)}"
        items = json.loads(http_get_text(url2, timeout=8))

    if not items:
        return {"found": False, "syncedLyrics": "", "plainLyrics": ""}

    # Prefer item with syncedLyrics
    best = next((i for i in items if i.get("syncedLyrics")), items[0])
    return {
        "found": True,
        "trackName": best.get("trackName", ""),
        "artistName": best.get("artistName", ""),
        "syncedLyrics": best.get("syncedLyrics") or "",
        "plainLyrics": best.get("plainLyrics") or "",
    }


APP_VERSION = "1.0.5"
UPDATE_CACHE = {"ts": 0.0, "data": None}
DISCORD_CLIENT_ID = os.environ.get("DISCORD_CLIENT_ID", "1583029685930037260").strip()
REMOTE_CONFIG_CACHE = None


def _parse_ver(v: str) -> tuple:
    nums = re.findall(r"\d+", str(v or "0"))
    return tuple(int(n) for n in nums[:4]) if nums else (0,)


def check_app_update(force: bool = False) -> dict:
    now = time.time()
    is_desktop = os.name == "nt" and not os.environ.get("PORT")
    default_dl = "https://github.com/unknownhana/haefm/releases/latest/download/haeFM-Windows.exe"
    default_rel = "https://github.com/unknownhana/haefm/releases/latest"

    if not force and UPDATE_CACHE["data"] and (now - UPDATE_CACHE["ts"]) < 900:
        return UPDATE_CACHE["data"]

    result = {
        "current": APP_VERSION,
        "latest": APP_VERSION,
        "hasUpdate": False,
        "isDesktop": is_desktop,
        "downloadUrl": default_dl,
        "releaseUrl": default_rel,
        "notes": "",
    }
    try:
        req = urllib.request.Request(
            "https://api.github.com/repos/unknownhana/haefm/releases/latest",
            headers={**HEADERS, "Accept": "application/vnd.github+json"},
        )
        with urllib.request.urlopen(req, timeout=5) as resp:
            rel = json.loads(resp.read().decode("utf-8", errors="replace"))
        tag = str(rel.get("tag_name") or "").lstrip("vV").strip()
        if tag:
            result["latest"] = tag
            result["hasUpdate"] = _parse_ver(tag) > _parse_ver(APP_VERSION)
            result["releaseUrl"] = rel.get("html_url") or default_rel
            result["notes"] = (rel.get("name") or "").strip()
            for asset in rel.get("assets") or []:
                if str(asset.get("name") or "").lower().endswith(".exe"):
                    result["downloadUrl"] = asset.get("browser_download_url") or default_dl
                    break
        UPDATE_CACHE["ts"] = now
        UPDATE_CACHE["data"] = result
    except Exception:
        pass
    return result


def get_supabase_public_config() -> dict:
    global REMOTE_CONFIG_CACHE
    url = os.environ.get("SUPABASE_URL", "").strip()
    key = os.environ.get("SUPABASE_ANON_KEY", "").strip()
    if url and key:
        return {"supabaseUrl": url, "supabaseAnonKey": key}
    # When running as standalone Windows .exe, auto-fetch public Supabase config from live web server
    if REMOTE_CONFIG_CACHE:
        return REMOTE_CONFIG_CACHE
    try:
        raw = http_get_text("https://haefm.onrender.com/api/config", timeout=6)
        cfg = json.loads(raw)
        if cfg.get("supabaseUrl") and cfg.get("supabaseAnonKey"):
            REMOTE_CONFIG_CACHE = cfg
            return cfg
    except Exception:
        pass
    return {"supabaseUrl": url, "supabaseAnonKey": key}


class PersistentDiscordRPC:
    def __init__(self):
        self.pipe = None
        self.client_id = ""
        self.lock = threading.Lock()

    def close(self):
        if self.pipe:
            try:
                self.pipe.close()
            except Exception:
                pass
            self.pipe = None

    def _send(self, op: int, obj: dict):
        raw = json.dumps(obj).encode("utf-8")
        self.pipe.write(struct.pack("<II", op, len(raw)) + raw)

    def _recv(self) -> dict:
        hdr = self.pipe.read(8)
        if len(hdr) < 8:
            return {}
        _, resp_len = struct.unpack("<II", hdr)
        if resp_len <= 0:
            return {}
        data = self.pipe.read(resp_len)
        try:
            return json.loads(data.decode("utf-8", errors="replace"))
        except Exception:
            return {}

    def _connect(self, client_id: str) -> tuple:
        if self.pipe and self.client_id == client_id:
            return True, "already connected"
        self.close()
        for idx in range(4):
            pipe_path = rf"\\.\pipe\discord-ipc-{idx}"
            try:
                self.pipe = open(pipe_path, "r+b", buffering=0)
                self.client_id = client_id
                self._send(0, {"v": 1, "client_id": client_id})
                resp = self._recv()
                if resp.get("evt") == "ERROR":
                    msg = (resp.get("data") or {}).get("message") or "Invalid Discord Application ID"
                    self.close()
                    return False, msg
                return True, "connected"
            except Exception:
                self.close()
        return False, "Discord desktop app not detected"

    def update(self, title: str, artist: str, playing: bool, client_id: str = "", cover: str = "", elapsed: float = 0.0, duration: float = 0.0) -> tuple:
        if os.name != "nt" or os.environ.get("PORT"):
            return False, "Windows desktop app only"
        cid = (client_id or DISCORD_CLIENT_ID).strip()
        if not cid:
            return False, "Missing Discord Application ID"
        with self.lock:
            try:
                ok, reason = self._connect(cid)
                if not ok:
                    return False, reason
                activity = None
                if playing and title:
                    now = int(time.time())
                    el = max(0, int(elapsed or 0))
                    dur = max(0, int(duration or 0))
                    timestamps = {"start": now - el}
                    if dur > 1 and dur > el:
                        timestamps["end"] = now + (dur - el)
                    activity = {
                        "type": 2,  # Listening to
                        "details": title[:120],
                        "state": (artist or "haeFM")[:120],
                        "timestamps": timestamps,
                    }
                    if cover and cover.startswith("https://"):
                        activity["assets"] = {
                            "large_image": cover,
                            "large_text": "haeFM — Personal Music Space",
                        }
                self._send(1, {
                    "cmd": "SET_ACTIVITY",
                    "args": {"pid": os.getpid(), "activity": activity},
                    "nonce": str(time.time()),
                })
                resp = self._recv()
                if resp.get("evt") == "ERROR":
                    msg = (resp.get("data") or {}).get("message") or "Discord rejected activity"
                    return False, msg
                return True, "Active on Discord ✓"
            except Exception as e:
                self.close()
                return False, str(e)


DISCORD_RPC = PersistentDiscordRPC()


class AuraHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(PUBLIC_DIR), **kwargs)

    def log_message(self, format, *args):
        pass  # Keep console clean

    def end_headers(self):
        if self.path == "/" or self.path.endswith(".html"):
            self.send_header("Cache-Control", "no-cache, no-store, must-revalidate")
        super().end_headers()

    def send_json(self, data, status: int = 200):
        body = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == "/api/open-update":
            if os.name == "nt" and not os.environ.get("PORT"):
                import webbrowser
                info = check_app_update(force=False)
                webbrowser.open(info.get("downloadUrl") or "https://github.com/unknownhana/haefm/releases/latest/download/haeFM-Windows.exe")
                return self.send_json({"ok": True})
            return self.send_json({"ok": False})
        if parsed.path == "/api/import-playlist":
            try:
                length = int(self.headers.get("Content-Length") or 0)
                body = json.loads(self.rfile.read(length).decode("utf-8", errors="replace")) if length else {}
                res = import_any_playlist(
                    url=str(body.get("url") or ""),
                    text=str(body.get("text") or ""),
                    name=str(body.get("name") or ""),
                )
                return self.send_json(res)
            except Exception as e:
                return self.send_json({"found": False, "error": str(e)})
        if parsed.path == "/api/discord":
            try:
                length = int(self.headers.get("Content-Length") or 0)
                body = json.loads(self.rfile.read(length).decode("utf-8", errors="replace")) if length else {}
                ok, detail = DISCORD_RPC.update(
                    str(body.get("title") or ""),
                    str(body.get("artist") or ""),
                    bool(body.get("playing")),
                    str(body.get("clientId") or ""),
                    str(body.get("cover") or ""),
                    float(body.get("elapsed") or 0),
                    float(body.get("duration") or 0),
                )
                return self.send_json({"ok": ok, "detail": detail})
            except Exception as e:
                return self.send_json({"ok": False, "detail": str(e)})
        self.send_error(404)

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        qs = urllib.parse.parse_qs(parsed.query)

        if parsed.path == "/api/search":
            q = (qs.get("q") or [""])[0].strip()
            source = (qs.get("source") or ["all"])[0].lower()
            if not q:
                return self.send_json({"tracks": []})

            tracks = []
            errors = []
            if source in ("all", "youtube"):
                try:
                    tracks.extend(search_youtube(q, limit=24 if source == "youtube" else 20))
                except Exception as e:
                    errors.append(f"youtube: {e}")
            if source in ("all", "audius"):
                try:
                    tracks.extend(search_audius(q, limit=14 if source == "audius" else 8))
                except Exception as e:
                    errors.append(f"audius: {e}")
            return self.send_json({"tracks": tracks, "errors": errors})

        if parsed.path == "/api/trending":
            region = (qs.get("region") or ["vn"])[0].lower()
            category = (qs.get("category") or ["trending"])[0].lower()
            tracks = fetch_trending_50(region, category)
            return self.send_json({"tracks": tracks})

        if parsed.path == "/api/albums":
            q = (qs.get("q") or [""])[0].strip()
            if not q:
                return self.send_json({"albums": []})
            return self.send_json({"albums": search_albums_itunes(q, limit=8)})

        if parsed.path == "/api/album":
            cid = (qs.get("id") or [""])[0].strip()
            if not cid:
                return self.send_json({"tracks": []})
            return self.send_json(get_album_tracks_itunes(cid))

        if parsed.path == "/api/resolve":
            q = (qs.get("q") or [""])[0].strip()
            exclude_raw = (qs.get("exclude") or [""])[0].strip()
            exclude_ids = {x.strip() for x in exclude_raw.split(",") if x.strip()}
            if not q:
                return self.send_json({"found": False})
            try:
                hits = search_youtube(f"{q} official audio", limit=6, filter_compilations=True)
                best = pick_embeddable_youtube(hits, exclude_ids)
                if not best:
                    hits_lyrics = search_youtube(f"{q} lyrics", limit=6, filter_compilations=True)
                    best = pick_embeddable_youtube(hits_lyrics, exclude_ids)
                if not best:
                    hits_any = search_youtube(q, limit=6, filter_compilations=False)
                    best = pick_embeddable_youtube(hits_any, exclude_ids) or (hits_any[0] if hits_any else None)
                if best:
                    return self.send_json({"found": True, "track": best})
            except Exception:
                pass
            return self.send_json({"found": False})

        if parsed.path == "/api/yt-fallback":
            title = (qs.get("title") or [""])[0].strip()
            artist = (qs.get("artist") or [""])[0].strip()
            exclude_raw = (qs.get("exclude") or [""])[0].strip()
            exclude_ids = {x.strip() for x in exclude_raw.split(",") if x.strip()}
            if not title:
                return self.send_json({"found": False})
            try:
                best = find_embeddable_youtube_fallback(title, artist, exclude_ids)
                if best:
                    return self.send_json({"found": True, "track": best})
            except Exception:
                pass
            return self.send_json({"found": False})

        if parsed.path == "/download/windows":
            release_url = "https://github.com/unknownhana/haefm/releases/latest/download/haeFM-Windows.exe"
            self.send_response(302)
            self.send_header("Location", release_url)
            self.end_headers()
            return

        if parsed.path == "/api/config":
            return self.send_json(get_supabase_public_config())

        if parsed.path == "/api/version":
            force = (qs.get("force") or ["0"])[0] == "1"
            return self.send_json(check_app_update(force=force))

        if parsed.path == "/api/import-spotify":
            url = (qs.get("url") or [""])[0].strip()
            if not url:
                return self.send_json({"found": False, "error": "Missing URL"})
            try:
                return self.send_json(import_spotify_playlist(url))
            except Exception as e:
                return self.send_json({"found": False, "error": str(e)})

        if parsed.path == "/api/radio":
            tag = (qs.get("tag") or ["vn"])[0].strip().lower()
            q = (qs.get("q") or [""])[0].strip()
            return self.send_json({"stations": fetch_radio_stations(tag=tag, query=q, limit=30)})

        if parsed.path == "/api/wallpapers":
            q = (qs.get("q") or ["anime"])[0].strip()
            return self.send_json({"videos": search_live_wallpapers(q, limit=16)})

        if parsed.path == "/api/img":
            target = (qs.get("url") or [""])[0].strip()
            if not target.startswith(("http://", "https://")):
                self.send_error(400)
                return
            try:
                req = urllib.request.Request(target, headers=HEADERS)
                with urllib.request.urlopen(req, timeout=8) as resp:
                    raw = resp.read()
                    ctype = resp.headers.get("Content-Type", "image/jpeg")
                self.send_response(200)
                self.send_header("Content-Type", ctype)
                self.send_header("Content-Length", str(len(raw)))
                self.send_header("Access-Control-Allow-Origin", "*")
                self.send_header("Cache-Control", "public, max-age=86400")
                self.end_headers()
                self.wfile.write(raw)
            except Exception:
                self.send_error(502)
            return

        if parsed.path == "/api/lyrics":
            track = (qs.get("track") or [""])[0].strip()
            artist = (qs.get("artist") or [""])[0].strip()
            if not track:
                return self.send_json({"found": False, "syncedLyrics": "", "plainLyrics": ""})
            try:
                return self.send_json(search_lyrics(track, artist))
            except Exception as e:
                return self.send_json({"found": False, "error": str(e)})

        return super().do_GET()


class ThreadingHTTPServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = True


if __name__ == "__main__":
    PUBLIC_DIR.mkdir(parents=True, exist_ok=True)
    server = ThreadingHTTPServer((HOST, PORT), AuraHandler)
    print(f"haeFM server running at http://{HOST}:{PORT}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down AuraStream server.")
        server.server_close()
