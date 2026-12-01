"""Export multi-channel TikTok interaction audit results into a formatted .xlsx file."""

from __future__ import annotations

from io import BytesIO
from typing import Any

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

_NAVY_FILL = PatternFill("solid", fgColor="1A1A2E")
_HEAD_FILL = PatternFill("solid", fgColor="0F3460")
_META_FILL = PatternFill("solid", fgColor="EEF2F7")
_ZEBRA_FILL = PatternFill("solid", fgColor="F8FAFC")
_TOTAL_FILL = PatternFill("solid", fgColor="E2E8F0")
_OK_FILL = PatternFill("solid", fgColor="DCFCE7")
_WARN_FILL = PatternFill("solid", fgColor="FEF3C7")
_ERR_FILL = PatternFill("solid", fgColor="FEE2E2")

_THIN_SIDE = Side(border_style="thin", color="CBD5E1")
_CELL_BORDER = Border(left=_THIN_SIDE, right=_THIN_SIDE, top=_THIN_SIDE, bottom=_THIN_SIDE)

_FONT_BANNER = Font(name="Calibri", size=14, bold=True, color="FFFFFF")
_FONT_HEAD = Font(name="Calibri", size=10, bold=True, color="FFFFFF")
_FONT_META_LABEL = Font(name="Calibri", size=10, bold=True, color="1E293B")
_FONT_META_VAL = Font(name="Calibri", size=10, color="0F172A")
_FONT_BODY = Font(name="Calibri", size=10, color="0F172A")
_FONT_BOLD = Font(name="Calibri", size=10, bold=True, color="0F172A")
_FONT_LINK = Font(name="Calibri", size=10, color="2563EB", underline="single")


def _safe_text(val: Any) -> str:
    """Prevent openpyxl/Excel from treating untrusted text as a formula."""
    s = "" if val is None else str(val)
    if s and s[0] in ("=", "+", "-"):
        return "'" + s
    return s


def _style_table_header(ws, row_idx: int, headers: list[str]) -> None:
    ws.row_dimensions[row_idx].height = 26
    for ci, text in enumerate(headers, 1):
        cell = ws.cell(row=row_idx, column=ci, value=text)
        cell.fill = _HEAD_FILL
        cell.font = _FONT_HEAD
        cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
        cell.border = _CELL_BORDER


