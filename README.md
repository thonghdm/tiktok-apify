# TikTok Channel Interaction Tracker

Local Web App kiểm tra tương tác bài đăng (Views, Likes, Comments, Shares, Saves) của nhiều kênh TikTok trong khoảng thời gian chỉ định qua Apify (`clockworks/tiktok-scraper`) và xuất báo cáo ra file Excel (`.xlsx`).

## Tính năng chính

- Nhập hàng loạt kênh TikTok (`@username`, `username`, hoặc link `tiktok.com/@username`), hỗ trợ nhập từ file `.txt` / `.csv` và tự động lọc trùng.
- Chọn khoảng ngày đăng bài (`7 ngày`, `2 tuần`, `4 tuần`, `30 ngày`, `Tháng này`, hoặc chọn `Từ ngày` → `Đến ngày`).
- Chạy kiểm tra song song (`1–5` luồng) kèm thanh tiến trình, nhật ký realtime, nút dừng giữa chừng và cô lập lỗi theo từng kênh.
- Xem trực tiếp bảng **Tổng hợp theo kênh** & **Chi tiết từng Post** (tìm kiếm, lọc theo kênh, sắp xếp).
- Xuất báo cáo **Excel (`.xlsx`)** 1 click gồm 2 sheet:
  - `Tong Hop Kenh`: thống kê theo kênh + dòng `TỔNG CỘNG` có công thức Excel (`SUM`, `MAX`).
  - `Chi Tiet Posts`: danh sách chi tiết từng video kèm ngày đăng, thời điểm kiểm tra, tương tác và link TikTok.

## Cài đặt & Chạy

```bash
python -m venv .venv
.venv\Scripts\pip install -r requirements.txt
cp .env.example .env
# Điền APIFY_TOKEN vào file .env
.venv\Scripts\python web_app.py
```

Sau đó mở trình duyệt tại **http://127.0.0.1:8000**.

## Cấu trúc thư mục

```text
web_app.py                    # FastAPI server
web/
  index.html                  # Giao diện chính
  styles.css                  # Styling
  app.js                      # Logic frontend & polling realtime
tiktok_apify/
  channel_audit.py            # Cào nhiều kênh, lọc ngày, tổng hợp KPI
  excel_report.py             # Tạo báo cáo .xlsx (openpyxl)
  mapping.py                  # Chuẩn hóa dữ liệu trả về từ Apify
tests/
  test_channel_audit.py       # Unit tests
```

## Chạy test

```bash
.venv\Scripts\python -m unittest discover -s tests -v
```
