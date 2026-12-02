# TikTok & Facebook Interaction Tracker (GitHub Pages — Static Edition)

Phiên bản **100% HTML / CSS / JavaScript thuần**, chạy trực tiếp trên **GitHub Pages** hoàn toàn miễn phí — không cần backend server.

* **Live URL (sau khi bật GitHub Pages):** https://thonghdm.github.io/tiktok-apify/
* **Nhánh Python FastAPI local:** xem nhánh `main`.

## Tính năng

- Hỗ trợ **3 chế độ nền tảng** chung 1 `APIFY_TOKEN`:
  - **TikTok** (`clockworks/tiktok-scraper`): nhập `@username`, `username`, hoặc link `tiktok.com/@username`.
  - **Facebook Posts** (`apify/facebook-posts-scraper`): nhập link Fanpage/Profile công khai (vd: `https://www.facebook.com/huiyitea.t001`, `profile.php?id=...`, hoặc username).
  - **Facebook Reels** (`apify/facebook-reels-scraper`): tự trỏ sang tab `/reels/` của Fanpage công khai để lấy Views, Likes, Comments, Shares.
- Hỗ trợ nhập từ file `.txt` / `.csv`, tự lọc trùng và lưu nháp riêng theo từng nền tảng.
- Chọn khoảng thời gian đăng bài theo định dạng **`dd/mm/yyyy`** (`7 ngày`, `2 tuần`, `4 tuần`, `30 ngày`, `Tháng này`, gõ tay hoặc chọn lịch).
- Gọi trực tiếp **Apify REST API v2** từ trình duyệt: hỗ trợ **gom nhiều kênh/run (batch 1–10)** để tiết kiệm chi phí & RAM, chạy song song `1–5` luồng, **tự động thử lại (retry + backoff)** khi gặp lỗi mạng / giới hạn RAM / `429`, nút **Chạy lại kênh lỗi**, tự lưu kết quả tạm và cảnh báo khi đóng tab giữa chừng.
- **Bảo mật token:** `APIFY_TOKEN` do người dùng tự nhập (có nút mở thẳng trang lấy key trên Apify Console), chỉ lưu cục bộ trên `localStorage` của trình duyệt (tùy chọn) và gửi trực tiếp tới `https://api.apify.com` — không đi qua server trung gian nào.
- Xuất báo cáo **Excel (`.xlsx`)** ngay trên trình duyệt bằng **ExcelJS** gồm 2 sheet:
  - `Tong Hop Kenh`: thống kê từng kênh/Page + dòng `TỔNG CỘNG` dùng công thức Excel (`SUM`, `MAX`, `IF`).
  - `Chi Tiet Posts`: danh sách chi tiết bài đăng kèm ngày đăng (`dd/mm/yyyy`), thời điểm kiểm tra, Views / Likes / Comments / Shares / Saves / Tổng tương tác và link gốc.

## Cách bật GitHub Pages (1 lần duy nhất)

1. Vào repo trên GitHub: **Settings → Pages**.
2. Ở mục **Build and deployment → Source**, chọn **Deploy from a branch**.
3. Chọn Branch **`gh-pages`** và thư mục **`/ (root)`** → bấm **Save**.
4. Chờ ~30–60 giây rồi truy cập **https://thonghdm.github.io/tiktok-apify/**.
