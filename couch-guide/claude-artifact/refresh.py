"""Couch Guide daily refresh.

Usage: python3 -I refresh.py shows.json updates.json
  shows.json   : JSON array of {"id", "name", "type"?, "year"?, "tv"?: {"id"?}} (the artifact's `shows` docs)
  updates.json : written; JSON array of {"id", "tv": {...}} to merge into each doc with an update.
Data source: https://api.tvmaze.com (free, no key). Stdlib only.
"""
import json, sys, time, urllib.parse, urllib.request
from datetime import date, datetime, timezone

API = "https://api.tvmaze.com"


def get(path):
    for attempt in range(4):
        try:
            req = urllib.request.Request(API + path, headers={"User-Agent": "couch-guide-refresh/1.0"})
            with urllib.request.urlopen(req, timeout=20) as r:
                return json.load(r)
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return None
            if e.code == 429:
                time.sleep(2 + attempt * 2)
                continue
            raise
        except Exception:
            if attempt == 3:
                raise
            time.sleep(1 + attempt)
    return None


def find_show(name, year):
    hits = get("/search/shows?q=" + urllib.parse.quote(name)) or []
    if not hits:
        return None
    if year:
        for h in hits:
            prem = (h["show"].get("premiered") or "")[:4]
            if prem and abs(int(prem) - int(year)) <= 1:
                return h["show"]["id"]
    return hits[0]["show"]["id"]


def ep(e):
    if not e:
        return None
    return {"s": e.get("season"), "e": e.get("number"), "name": e.get("name") or "", "date": e.get("airdate") or ""}


def refresh(show, today):
    tv_id = (show.get("tv") or {}).get("id")
    if not tv_id:
        tv_id = find_show(show["name"], show.get("year"))
        if not tv_id:
            return {"id": show["id"], "tv": {"error": "not found on TVmaze", "refreshedAt": int(time.time() * 1000)}}
    info = get(f"/shows/{tv_id}?embed[]=nextepisode&embed[]=previousepisode") or {}
    eps = get(f"/shows/{tv_id}/episodes") or []
    aired, totals = {}, {}
    for e in eps:
        s, n = e.get("season"), e.get("number")
        if s is None or n is None:
            continue
        k = str(s)
        totals[k] = max(totals.get(k, 0), n)
        if e.get("airdate") and e["airdate"] <= today:
            aired[k] = max(aired.get(k, 0), n)
    emb = info.get("_embedded") or {}
    network = (info.get("network") or {}).get("name") or (info.get("webChannel") or {}).get("name") or ""
    return {
        "id": show["id"],
        "tv": {
            "id": tv_id,
            "name": info.get("name") or show["name"],
            "showStatus": info.get("status") or "",
            "network": network,
            "aired": aired,
            "totals": totals,
            "latest": ep(emb.get("previousepisode")),
            "next": ep(emb.get("nextepisode")),
            "refreshedAt": int(time.time() * 1000),
            "error": None,
        },
    }


def main():
    shows = json.load(open(sys.argv[1]))
    today = date.today().isoformat()
    out, failed = [], []
    for s in shows:
        if s.get("type") == "movie":
            continue  # movies have no episodes; release dates are entered by hand
        try:
            out.append(refresh(s, today))
        except Exception as e:  # keep going; report at the end
            failed.append(f"{s.get('name')}: {e}")
        time.sleep(0.3)  # TVmaze allows ~20 calls / 10 s
    json.dump(out, open(sys.argv[2], "w"), indent=1)
    print(f"refreshed {len(out)} of {len(shows)} shows at {datetime.now(timezone.utc).isoformat()}")
    for f in failed:
        print("FAILED", f)


if __name__ == "__main__":
    main()
