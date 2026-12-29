"""Publish only the dashboard fields. The trial JSON remains authoritative."""
import gzip
import json
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def snapshot(root, campaign):
    if not re.fullmatch("[a-zA-Z0-9_-]{1,100}", campaign):
        raise ValueError("invalid campaign")
    requests = json.loads((root / "analytics.json").read_text())["requests"]
    results = json.loads((root / "results.json").read_text())
    runs = {r["runId"]: r for r in requests if r.get("runId")}
    if sum(r["results"] for r in requests) != len(results):
        raise ValueError("inconsistent report")
    rows = []
    for r in results:
        run = runs[r["runId"]]
        if r["query"] != run["query"] or r["round"] != run["round"]:
            raise ValueError("inconsistent request")
        rows.append({k: r.get(k) for k in (
            "runId", "rank", "resultIndex", "title", "snippet", "domain", "resolvedUrl",
            "canonical", "publishedAt", "previouslySeen", "observationCount", "firstDiscoveredAt"
        )})
    data = dict(campaignId=campaign, rows=rows, requests=[
        {k: r.get(k) for k in ("runId", "round", "queryId", "query", "startedAt",
            "receivedAt", "durationSeconds", "secondsSincePreviousSameQuery", "secondsSincePreviousRequest",
            "costUsd", "results", "newToTrial", "previouslySeen", "country")}
        for r in runs.values() if r.get("receivedAt")])
    raw = json.dumps(data, ensure_ascii=False).encode()
    if len(raw) > 8388608:
        raise ValueError("snapshot too large")
    return gzip.compress(raw)


if __name__ == "__main__":
    campaign = sys.argv[1]
    payload = snapshot(ROOT, campaign)
    key = "redbot:brave:v1:" + campaign
    result = subprocess.run(["docker", "exec", "-i", "reddit-leads-redis", "sh", "-c",
        'REDISCLI_AUTH="$REDIS_PASSWORD" redis-cli -x SET "$1"', "sh", key],
        input=payload, capture_output=True, timeout=20, check=True)
    if result.stdout.strip() != b"OK":
        raise RuntimeError("Snapshot write failed")
    print("Published dashboard snapshot", len(payload), "bytes")
