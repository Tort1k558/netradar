import json
import re
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.request import Request, urlopen

API = "https://api.globalping.io/v1/measurements"
HISTORY = Path("site/history.json")
POINTS = json.loads(Path("site/points.json").read_text(encoding="utf-8-sig"))


def api(path="", body=None):
    request = Request(API + path, json.dumps(body).encode() if body else None,
                      {"Content-Type": "application/json", "User-Agent": "NetRadar/1.0"})
    with urlopen(request, timeout=15) as response:
        return json.load(response)


def summarize(item):
    p, r = item["probe"], item["result"]
    code = r.get("statusCode")
    if (r.get("tls") or {}).get("authorized") is False:
        status = "TLS"
    elif code:
        status = code
    else:
        message = str(r.get("rawOutput", "")).lower()
        status = next((name for pattern, name in [
            ("enotfound|eai_again|getaddrinfo|could not resolve", "DNS"),
            ("certificate|ssl|tls", "TLS"), ("timeout|timed out", "Timeout"),
            ("econnrefused|econnreset", "TCP"),
        ] if re.search(pattern, message)), "Unknown")
    return [p["city"], p["asn"], p["network"], status, (r.get("timings") or {}).get("total")]


def measure(domain, points=POINTS):
    try:
        job = api(body={
            "type": "http", "target": domain,
            "locations": [{"country": "RU", "city": city, "asn": asn, "limit": 1}
                          for city, asn in points],
            "measurementOptions": {"protocol": "HTTPS", "request": {"method": "HEAD"}},
        })
        for delay in (3, 4, 6, 8, 10):
            time.sleep(delay)
            data = api("/" + job["id"])
            if data["status"] == "finished":
                rows = [summarize(i) for i in data["results"] if i["probe"]["country"] == "RU"]
                print(domain, len(rows), "results")
                return {"id": job["id"], "rows": rows}
        raise TimeoutError("measurement pending")
    except (OSError, ValueError, KeyError) as error:
        print(domain, error)
        return {"rows": []}


if __name__ == "__main__":
    domains = json.loads(Path("targets.json").read_text(encoding="utf-8-sig"))
    domain_pattern = r"(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}"
    if not isinstance(domains, list) or not all(
        isinstance(d, str) and re.fullmatch(domain_pattern, d) for d in domains
    ):
        raise SystemExit("Use lowercase public hostnames only")
    if not 1 <= len(domains) <= 5 or len(set(domains)) != len(domains):
        raise SystemExit("Expected 1-5 distinct domains")
    history = json.loads(HISTORY.read_text(encoding="utf-8-sig")) if HISTORY.exists() else []
    now = int(time.time())
    with urlopen("https://api.globalping.io/v1/limits", timeout=12) as response:
        quota = json.load(response)["rateLimit"]["measurements"]["create"]
    if quota["remaining"] < len(POINTS) * len(domains):
        raise SystemExit(f"Insufficient quota; reset in {quota['reset']} s")
    with ThreadPoolExecutor(max_workers=3) as pool:
        results = dict(zip(domains, pool.map(measure, domains)))
    if not any(d["rows"] for d in results.values()):
        raise SystemExit("No measurements; preserving last published snapshot")
    history = [h for h in history if h["ts"] > now - 7 * 86400]
    history.append({"ts": now, "total": len(POINTS), "sites": results})
    HISTORY.parent.mkdir(exist_ok=True)
    HISTORY.write_text(json.dumps(history, separators=(",", ":")), encoding="utf-8")
