"""Tests for multi-channel TikTok audit, Excel report export, and FastAPI Web App."""

from __future__ import annotations

import unittest
from io import BytesIO

from fastapi import HTTPException
from openpyxl import load_workbook

from tiktok_apify import channel_audit, excel_report
import web_app


class FakeApifyClient:
    """In-memory mock of ApifyClient returning per-profile fixtures or errors."""

    def __init__(self, datasets_by_profile: dict[str, list[dict] | Exception]):
        self._data = datasets_by_profile

    def actor(self, actor_id: str):
        parent = self

        class _Actor:
            def call(self, run_input: dict, timeout_secs: int = 180):
                ch = run_input["profiles"][0]
                val = parent._data.get(ch, [])
                if isinstance(val, Exception):
                    raise val
                return {"status": "SUCCEEDED", "defaultDatasetId": f"ds_{ch}"}

        return _Actor()

    def dataset(self, dataset_id: str):
        ch = dataset_id.removeprefix("ds_")
        items = self._data.get(ch, [])

        class _Dataset:
            def iterate_items(self):
                return iter(items)

        return _Dataset()


class ChannelAuditTests(unittest.TestCase):
    def test_parse_channels_normalises_and_deduplicates(self):
        raw = """
        @User.One
        https://www.tiktok.com/@user.one?lang=en
        tiktok.com/@Second_User/video/123456
        third_user, @THIRD_USER
        invalid handle with spaces
        """
        parsed = channel_audit.parse_channels(raw)
        self.assertEqual(parsed, ["User.One", "Second_User", "third_user"])

    def test_run_channel_audit_filters_dates_and_isolates_errors(self):
        fake_client = FakeApifyClient({
            "alpha": [
                {
                    "createTimeISO": "2026-11-25T10:00:00Z",
                    "text": "@Aven viral cheer clip",
                    "playCount": 10000,
                    "diggCount": 800,
                    "commentCount": 50,
                    "shareCount": 100,
                    "collectCount": 50,
                    "videoMeta.duration": 22,
                    "musicMeta.musicName": "Sound A",
                    "authorMeta.fans": 5000,
                    "hashtags": [{"name": "cheertok"}],
                    "webVideoUrl": "https://www.tiktok.com/@alpha/video/1",
                },
                {
                    # Duplicate URL should be deduped
                    "createTimeISO": "2026-11-25T10:00:00Z",
                    "text": "@Aven viral cheer clip",
                    "playCount": 10000,
                    "diggCount": 800,
                    "commentCount": 50,
                    "shareCount": 100,
                    "collectCount": 50,
                    "webVideoUrl": "https://www.tiktok.com/@alpha/video/1",
                },
                {
                    # Outside date window (too old)
                    "createTimeISO": "2026-10-01T10:00:00Z",
                    "text": "Old video",
                    "playCount": 99999,
                    "webVideoUrl": "https://www.tiktok.com/@alpha/video/old",
                },
            ],
            "beta": [],
            "broken_chan": RuntimeError("Private account"),
        })

        events = []
        result = channel_audit.run_channel_audit(
            client=fake_client,
            actor_id="clockworks/tiktok-scraper",
            channels=["alpha", "beta", "broken_chan"],
            start_date="2026-11-04",
            end_date="2026-12-01",
            concurrency=2,
            on_progress=events.append,
        )

        self.assertEqual(result["totals"]["total_channels"], 3)
        self.assertEqual(result["totals"]["succeeded_channels"], 1)
        self.assertEqual(result["totals"]["empty_channels"], 1)
        self.assertEqual(result["totals"]["failed_channels"], 1)
        self.assertEqual(result["totals"]["total_posts"], 1)
        self.assertEqual(result["totals"]["total_views"], 10000)
        self.assertEqual(result["totals"]["total_share_save"], 150)
        self.assertEqual(result["totals"]["eng_rate"], 10.0)

        # Verify Excel export
        xlsx_bytes = excel_report.build_excel_report(result)
        wb = load_workbook(BytesIO(xlsx_bytes))
        self.assertEqual(wb.sheetnames, ["Tong Hop Kenh", "Chi Tiet Posts"])

        ws1 = wb["Tong Hop Kenh"]
        # Row 6 is first channel (sorted by views -> alpha)
        self.assertEqual(ws1.cell(row=6, column=2).value, "@alpha")
        self.assertEqual(ws1.cell(row=6, column=6).value, 10000)
        self.assertEqual(ws1.cell(row=6, column=11).value, 150)
        # Row 9 is TOTAL formula row (3 channels on rows 6..8)
        self.assertEqual(ws1.cell(row=9, column=2).value, "TỔNG CỘNG")
        self.assertEqual(ws1.cell(row=9, column=6).value, "=SUM(F6:F8)")

        ws2 = wb["Chi Tiet Posts"]
        self.assertEqual(ws2.cell(row=2, column=5).value, "@Aven viral cheer clip")
        self.assertEqual(ws2.cell(row=2, column=11).value, 150)
        self.assertEqual(ws2.cell(row=2, column=16).hyperlink.target, "https://www.tiktok.com/@alpha/video/1")

    def test_web_app_endpoints(self):
        home_resp = web_app.index()
        self.assertTrue(home_resp.path.exists())

        cfg = web_app.get_config()
        self.assertIn("default_start_date", cfg)
        self.assertIn("default_end_date", cfg)

        # Validation error: start_date > end_date
        with self.assertRaises(HTTPException) as ctx:
            web_app.start_audit(
                web_app.StartAuditRequest(
                    channels_text="@demo",
                    start_date="2026-12-05",
                    end_date="2026-12-01",
                )
            )
        self.assertEqual(ctx.exception.status_code, 400)


if __name__ == "__main__":
    unittest.main()
