"""Independent, rate-limited public feeds for the static dashboard."""
import json
import re
import time
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

FILE = Path("site/sources.json")
HOST = "https://check-host.net"
AGENT = "NetRadar/1.0 (+https://github.com/Tort1k558/netradar)"


def get(url, **params):
    if params:
        url += "?" + urlencode(params, doseq=True)
    req = Request(url, headers={"Accept": "application/json", "User-Agent": AGENT})
    with urlopen(req, timeout=12) as response:
        return json.load(response)


def catalog():
    probes = get("https://api.globalping.io/v1/probes")
    unique = {}
    for probe in probes:
        loc = probe["location"]
        if loc["country"] == "RU" and loc["city"] and loc["asn"]:
            key = loc["city"], loc["asn"]
            unique[key] = unique.get(key, False) or "eyeball-network" in probe["tags"]
    if not unique:
        raise ValueError("empty catalog")
    points = []
    cities, networks = set(), set()
    while unique and len(points) < 50:
        city, asn = min(unique, key=lambda p: (
            p[0] in cities, not unique[p], p[1] in networks, p))
        points.append([city, asn])
        unique.pop((city, asn))
        cities.add(city)
        networks.add(asn)
    return {"points": points, "cities": len(cities)}


def atlas():
    info = get("https://atlas.ripe.net/api/v2/probes/", country_code="RU",
               status=1, is_public="true", page_size=1)
    return {"count": info["count"]}


def ooni():
    today = datetime.now(timezone.utc).date()
    day = today - timedelta(days=1)
    data = get("https://api.ooni.io/api/v1/aggregation", probe_cc="RU",
               test_name="web_connectivity", since=f"{day}T00:00:00Z",
               until=f"{today}T00:00:00Z", axis_x="measurement_start_day", time_grain="day")
    row = data["result"][0]
    return {"day": str(day), "total": row["measurement_count"], "anomalies": row["anomaly_count"]}


def ioda():
    now = int(time.time())
    info = get("https://api.ioda.inetintel.cc.gatech.edu/v2/outages/alerts",
               entityType="country", entityCode="RU", until=now, **{"from": now-86400})
    if info.get("error") or not isinstance(info["data"], list):
        raise ValueError("bad IODA response")
    return {"count": len(info["data"])}


def check_host(domains):
    nodes = get(HOST + "/nodes/hosts")["nodes"]
    selected = [k for k, v in nodes.items() if v["location"][0] == "ru"][:5]
    if not selected:
        raise ValueError("no Russian nodes")
    sites = {}
    for name in domains:
        job = get(HOST + "/check-http", host="https://" + name, node=selected)
        key = job["request_id"]
        if not re.fullmatch("[a-zA-Z0-9]+", key):
            raise ValueError("bad report ID")
        for delay in (4, 6, 8):
            time.sleep(delay)
            data = get(HOST + "/check-result/" + key)
            if all(data.get(k) is not None for k in job["nodes"]):
                break
        rows = []
        for node, loc in job["nodes"].items():
            if node not in selected or loc[0] != "ru":
                continue
            result = (data.get(node) or [None])[0]
            code, ms = "Unknown", None
            if result and len(result) >= 4:
                if str(result[3]).isdigit():
                    code = int(result[3])
                elif "timed out" in str(result[2]).lower():
                    code = "Timeout"
                if isinstance(result[1], (float, int)):
                    ms = round(1000 * result[1])
            rows.append([loc[2], 0, loc[4], code, ms])
        sites[name] = {"id": key, "rows": rows}
    return sites


def retry_at(error, now):
    value = error.headers.get("Retry-After", "")
    if value.isdigit():
        return now + max(60, int(value))
    try:
        return max(now + 60, int(parsedate_to_datetime(value).timestamp()))
    except (TypeError, ValueError, OverflowError):
        return now + 3600


def refresh(domains):
    feeds = json.loads(FILE.read_text(encoding="utf-8-sig")) if FILE.exists() else {}
    for name, fetch, interval in [
        ("catalog", catalog, 3000), ("atlas", atlas, 3000), ("ooni", ooni, 21600),
        ("ioda", ioda, 3000), ("checkHost", lambda: check_host(domains), 3000)
    ]:
        now = int(time.time())
        previous = feeds.get(name, {})
        if previous.get("next", 0) > now:
            continue
        try:
            feeds[name] = {"ts": now, "next": now + interval, "data": fetch()}
            print(name, "updated")
        except (OSError, ValueError, KeyError, TypeError, IndexError) as error:
            limited = isinstance(error, HTTPError) and error.code == 429
            wait = retry_at(error, now) if limited else now + 1200
            feeds[name] = {**previous, "next": wait, "error": "limit" if limited else "offline"}
            print(name, type(error).__name__, getattr(error, "code", ""))
    FILE.write_text(json.dumps(feeds, separators=(",", ":")), encoding="utf-8")


if __name__ == "__main__":
    refresh(json.loads(Path("targets.json").read_text(encoding="utf-8-sig")))
