#!/usr/bin/env python3
"""Local Web UI (FastAPI) for multi-channel TikTok interaction auditing & Excel export.

Run:
    python web_app.py
Then open http://127.0.0.1:8000 in your browser.
"""

from __future__ import annotations

import argparse
import datetime as dt
import logging
import os
import threading
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import uvicorn
from apify_client import ApifyClient
from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from tiktok_apify import channel_audit, excel_report

load_dotenv()

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s  %(levelname)s  %(message)s",
    datefmt="%H:%M:%S",
)
log = logging.getLogger("web_app")

BASE_DIR = Path(__file__).resolve().parent
WEB_DIR = BASE_DIR / "web"


def _load_actor_id() -> str:
    return os.environ.get("APIFY_ACTOR_ID", "clockworks/tiktok-scraper").strip() or "clockworks/tiktok-scraper"


@dataclass
class AuditJob:
    job_id: str
    channels: list[str]
    start_date: str
    end_date: str
    max_posts_per_channel: int
    concurrency: int
    started_at: str
    status: str = "running"  # running | completed | cancelled | failed
    checked_at: str = ""
    completed_channels: int = 0
    active_channels: list[str] = field(default_factory=list)
    logs: list[dict[str, str]] = field(default_factory=list)
    channel_summaries: list[dict[str, Any]] = field(default_factory=list)
    posts: list[dict[str, Any]] = field(default_factory=list)
    totals: dict[str, Any] = field(default_factory=dict)
    error: str = ""
    cancel_event: threading.Event = field(default_factory=threading.Event)
    lock: threading.Lock = field(default_factory=threading.Lock)

    def add_log(self, message: str, level: str = "info") -> None:
        ts = dt.datetime.now().strftime("%H:%M:%S")
        self.logs.append({"time": ts, "level": level, "message": message})
        if len(self.logs) > 300:
            self.logs = self.logs[-300:]

    def snapshot(self) -> dict[str, Any]:
        with self.lock:
            summaries = sorted(
                self.channel_summaries,
                key=lambda c: (c["total_views"], c["posts_count"]),
                reverse=True,
            )
            posts = sorted(
                self.posts,
                key=lambda p: (p["views"], p["date"]),
                reverse=True,
            )
            totals = channel_audit.compute_totals(summaries, posts)
            return {
                "job_id": self.job_id,
                "status": self.status,
                "start_date": self.start_date,
                "end_date": self.end_date,
                "started_at": self.started_at,
                "checked_at": self.checked_at or dt.datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
                "total_channels": len(self.channels),
                "completed_channels": self.completed_channels,
                "active_channels": list(self.active_channels),
                "logs": list(self.logs),
                "channel_summaries": summaries,
                "posts": posts,
                "totals": totals,
                "error": self.error,
            }


JOBS: dict[str, AuditJob] = {}
JOBS_LOCK = threading.Lock()


class StartAuditRequest(BaseModel):
    channels_text: str = Field(..., description="Newline or comma-separated TikTok handles/URLs")
    start_date: str = Field(..., description="YYYY-MM-DD")
    end_date: str = Field(..., description="YYYY-MM-DD")
    max_posts_per_channel: int = Field(50, ge=1, le=200)
    concurrency: int = Field(3, ge=1, le=5)
    apify_token: str | None = Field(None, description="Optional override for APIFY_TOKEN")


app = FastAPI(title="TikTok Channel Interaction Tracker")
app.mount("/static", StaticFiles(directory=str(WEB_DIR)), name="static")


def _run_job_thread(job: AuditJob, token: str, actor_id: str) -> None:
    def on_progress(event: dict[str, Any]) -> None:
        etype = event.get("type")
        ch = event.get("channel", "")
        with job.lock:
            if etype == "channel_start":
                if ch not in job.active_channels:
                    job.active_channels.append(ch)
                job.add_log(f"Đang cào kênh @{ch}...", "info")
            elif etype == "channel_done":
                if ch in job.active_channels:
                    job.active_channels.remove(ch)
                summary = event["summary"]
                ch_posts = event["posts"]
                job.completed_channels = event["completed"]
                job.channel_summaries.append(summary)
                job.posts.extend(ch_posts)
                if summary["status"] == "OK":
                    job.add_log(
                        f"@{ch}: {summary['posts_count']} bài | "
                        f"{summary['total_views']:,} views | "
                        f"{summary['total_comments']:,} comments | "
                        f"{summary['total_share_save']:,} shares+saves",
                        "success",
                    )
                elif summary["status"] == "No posts":
                    job.add_log(f"@{ch}: Không có bài đăng trong khoảng thời gian này.", "warn")
                else:
                    job.add_log(f"@{ch}: Lỗi — {summary['error']}", "error")

    try:
        client = ApifyClient(token)
        result = channel_audit.run_channel_audit(
            client=client,
            actor_id=actor_id,
            channels=job.channels,
            start_date=job.start_date,
            end_date=job.end_date,
            max_posts_per_channel=job.max_posts_per_channel,
            concurrency=job.concurrency,
            on_progress=on_progress,
            cancel_event=job.cancel_event,
        )
        with job.lock:
            job.checked_at = result["checked_at"]
            job.active_channels.clear()
            if job.cancel_event.is_set():
                job.status = "cancelled"
                job.add_log(
                    f"Đã dừng theo yêu cầu. Đã lưu kết quả của {job.completed_channels}/{len(job.channels)} kênh.",
                    "warn",
                )
            else:
                job.status = "completed"
                t = result["totals"]
                job.add_log(
                    f"Hoàn tất! {t['total_channels']} kênh, {t['total_posts']} bài, "
                    f"{t['total_views']:,} tổng views.",
                    "success",
                )
    except Exception as exc:
        log.exception("Audit job %s failed", job.job_id)
        with job.lock:
            job.status = "failed"
            job.error = str(exc)
            job.active_channels.clear()
            job.checked_at = dt.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
            job.add_log(f"Lỗi hệ thống: {exc}", "error")


