"""Multi-channel TikTok interaction audit over a specified date range.

Scrapes public videos from a list of TikTok channels via Apify's
clockworks/tiktok-scraper actor, filters posts published within
[start_date, end_date], and computes per-channel and overall engagement
metrics (views, likes, comments, shares, saves) as of the check timestamp.
"""

from __future__ import annotations

import datetime as dt
import logging
import re
import threading
from concurrent.futures import ThreadPoolExecutor, as_completed
from typing import Any, Callable
from urllib.parse import urlparse

from apify_client import ApifyClient

from . import mapping

log = logging.getLogger(__name__)

_HANDLE_RE = re.compile(r"^[A-Za-z0-9._]{1,64}$")


def _safe_int(value: Any, default: int = 0) -> int:
    if value is None or value == "":
        return default
    if isinstance(value, bool):
        return default
    if isinstance(value, (int, float)):
        return int(value)
    try:
        cleaned = re.sub(r"[\s,\u00a0]+", "", str(value))
        return int(float(cleaned))
    except (ValueError, TypeError):
        return default


def parse_channel_handle(raw: str) -> str:
    """Normalise a TikTok username or profile URL into a clean handle without '@'."""
    s = (raw or "").strip().strip('"').strip("'")
    if not s:
        return ""

    # Support full URLs such as https://www.tiktok.com/@username or tiktok.com/@username/video/123
    if "tiktok.com" in s.lower():
        if not s.lower().startswith(("http://", "https://")):
            s = "https://" + s
        parsed = urlparse(s)
        parts = [p for p in parsed.path.split("/") if p]
        for part in parts:
            if part.startswith("@"):
                s = part[1:]
                break
        else:
            s = parts[0] if parts else ""

    s = s.lstrip("@").split("?")[0].split("/")[0].strip()
    if not s or not _HANDLE_RE.match(s):
        return ""
    return s


def parse_channels(raw_input: str | list[str]) -> list[str]:
    """Parse newline/comma/semicolon-separated handles or URLs, deduplicating in order."""
    if isinstance(raw_input, str):
        tokens = re.split(r"[\r\n,;]+", raw_input)
    else:
        tokens = []
        for item in raw_input:
            tokens.extend(re.split(r"[\r\n,;]+", str(item)))

    seen: set[str] = set()
    handles: list[str] = []
    for tok in tokens:
        h = parse_channel_handle(tok)
        if h and h.lower() not in seen:
            seen.add(h.lower())
            handles.append(h)
    return handles


def _dedup_post_key(post: dict) -> str:
    url = (post.get("url") or "").strip()
    if url:
        return url
    title = " ".join(str(post.get("title") or "").split())[:40].lower()
    return f"{post.get('date', '')}::{title}"


def scrape_single_channel(
    client: ApifyClient,
    actor_id: str,
    channel: str,
    start_date: str,
    end_date: str,
    max_posts: int = 50,
    timeout_secs: int = 180,
) -> tuple[dict, list[dict]]:
    """Scrape one TikTok channel and return (channel_summary, filtered_posts)."""
    checked_at = dt.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    run_input = {
        "profiles": [channel],
        "resultsPerPage": max_posts,
        "profileSorting": "latest",
        "profileScrapeSections": ["videos"],
        "excludePinnedPosts": False,
        "oldestPostDateUnified": start_date,
    }

    try:
        run = client.actor(actor_id).call(run_input=run_input, timeout_secs=timeout_secs)
        if not run or run.get("status") != "SUCCEEDED":
            status = run.get("status") if isinstance(run, dict) else "NO_RESPONSE"
            raise RuntimeError(f"Apify run ended with status: {status}")

        dataset_id = run["defaultDatasetId"]
        raw_items = list(client.dataset(dataset_id).iterate_items())
    except Exception as exc:
        log.warning("Channel @%s failed: %s", channel, exc)
        return (
            {
                "channel": channel,
                "status": "Error",
                "error": str(exc),
                "followers": None,
                "posts_count": 0,
                "total_views": 0,
                "total_likes": 0,
                "total_comments": 0,
                "total_shares": 0,
                "total_saves": 0,
                "total_share_save": 0,
                "avg_views": 0,
                "eng_rate": 0.0,
                "top_post_views": 0,
                "top_post_title": "",
                "top_post_url": "",
                "checked_at": checked_at,
            },
            [],
        )

    followers = mapping.follower_count(raw_items)

    # Filter posts strictly inside [start_date, end_date] and deduplicate
    posts: list[dict] = []
    seen_keys: set[str] = set()
    for item in raw_items:
        p = mapping.map_post(item)
        p_date = p.get("date") or ""
        if not p_date or not (start_date <= p_date <= end_date):
            continue

        key = _dedup_post_key(p)
        if key in seen_keys:
            continue
        seen_keys.add(key)

        views = _safe_int(p.get("views"))
        likes = _safe_int(p.get("likes"))
        comments = _safe_int(p.get("comments"))
        shares = _safe_int(p.get("shares"))
        saves = _safe_int(p.get("saves"))
        share_save = shares + saves
        eng_rate = round((likes + comments + shares + saves) / views * 100, 2) if views > 0 else 0.0

        posts.append({
            "channel": channel,
            "date": p_date,
            "checked_at": checked_at,
            "title": (p.get("title") or "").replace("\r\n", " ").replace("\n", " ").strip(),
            "views": views,
            "likes": likes,
            "comments": comments,
            "shares": shares,
            "saves": saves,
            "share_save": share_save,
            "eng_rate": eng_rate,
            "duration": _safe_int(p.get("duration")),
            "sound": p.get("sound") or "",
            "hashtags": ", ".join("#" + t for t in (p.get("hashtags") or [])[:10]),
            "url": p.get("url") or "",
        })

    posts.sort(key=lambda x: (x["views"], x["date"]), reverse=True)

    total_views = sum(p["views"] for p in posts)
    total_likes = sum(p["likes"] for p in posts)
    total_comments = sum(p["comments"] for p in posts)
    total_shares = sum(p["shares"] for p in posts)
    total_saves = sum(p["saves"] for p in posts)
    total_share_save = total_shares + total_saves
    avg_views = round(total_views / len(posts)) if posts else 0
    eng_rate = (
        round((total_likes + total_comments + total_shares + total_saves) / total_views * 100, 2)
        if total_views > 0
        else 0.0
    )

    top_post = posts[0] if posts else None
    status = "OK" if posts else "No posts"

    summary = {
        "channel": channel,
        "status": status,
        "error": "" if posts else f"Không có bài đăng từ {start_date} đến {end_date}",
        "followers": followers,
        "posts_count": len(posts),
        "total_views": total_views,
        "total_likes": total_likes,
        "total_comments": total_comments,
        "total_shares": total_shares,
        "total_saves": total_saves,
        "total_share_save": total_share_save,
        "avg_views": avg_views,
        "eng_rate": eng_rate,
        "top_post_views": top_post["views"] if top_post else 0,
        "top_post_title": (top_post["title"][:80] if top_post and top_post["title"] else ""),
        "top_post_url": top_post["url"] if top_post else "",
        "checked_at": checked_at,
    }
    return summary, posts