def build_excel_report(audit_result: dict) -> bytes:
    """Build an .xlsx workbook in memory and return its bytes."""
    wb = Workbook()
    channels = audit_result.get("channel_summaries", [])
    posts = audit_result.get("posts", [])
    totals = audit_result.get("totals", {})
    start_date = audit_result.get("start_date", "")
    end_date = audit_result.get("end_date", "")
    checked_at = audit_result.get("checked_at", "")

    # ── Sheet 1: Tổng hợp theo kênh ──────────────────────────────────────────
    ws1 = wb.active
    ws1.title = "Tong Hop Kenh"
    ws1.views.sheetView[0].showGridLines = True

    s1_headers = [
        "STT",
        "Kênh TikTok",
        "Trạng thái",
        "Followers",
        "Số bài",
        "Tổng Views",
        "Tổng Likes",
        "Tổng Comments",
        "Tổng Shares",
        "Tổng Saves",
        "Shares + Saves",
        "TB Views / Bài",
        "Eng Rate (%)",
        "Top Post Views",
        "Link Top Post",
        "Ghi chú",
    ]
    n_cols1 = len(s1_headers)

    # Banner
    ws1.merge_cells(start_row=1, start_column=1, end_row=1, end_column=n_cols1)
    ws1.row_dimensions[1].height = 30
    b1 = ws1.cell(row=1, column=1, value="BÁO CÁO KIỂM TRA TƯƠNG TÁC KÊNH TIKTOK")
    b1.fill = _NAVY_FILL
    b1.font = _FONT_BANNER
    b1.alignment = Alignment(horizontal="center", vertical="center")

    # Metadata strip
    meta_pairs = [
        ("Khoảng ngày đăng:", f"{start_date} → {end_date}", "Thời điểm kiểm tra:", checked_at),
        (
            "Số kênh kiểm tra:",
            f"{totals.get('total_channels', len(channels))} (OK: {totals.get('succeeded_channels', 0)}, Trống: {totals.get('empty_channels', 0)}, Lỗi: {totals.get('failed_channels', 0)})",
            "Tổng số bài / Views:",
            f"{totals.get('total_posts', len(posts)):,} bài  |  {totals.get('total_views', 0):,} views",
        ),
    ]
    for offset, (k1, v1, k2, v2) in enumerate(meta_pairs, start=2):
        ws1.row_dimensions[offset].height = 20
        ws1.merge_cells(start_row=offset, start_column=1, end_row=offset, end_column=2)
        ws1.merge_cells(start_row=offset, start_column=3, end_row=offset, end_column=6)
        ws1.merge_cells(start_row=offset, start_column=7, end_row=offset, end_column=8)
        ws1.merge_cells(start_row=offset, start_column=9, end_row=offset, end_column=n_cols1)

        for col, text, is_label in ((1, k1, True), (3, v1, False), (7, k2, True), (9, v2, False)):
            c = ws1.cell(row=offset, column=col, value=text)
            c.font = _FONT_META_LABEL if is_label else _FONT_META_VAL
            c.alignment = Alignment(horizontal="left", vertical="center")
        for col in range(1, n_cols1 + 1):
            cell = ws1.cell(row=offset, column=col)
            cell.fill = _META_FILL
            cell.border = _CELL_BORDER

    hdr_row1 = 5
    _style_table_header(ws1, hdr_row1, s1_headers)
    ws1.freeze_panes = f"A{hdr_row1 + 1}"

    data_start1 = hdr_row1 + 1
    for idx, ch in enumerate(channels, start=1):
        r = data_start1 + idx - 1
        ws1.row_dimensions[r].height = 21

        status = ch.get("status", "")
        status_label = {"OK": "OK", "No posts": "Không có bài", "Error": "Lỗi"}.get(status, status)
        top_url = ch.get("top_post_url") or ""

        row_vals = [
            idx,
            _safe_text(f"@{ch.get('channel', '')}"),
            status_label,
            ch.get("followers") if ch.get("followers") is not None else "",
            ch.get("posts_count", 0),
            ch.get("total_views", 0),
            ch.get("total_likes", 0),
            ch.get("total_comments", 0),
            ch.get("total_shares", 0),
            ch.get("total_saves", 0),
            ch.get("total_share_save", 0),
            ch.get("avg_views", 0),
            ch.get("eng_rate", 0.0),
            ch.get("top_post_views", 0),
            "Mở video" if top_url else "",
            _safe_text(ch.get("error", "")),
        ]

        is_even = idx % 2 == 0
        for ci, val in enumerate(row_vals, start=1):
            c = ws1.cell(row=r, column=ci, value=val)
            c.font = _FONT_BODY
            c.border = _CELL_BORDER
            if is_even:
                c.fill = _ZEBRA_FILL

            if ci == 1:
                c.alignment = Alignment(horizontal="center", vertical="center")
            elif ci == 3:
                c.alignment = Alignment(horizontal="center", vertical="center")
                if status == "OK":
                    c.fill = _OK_FILL
                elif status == "No posts":
                    c.fill = _WARN_FILL
                else:
                    c.fill = _ERR_FILL
            elif ci in (4, 5, 6, 7, 8, 9, 10, 11, 12, 14):
                c.alignment = Alignment(horizontal="right", vertical="center")
                if isinstance(val, (int, float)):
                    c.number_format = "#,##0"
            elif ci == 13:
                c.alignment = Alignment(horizontal="right", vertical="center")
                c.number_format = "0.00"
            elif ci == 15 and top_url:
                c.hyperlink = top_url
                c.font = _FONT_LINK
                c.alignment = Alignment(horizontal="center", vertical="center")
            else:
                c.alignment = Alignment(horizontal="left", vertical="center")

    # Summary TOTAL row with live Excel formulas
    if channels:
        data_end1 = data_start1 + len(channels) - 1
        tot_r = data_end1 + 1
        ws1.row_dimensions[tot_r].height = 24
        ws1.cell(row=tot_r, column=1, value="")
        ws1.cell(row=tot_r, column=2, value="TỔNG CỘNG")
        ws1.cell(row=tot_r, column=3, value=f"{len(channels)} kênh")

        for ci in (4, 5, 6, 7, 8, 9, 10, 11):
            col_l = get_column_letter(ci)
            c = ws1.cell(row=tot_r, column=ci, value=f"=SUM({col_l}{data_start1}:{col_l}{data_end1})")
            c.number_format = "#,##0"
            c.alignment = Alignment(horizontal="right", vertical="center")

        # Avg Views / Post = Total Views / Total Posts
        c_avg = ws1.cell(
            row=tot_r,
            column=12,
            value=f"=IF(E{tot_r}>0,ROUND(F{tot_r}/E{tot_r},0),0)",
        )
        c_avg.number_format = "#,##0"
        c_avg.alignment = Alignment(horizontal="right", vertical="center")

        # Overall Eng Rate (%) = (Likes + Comments + Shares + Saves) / Views * 100
        c_eng = ws1.cell(
            row=tot_r,
            column=13,
            value=f"=IF(F{tot_r}>0,ROUND((G{tot_r}+H{tot_r}+I{tot_r}+J{tot_r})/F{tot_r}*100,2),0)",
        )
        c_eng.number_format = "0.00"
        c_eng.alignment = Alignment(horizontal="right", vertical="center")

        c_max = ws1.cell(
            row=tot_r,
            column=14,
            value=f"=MAX(N{data_start1}:N{data_end1})",
        )
        c_max.number_format = "#,##0"
        c_max.alignment = Alignment(horizontal="right", vertical="center")

        for ci in range(1, n_cols1 + 1):
            cell = ws1.cell(row=tot_r, column=ci)
            cell.fill = _TOTAL_FILL
            cell.font = _FONT_BOLD
            cell.border = _CELL_BORDER

        ws1.auto_filter.ref = f"A{hdr_row1}:{get_column_letter(n_cols1)}{data_end1}"

    s1_widths = [6, 22, 15, 13, 10, 15, 13, 15, 13, 13, 15, 15, 13, 15, 15, 32]
    for ci, w in enumerate(s1_widths, start=1):
        ws1.column_dimensions[get_column_letter(ci)].width = w

    # ── Sheet 2: Chi tiết từng Post ──────────────────────────────────────────
    ws2 = wb.create_sheet(title="Chi Tiet Posts")
    ws2.views.sheetView[0].showGridLines = True

    s2_headers = [
        "STT",
        "Kênh TikTok",
        "Ngày đăng",
        "Thời điểm kiểm tra",
        "Nội dung / Caption",
        "Views",
        "Likes",
        "Comments",
        "Shares",
        "Saves",
        "Shares + Saves",
        "Eng Rate (%)",
        "Thời lượng (s)",
        "Nhạc / Sound",
        "Hashtags",
        "Link Video",
    ]
    n_cols2 = len(s2_headers)

    _style_table_header(ws2, 1, s2_headers)
    ws2.freeze_panes = "A2"

    for idx, p in enumerate(posts, start=1):
        r = idx + 1
        ws2.row_dimensions[r].height = 24
        url = p.get("url") or ""

        row_vals = [
            idx,
            _safe_text(f"@{p.get('channel', '')}"),
            p.get("date", ""),
            p.get("checked_at", checked_at),
            _safe_text(p.get("title", "")),
            p.get("views", 0),
            p.get("likes", 0),
            p.get("comments", 0),
            p.get("shares", 0),
            p.get("saves", 0),
            p.get("share_save", 0),
            p.get("eng_rate", 0.0),
            p.get("duration", 0),
            _safe_text(p.get("sound", "")),
            _safe_text(p.get("hashtags", "")),
            url,
        ]

        is_even = idx % 2 == 0
        for ci, val in enumerate(row_vals, start=1):
            c = ws2.cell(row=r, column=ci, value=val)
            c.font = _FONT_BODY
            c.border = _CELL_BORDER
            if is_even:
                c.fill = _ZEBRA_FILL

            if ci in (1, 3, 4):
                c.alignment = Alignment(horizontal="center", vertical="center")
            elif ci == 5:
                c.alignment = Alignment(horizontal="left", vertical="center", wrap_text=True)
            elif ci in (6, 7, 8, 9, 10, 11, 13):
                c.alignment = Alignment(horizontal="right", vertical="center")
                c.number_format = "#,##0"
            elif ci == 12:
                c.alignment = Alignment(horizontal="right", vertical="center")
                c.number_format = "0.00"
            elif ci == 16 and url:
                c.value = "Mở TikTok"
                c.hyperlink = url
                c.font = _FONT_LINK
                c.alignment = Alignment(horizontal="center", vertical="center")
            else:
                c.alignment = Alignment(horizontal="left", vertical="center")

    if posts:
        ws2.auto_filter.ref = f"A1:{get_column_letter(n_cols2)}{len(posts) + 1}"

    s2_widths = [6, 20, 13, 20, 46, 14, 12, 13, 12, 12, 15, 13, 14, 24, 28, 14]
    for ci, w in enumerate(s2_widths, start=1):
        ws2.column_dimensions[get_column_letter(ci)].width = w

    buf = BytesIO()
    wb.save(buf)
    return buf.getvalue()
