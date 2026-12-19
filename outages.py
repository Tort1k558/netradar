"""Public incident reports and a separate three-network Russian sample."""
import json
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.error import HTTPError

from collect import measure
from sources import get, retry_at

FILE = Path("site/outages.json")
PAGES = {
    "ChatGPT / OpenAI": "status.openai.com", "Claude": "status.anthropic.com",
    "Discord": "discordstatus.com", "GitHub": "www.githubstatus.com",
    "Cloudflare": "www.cloudflarestatus.com", "Figma": "status.figma.com",
    "Zoom": "status.zoom.us", "Twitch": "status.twitch.tv",
    "Reddit": "www.redditstatus.com", "Epic Games": "status.epicgames.com",
    "Dropbox": "status.dropbox.com", "Canva": "status.canva.com",
    "Miro": "status.miro.com", "Proton": "status.proton.me",
    "Cursor": "status.cursor.com", "Patreon": "status.patreon.com",
    "DigitalOcean": "status.digitalocean.com", "Vercel": "status.vercel.com",
    "npm": "status.npmjs.org", "Atlassian": "status.atlassian.com",
    "Bitbucket": "status.bitbucket.org", "MongoDB": "status.mongodb.com",
    "Shopify": "status.shopify.com", "Render": "status.render.com",
    "Supabase": "status.supabase.com", "Postman": "status.postman.com",
    "Grammarly": "status.grammarly.com", "Webflow": "status.webflow.com",
    "Squarespace": "status.squarespace.com", "Twilio": "status.twilio.com",
    "Brevo": "status.brevo.com", "Coinbase": "status.coinbase.com",
    "Kraken": "status.kraken.com", "Google Cloud": "status.cloud.google.com",
    "Google Workspace": "www.google.com/appsstatus/dashboard", "Slack": "status.slack.com",
    "Airtable": "status.airtable.com", "Asana": "status.asana.com",
    "Trello": "status.trello.com", "HubSpot": "status.hubspot.com",
    "Typeform": "status.typeform.com", "Replit": "status.replit.com",
    "Wise": "status.wise.com", "Smartsheet": "status.smartsheet.com",
    "1Password": "status.1password.com", "LastPass": "status.lastpass.com",
    "Medium": "status.medium.com", "Pinterest": "status.pinterest.com",
    "monday.com": "status.monday.com", "Netlify": "status.netlify.com",
    "Mixpanel": "status.mixpanel.com", "hCaptcha": "status.hcaptcha.com",
}
POPULAR = {
    "Telegram": "telegram.org", "YouTube": "www.youtube.com", "Google": "www.google.com",
    "Почта Mail": "mail.ru", "Госуслуги": "www.gosuslugi.ru", "Дзен": "dzen.ru",
    "Ozon": "www.ozon.ru", "Wildberries": "www.wildberries.ru",
    "Rutube": "rutube.ru", "WhatsApp": "www.whatsapp.com",
}
SAMPLE = [("Moscow", 25513), ("Kostroma", 12389), ("Novosibirsk", 8359)]


def report(name, url):
    if name.startswith("Google "):
        items = get(url + "/incidents.json")
        if not isinstance(items, list):
            raise ValueError("invalid feed")
        return [{"title": i["service_name"], "status": "active", "start": i["begin"]}
                for i in items if not i.get("end")]
    if name == "Slack":
        response = get(url + "/api/v2.0.0/current")
        if response["status"] == "ok":
            return []
        return [{"title": i["title"], "status": "active", "start": i.get("date_created")}
                for i in response["active_incidents"]]
    data = get(url + "/api/v2/summary.json")
    active = [{"title": i["name"][:220], "status": i["status"],
               "start": i.get("started_at") or i.get("created_at")}
              for i in data.get("incidents", [])
              if i["status"] in {"investigating", "identified", "monitoring", "active", "in_progress"}
              and not i.get("resolved_at")]
    if not active and data["status"]["indicator"] in {"minor", "major", "critical"}:
        active.append({"title": data["status"]["description"], "status": "degraded"})
    return active


def refresh_page(name, old, now):
    if old.get("next", 0) > now or old.get("ts", 0) > now-600:
        return old
    url = "https://" + PAGES[name]
    try:
        return {"url": url, "ts": now, "issues": report(name, url)}
    except (OSError, ValueError, TypeError, KeyError, AttributeError) as error:
        print(name, type(error).__name__, getattr(error, "code", ""))
        wait = retry_at(error, now) if isinstance(error, HTTPError) and error.code == 429 else now+600
        return {**old, "url": url, "error": True, "next": wait}


def regional(old, now, reserve):
    if old.get("next", 0) > now or old.get("ts", 0) > now-600:
        return old
    try:
        quota = get("https://api.globalping.io/v1/limits")["rateLimit"]["measurements"]["create"]
        if quota["remaining"] < reserve + len(SAMPLE)*len(POPULAR):
            return {**old, "error": True, "next": now + quota["reset"]}
        with ThreadPoolExecutor(3) as pool:
            results = pool.map(lambda domain: measure(domain, SAMPLE), POPULAR.values())
            sites = {name: {"domain": POPULAR[name], **result}
                     for name, result in zip(POPULAR, results)}
        if not any(s["rows"] for s in sites.values()):
            raise ValueError("empty sample")
        return {"ts": now, "sites": sites}
    except (OSError, ValueError, TypeError, KeyError) as error:
        print("Regional sample unavailable:", error)
        return {**old, "error": True}


if __name__ == "__main__":
    old = json.loads(FILE.read_text(encoding="utf-8-sig")) if FILE.exists() else {}
    now = int(time.time())
    with ThreadPoolExecutor(6) as pool:
        pages = dict(zip(PAGES, pool.map(
            lambda name: refresh_page(name, old.get("pages", {}).get(name, {}), now), PAGES)))
    print("Status feeds:", sum(not p.get("error") for p in pages.values()), "/", len(pages))
    targets = json.loads(Path("targets.json").read_text(encoding="utf-8-sig"))
    points = json.loads(Path("site/points.json").read_text(encoding="utf-8-sig"))
    sample = regional(old.get("regional", {}), now, len(targets)*len(points))
    FILE.write_text(json.dumps({"ts": now, "pages": pages, "regional": sample},
                               ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