def compute_totals(channel_summaries: list[dict], posts: list[dict]) -> dict:
    """Compute overall KPIs across all audited channels and posts."""
    total_views = sum(p["views"] for p in posts)
    total_likes = sum(p["likes"] for p in posts)
    total_comments = sum(p["comments"] for p in posts)
    total_shares = sum(p["shares"] for p in posts)
    total_saves = sum(p["saves"] for p in posts)
    total_share_save = total_shares + total_saves

    return {
        "total_channels": len(channel_summaries),
        "succeeded_channels": sum(1 for c in channel_summaries if c["status"] == "OK"),
        "empty_channels": sum(1 for c in channel_summaries if c["status"] == "No posts"),
        "failed_channels": sum(1 for c in channel_summaries if c["status"] == "Error"),
        "total_posts": len(posts),
        "total_views": total_views,
        "total_likes": total_likes,
        "total_comments": total_comments,
        "total_shares": total_shares,
        "total_saves": total_saves,
        "total_share_save": total_share_save,
        "avg_views_per_post": round(total_views / len(posts)) if posts else 0,
        "eng_rate": (
            round((total_likes + total_comments + total_shares + total_saves) / total_views * 100, 2)
            if total_views > 0
            else 0.0
        ),
    }


def run_channel_audit(
    client: ApifyClient,
    actor_id: str,
    channels: list[str],
    start_date: str,
    end_date: str,
    max_posts_per_channel: int = 50,
    concurrency: int = 3,
    on_progress: Callable[[dict], None] | None = None,
    cancel_event: threading.Event | None = None,
) -> dict:
    """Run interaction audit across multiple channels with live progress callbacks."""
    started_at = dt.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    workers = max(1, min(concurrency, 5, len(channels) or 1))

    channel_summaries: list[dict] = []
    all_posts: list[dict] = []
    lock = threading.Lock()
    completed = 0

    def _emit(payload: dict) -> None:
        if on_progress:
            on_progress(payload)

    def _worker(ch: str) -> tuple[dict, list[dict]] | None:
        if cancel_event and cancel_event.is_set():
            return None
        _emit({"type": "channel_start", "channel": ch})
        return scrape_single_channel(
            client=client,
            actor_id=actor_id,
            channel=ch,
            start_date=start_date,
            end_date=end_date,
            max_posts=max_posts_per_channel,
        )

    with ThreadPoolExecutor(max_workers=workers) as pool:
        future_map = {pool.submit(_worker, ch): ch for ch in channels}
        for fut in as_completed(future_map):
            ch = future_map[fut]
            res = fut.result()
            if res is None:
                continue
            summary, ch_posts = res
            with lock:
                completed += 1
                channel_summaries.append(summary)
                all_posts.extend(ch_posts)
                _emit({
                    "type": "channel_done",
                    "channel": ch,
                    "completed": completed,
                    "total": len(channels),
                    "summary": summary,
                    "posts": ch_posts,
                })

    channel_summaries.sort(key=lambda c: (c["total_views"], c["posts_count"]), reverse=True)
    all_posts.sort(key=lambda p: (p["views"], p["date"]), reverse=True)
    finished_at = dt.datetime.now().strftime("%Y-%m-%d %H:%M:%S")

    return {
        "start_date": start_date,
        "end_date": end_date,
        "started_at": started_at,
        "checked_at": finished_at,
        "channels_requested": channels,
        "channel_summaries": channel_summaries,
        "posts": all_posts,
        "totals": compute_totals(channel_summaries, all_posts),
    }