@app.get("/")
def index():
    return FileResponse(WEB_DIR / "index.html")


@app.get("/api/config")
def get_config():
    today = dt.date.today()
    start_4w = today - dt.timedelta(days=27)
    return {
        "has_env_token": bool(os.environ.get("APIFY_TOKEN")),
        "actor_id": _load_actor_id(),
        "default_start_date": start_4w.isoformat(),
        "default_end_date": today.isoformat(),
    }


@app.post("/api/audit/start")
def start_audit(req: StartAuditRequest):
    # Validate dates
    try:
        d_start = dt.date.fromisoformat(req.start_date)
        d_end = dt.date.fromisoformat(req.end_date)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="Định dạng ngày không hợp lệ (cần YYYY-MM-DD).") from exc

    if d_start > d_end:
        raise HTTPException(status_code=400, detail="'Từ ngày' không được lớn hơn 'Đến ngày'.")

    channels = channel_audit.parse_channels(req.channels_text)
    if not channels:
        raise HTTPException(status_code=400, detail="Vui lòng nhập ít nhất 1 kênh TikTok hợp lệ.")
    if len(channels) > 100:
        raise HTTPException(status_code=400, detail="Tối đa 100 kênh mỗi lần kiểm tra.")

    token = (req.apify_token or "").strip() or os.environ.get("APIFY_TOKEN", "").strip()
    if not token:
        raise HTTPException(
            status_code=400,
            detail="Thiếu APIFY_TOKEN. Vui lòng thiết lập trong .env hoặc nhập trực tiếp trên giao diện.",
        )

    job_id = uuid.uuid4().hex[:10]
    started_at = dt.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    job = AuditJob(
        job_id=job_id,
        channels=channels,
        start_date=req.start_date,
        end_date=req.end_date,
        max_posts_per_channel=req.max_posts_per_channel,
        concurrency=req.concurrency,
        started_at=started_at,
    )
    job.add_log(
        f"Bắt đầu kiểm tra {len(channels)} kênh ({req.start_date} → {req.end_date}, "
        f"tối đa {req.max_posts_per_channel} bài/kênh, {req.concurrency} luồng).",
        "info",
    )

    with JOBS_LOCK:
        JOBS[job_id] = job

    actor_id = _load_actor_id()
    thread = threading.Thread(
        target=_run_job_thread,
        args=(job, token, actor_id),
        daemon=True,
    )
    thread.start()

    return {
        "job_id": job_id,
        "total_channels": len(channels),
        "channels": channels,
    }


@app.get("/api/jobs")
def list_jobs():
    with JOBS_LOCK:
        jobs = list(JOBS.values())
    items = []
    for j in reversed(jobs[-15:]):
        snap = j.snapshot()
        items.append({
            "job_id": snap["job_id"],
            "status": snap["status"],
            "start_date": snap["start_date"],
            "end_date": snap["end_date"],
            "started_at": snap["started_at"],
            "total_channels": snap["total_channels"],
            "completed_channels": snap["completed_channels"],
            "total_posts": snap["totals"]["total_posts"],
            "total_views": snap["totals"]["total_views"],
        })
    return {"jobs": items}


@app.get("/api/audit/{job_id}")
def get_audit(job_id: str):
    with JOBS_LOCK:
        job = JOBS.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Không tìm thấy phiên kiểm tra này.")
    return job.snapshot()


@app.post("/api/audit/{job_id}/cancel")
def cancel_audit(job_id: str):
    with JOBS_LOCK:
        job = JOBS.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Không tìm thấy phiên kiểm tra này.")
    with job.lock:
        if job.status == "running":
            job.cancel_event.set()
            job.add_log("Đang dừng các kênh còn lại (chờ kênh đang chạy hoàn tất)...", "warn")
    return {"ok": True, "job_id": job_id}


@app.get("/api/audit/{job_id}/export.xlsx")
def export_excel(job_id: str):
    with JOBS_LOCK:
        job = JOBS.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Không tìm thấy phiên kiểm tra này.")

    snap = job.snapshot()
    if not snap["channel_summaries"]:
        raise HTTPException(status_code=400, detail="Chưa có dữ liệu kênh nào để xuất Excel.")

    xlsx_bytes = excel_report.build_excel_report(snap)
    ts = dt.datetime.now().strftime("%Y%m%d_%H%M")
    filename = f"tiktok_report_{snap['start_date']}_to_{snap['end_date']}_{ts}.xlsx"
    return Response(
        content=xlsx_bytes,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


def main() -> None:
    ap = argparse.ArgumentParser(description="Run TikTok Channel Audit Web UI")
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=int(os.environ.get("PORT", "8000")))
    args = ap.parse_args()
    log.info("Starting Web UI at http://%s:%d", args.host, args.port)
    uvicorn.run(app, host=args.host, port=args.port, log_level="info")


if __name__ == "__main__":
    main()
