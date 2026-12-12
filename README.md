# TikTok & Facebook Interaction Tracker

Ứng dụng web thu thập, tổng hợp và xuất báo cáo chỉ số tương tác từ TikTok, Facebook Posts và Facebook Reels thông qua Apify.

Ứng dụng chạy trên trình duyệt, không cần backend riêng, database hoặc bước build. Việc chạy Actor và lưu trữ dữ liệu trên Apify vẫn sử dụng hạn mức của tài khoản Apify.

**Công nghệ:** HTML · CSS · JavaScript thuần · Apify REST API v2 · ExcelJS 4.4.0.

## Giveaway Studio

Mở `giveaway.html` qua tab **Quay thưởng** trên thanh điều hướng. Studio dùng chung hệ thống đăng nhập Supabase, Kho Key nội bộ và giao diện Đỏ – Trắng đồng bộ với Tracker (không cần bước build).

1. **Bước 1 · Bài viết:** Dán link TikTok / Facebook, chọn bài trực tiếp từ Fanpage (nếu có Facebook Graph Token trong Kho Key), nhập file `.xlsx` / `.csv` hoặc bấm **Thử với dữ liệu mẫu**. TikTok mặc định dùng `meka.im/tiktok-comments-scraper` (nhanh & tiết kiệm, tự dự phòng sang `clockworks/tiktok-comments-scraper`).
2. **Bước 2 · Điều kiện:** Lọc trùng tài khoản, từ khóa, khoảng thời gian, bật/tắt reply (mặc định tắt), loại chủ kênh / thủ công và chọn chế độ Blacklist (*tất cả / trong X ngày / cùng chiến dịch / tắt*).
3. **Bước 3 · Quay thưởng:** Sân khấu quay từng vị trí (#1, #2…) với đếm ngược, âm thanh, pháo hoa, toàn màn hình, tự động quay màn hình làm video bằng chứng (có thể bật/tắt) và quay lại ngay trên sân khấu nếu người trúng không đạt.
4. **Popup kết quả:** Tự động lưu đợt quay thật lên Supabase, đưa người trúng vào Blacklist vĩnh viễn, xuất video bằng chứng, Excel, ảnh kết quả và chia sẻ link chứng nhận công khai (`certificate.html?code=...`).

### Thiết lập Supabase & Kho Key dùng chung

- Chạy toàn bộ `supabase/schema.sql` trong Supabase Dashboard → SQL Editor để tạo 4 bảng (`giveaway_draws`, `giveaway_winners`, `winner_blacklist`, `studio_secrets`), chính sách RLS và các RPC.
- Bật Email/Password, **tắt đăng ký tài khoản công khai** và tạo tài khoản nhân sự trong Supabase Auth. Mọi bảng quản trị đều thu hồi quyền của `anon`; chỉ `authenticated` mới được đọc/ghi.
- Cấu hình `DEFAULT_SUPABASE_URL` và `DEFAULT_SUPABASE_ANON_KEY` (publishable / anon key) trong `giveaway/config.js`. Không dùng `service_role` hoặc `sb_secret_` ở frontend.
- Đăng nhập trên `index.html` hoặc `giveaway.html` để mở **🔑 Kho Key** (bảng quản lý Apify Keys + Facebook Graph Token lưu trên `studio_secrets`). Key chỉ giữ trong bộ nhớ phiên hiện tại (RAM), **không lưu xuống `localStorage`** và tự xóa khi đăng xuất.
- Trang `certificate.html?code=DRAW-...` chỉ gọi RPC `get_public_draw`, không lộ bảng blacklist hay kho key nội bộ.

### File nhập và giới hạn

Hàng đầu tiên là tên cột; ID tài khoản nên lưu dạng **text** trong Excel để không mất chữ số:

```csv
platform,username,display_name,user_key,comment_text,post_url,commented_at,is_reply
tiktok,alice,Alice,uid:123456,Chúc mừng #huiyi @bob,https://www.tiktok.com/@brand/video/123456,2026-12-05T01:00:00Z,false
```

Blacklist dùng các cột `platform`, `user_key` (hoặc `username` / `profile_url`), `display_name`, `campaign_name`, `reason`, `expires_at` (ISO hoặc bỏ trống). File key dùng cột `token`, tùy chọn `provider` (`apify`).

Preview hiển thị tối đa 200 dòng. Engine xử lý toàn bộ bình luận và Supabase lưu riêng phiếu hợp lệ của các đợt mới để quay lại khi cần. Trang chứng nhận chỉ đọc kết quả công khai. Để giữ báo cáo đầy đủ cả bình luận bị loại, hãy xuất Excel trong đợt quay ban đầu.

Actor có thể trả ít bình luận hơn giới hạn yêu cầu; số đếm của Studio phản ánh dữ liệu thực tế đã nhận. Đầu vào đối chiếu với tài liệu chính thức của [TikTok Comments Scraper](https://apify.com/clockworks/tiktok-comments-scraper/input-schema) và [Facebook Comments Scraper](https://apify.com/apify/facebook-comments-scraper/input-schema). Không tự chạy lại yêu cầu tạo Actor khi mất kết nối không rõ đã tạo hay chưa, để tránh phát sinh lượt tính phí trùng; kiểm tra Run ID trong nhật ký / Apify Console.

## Xuất bán lẻ MISA

Mở [Xuất MISA](https://thonghdm.github.io/tiktok-apify/misa-retail/), nhập token HQ có quyền kế toán, chọn tháng và nhấn **Xuất và tải ZIP**. Giữ trang mở đến khi tải xong. Không cần chạy Node.js hay tệp `.cmd`.

Trang GitHub Pages gọi Cloudflare Worker qua HTTPS. Worker xử lý OPTIONS cho `https://thonghdm.github.io` và chuyển Bearer token tới HQ để HQ kiểm tra quyền. Chỉ có GET `ops.acctFranchiseStores` và POST `ops.acctC03Plan`, `ops.acctC03Excel` được chuyển tiếp. Trình duyệt đóng gói nguyên file Excel từ HQ theo cửa hàng và tháng. Địa chỉ API được cấu hình tại `HQ` trong [export.mjs](misa-retail/export.mjs). Nếu Worker lỗi, trang không chuyển sang máy chủ khác.

**Cấu hình cho quản trị viên** — Trong Cloudflare Dashboard, mở Workers & Pages → `misa-proxy` → Edit code, thay toàn bộ mã bằng [misa-proxy.mjs](cloudflare/misa-proxy.mjs) và chọn Deploy. Không ghi log header hoặc nội dung yêu cầu/phản hồi. Kiểm tra [healthz](https://misa-proxy.thongdzpro100.workers.dev/healthz) trả `{"ok":true,"service":"misa-proxy"}`, OPTIONS trả 204 với đúng origin và cho phép Authorization, Content-Type. Sau đó dùng tài khoản có quyền trên Pages để kiểm tra ZIP và Excel. Health check chỉ xác nhận Worker đang chạy.

Nếu HQ trả HTTP 524, công cụ thử lại yêu cầu đó một lần. Nếu vẫn lỗi, công cụ ghi phần đó vào `Ket-qua-xuat.txt` và xử lý phần kế tiếp. Để xuất bù, chọn **Tải lại phần lỗi** và mở báo cáo trong ZIP lần trước.

## Nền tảng hỗ trợ

| Chế độ | Actor mặc định | Dữ liệu đầu vào |
| --- | --- | --- |
| TikTok | `clockworks/tiktok-scraper` | `@username`, username hoặc URL kênh |
| Facebook Posts | `apify/facebook-posts-scraper` | URL hoặc username của Fanpage/Profile công khai |
| Facebook Reels | `apify/facebook-reels-scraper` | URL hoặc username của Fanpage/Profile công khai; tự chuyển sang đường dẫn Reels |

Có thể thay Actor ID trong **Tùy chọn nâng cao**. Actor thay thế cần có cấu trúc đầu vào và đầu ra tương thích với bộ xử lý hiện tại.

## Tính năng chính

- Nhập kênh trực tiếp hoặc từ file `.txt` / `.csv`, tự lọc trùng và lưu nháp theo nền tảng.
- Chọn khoảng ngày đăng bài, số bài tối đa, số kênh mỗi Actor run và số luồng song song.
- Nhập nhiều API key từ file, kiểm tra tính hợp lệ và hạn mức trước khi chạy.
- Loại key cạn, key lỗi hoặc chưa xác định được số dư khỏi danh sách dùng để quét.
- Tự chuyển token khi gặp lỗi API được nhận diện là hết quota hoặc token không hợp lệ.
- Theo dõi tiến độ, nhật ký, trạng thái từng kênh; dừng hoặc chạy lại các kênh lỗi.
- Lọc, tìm kiếm, sắp xếp kết quả và xuất báo cáo Excel.
- Lưu báo cáo gần nhất trên trình duyệt để khôi phục kết quả đã hoàn tất khi tải lại trang.

## Bắt đầu nhanh

### Yêu cầu

- Trình duyệt có hỗ trợ JavaScript và kết nối Internet.
- API token Apify hợp lệ, có quyền chạy Actor đã chọn và còn hạn mức.
- Python 3 để chạy HTTP server local theo hướng dẫn bên dưới.
- Node.js 22 trở lên nếu cần chạy kiểm thử; không bắt buộc để sử dụng giao diện.

### Chạy local

Mở terminal tại thư mục dự án:

```sh
python -m http.server 8080 --bind 127.0.0.1
```

Truy cập **[http://localhost:8080/](http://localhost:8080/)**. Dừng server bằng `Ctrl+C`.

Không cần `npm install`, môi trường Python ảo hoặc cấu hình `.env` cho phiên bản web. Token được nhập từ giao diện; ExcelJS được tải từ CDN khi mở trang.

### Quét dữ liệu

1. Nhập token hoặc chọn **Nhập Excel Key** để nạp file key.
2. Chọn **TikTok**, **Facebook Posts** hoặc **Facebook Reels**.
3. Điền danh sách kênh, mỗi dòng một kênh. Ví dụ với Facebook:

   ```text
   https://www.facebook.com/cnn
   https://www.facebook.com/espn
   https://www.facebook.com/nasa
   ```

4. Chọn ngày bắt đầu và kết thúc theo định dạng `dd/mm/yyyy`.
5. Thiết lập số bài, số kênh mỗi run và số luồng. Có thể bắt đầu với 1 kênh, 1–5 bài và 1 luồng để kiểm tra cấu hình.
6. Bấm **Bắt đầu kiểm tra**. Ứng dụng chờ kiểm tra key và số dư trước khi khởi chạy Actor.
7. Khi hoàn tất, chọn **Tải báo cáo Excel (.xlsx)**. Nếu có kênh lỗi, có thể dùng **Chạy lại kênh lỗi**.

## Nhập và quản lý API key

### File mẫu

Chọn **Nhập Excel Key → Tải file mẫu**, điền token thật rồi chọn **Chọn file để nhập**.

| Cột | Nội dung |
| --- | --- |
| `provider` | Chọn `apify` hoặc `scrappa` từ danh sách thả xuống trong file mẫu |
| `token` | API key của nhà cung cấp tương ứng |
| `ghi_chu` | Tên dễ nhận biết cho key; không bắt buộc |

Dropdown `provider` chặn giá trị ngoài danh sách trong Excel. Thay token mẫu bằng token thật và xóa các dòng không sử dụng trước khi nhập.

Giao diện hỗ trợ file key `.xlsx`, `.csv`, `.txt` và `.env`. Với CSV, nên dùng cùng cấu trúc cột như file Excel mẫu. Ví dụ minh họa, không chứa token dùng được:

```csv
provider,token,ghi_chu
apify,<TOKEN_CHINH>,Tài khoản chính
apify,<TOKEN_DU_PHONG>,Tài khoản dự phòng
```

**Scrappa hiện chỉ được nhập và lưu trong danh sách, chưa được dùng để thu thập dữ liệu.**

### Upload thay thế dữ liệu cũ

Mỗi file key mới hợp lệ sẽ **thay toàn bộ danh sách key hiện tại**, không cộng dồn:

- Token đang chọn được đổi thành Apify key đầu tiên trong file mới; nếu không có Apify key thì ô token được xóa.
- Số dư cũ được xóa khỏi giao diện và danh sách mới được kiểm tra lại.
- Key trùng trong file được loại bỏ; dữ liệu đã lưu được cập nhật theo tùy chọn lưu token.
- Kết quả kiểm tra bất đồng bộ của file cũ không ghi đè file mới.

File không đọc được hoặc không có key hợp lệ sẽ báo lỗi và giữ danh sách hiện tại.

Quy tắc thay thế áp dụng cho **file API key**. File danh sách kênh `.txt` / `.csv` vẫn bổ sung vào danh sách hiện có và lọc trùng. Upload key không xóa báo cáo quét trước đó.

### Kiểm tra số dư

**Xem tất cả key** mở popup hiển thị tên, token đã che một phần, trạng thái và mức sử dụng. Bấm **Kiểm tra tất cả key** hoặc thanh số dư để cập nhật lại.

| Trạng thái | Cách xử lý |
| --- | --- |
| Còn hạn mức | Được đưa vào danh sách key có thể chạy |
| Hết hạn mức | Không được chọn cho lượt quét mới |
| Token lỗi | Không được chọn cho lượt quét mới |
| Chưa xác định số dư | Không coi là khả dụng; cần kiểm tra lại |
| Đang đọc file/kiểm tra | Nút bắt đầu bị khóa cho đến khi hoàn tất |

Phần tổng phân biệt **Còn khả dụng** và **Đã dùng tất cả**. Số dư khả dụng cộng riêng phần còn dùng được của từng key, không bù trừ khoản vượt hạn mức.

Ví dụ: tài khoản A đã dùng `$7 / $5`, tài khoản B đã dùng `$0 / $5`. Số dư còn dùng được là **$5**, không phải `$10 − $7 = $3`.

Quota thuộc **tài khoản Apify**, không phải mỗi chuỗi token có ngân sách độc lập. Nên dùng một token cho mỗi tài khoản: phần tổng hiện cộng theo key và có thể đếm lặp nếu nhiều token thuộc cùng tài khoản. Tham khảo [API tokens](https://docs.apify.com/integrations/api) và [giới hạn tài khoản](https://docs.apify.com/api/v2/users-me-limits-put).

### Tự chuyển token

Khi gặp lỗi API được nhận diện là hết quota hoặc token không hợp lệ, hệ thống thử lại **batch hiện tại** bằng key tiếp theo. Các batch đã hoàn tất vẫn được giữ trong cùng báo cáo; tiến độ không bắt đầu lại từ 0.

Chuyển token không di chuyển một Actor đang chạy sang tài khoản khác và không bảo đảm tiếp tục đúng tại bài viết đang xử lý dở của Actor đó.

## Cấu hình lượt quét

| Thiết lập | Phạm vi | Mặc định |
| --- | --- | --- |
| Danh sách kênh | Tối đa 100 kênh/page mỗi lượt | — |
| Số bài tối đa / kênh | 1–200 | 50 |
| Gom kênh / Run | 1–10 | 5 |
| Luồng song song | 1–5 | 2 |
| Giới hạn RAM / Run | Mặc định Actor, 1024, 2048 hoặc 4096 MB | Mặc định Actor |

Số bài là giới hạn yêu cầu gửi cho Actor, không bảo đảm mỗi kênh có đủ bài trong khoảng ngày đã chọn. Cảnh báo **Chạm trần** cho biết có thể còn bài chưa được lấy.

Gom nhiều kênh giúp giảm số lượt khởi chạy Actor. Các luồng dùng chung token pool và có thể sử dụng cùng một key; ứng dụng không tự chia đều công việc cho các tài khoản.

Ứng dụng thử lại lỗi tạm thời như lỗi mạng, HTTP `429`, `5xx` và một số giới hạn RAM/concurrency. Run kết thúc với `FAILED`, `TIMED-OUT` hoặc `ABORTED` không được tự khởi chạy lại toàn bộ; dùng chức năng chạy lại kênh lỗi để chủ động xử lý.

## Báo cáo và chi phí

### Báo cáo Excel

| Sheet | Nội dung |
| --- | --- |
| `Tong Hop Kenh` | Trạng thái, số bài, tổng chỉ số tương tác, số liệu trung bình, bài nổi bật và dòng tổng hợp |
| `Chi Tiet Posts` | Kênh/page, ngày đăng, thời điểm kiểm tra, nội dung, chỉ số từng bài và liên kết gốc |

TikTok hỗ trợ Views, Likes, Comments, Shares và Saves theo dữ liệu Actor trả về. Facebook không công khai Saves; bài ảnh/chữ có thể không có Views. Ô thiếu dữ liệu không nên được hiểu là chắc chắn có giá trị bằng 0.

Ngày đăng dùng định dạng `dd/mm/yyyy`. Thời điểm kiểm tra là thời điểm lấy số liệu; các chỉ số có thể thay đổi giữa hai lượt quét.

### Chi phí Apify

Chi phí lượt quét được tổng hợp theo **Actor run ID** trên tất cả key đã sử dụng, bao gồm run ở token dự phòng. Cập nhật cùng một run không làm chi phí bị cộng lặp. Khi chạy lại kênh lỗi, log chỉ tính các run mới của lần chạy lại.

Chi phí hiển thị là **tạm tính theo dữ liệu run**, chưa gồm phí lưu trữ và các khoản chưa được Apify cập nhật. Nếu run chưa trả số liệu đầy đủ, ứng dụng ghi rõ đang chờ cập nhật, không kết luận chi phí bằng 0.

Ứng dụng chưa đặt trần chi phí cho từng Actor run. Hạn mức có thể cập nhật trễ, đặc biệt khi nhiều run khởi chạy đồng thời. Đối chiếu chi phí và quota cuối cùng trong Apify Console.

## Lưu trữ và API token

Trình duyệt gửi token trực tiếp đến `https://api.apify.com`; dự án không có backend trung gian tiếp nhận token.

- Bật **Lưu token trên trình duyệt này** để lưu token và danh sách key vào `localStorage`. Ứng dụng không mã hóa dữ liệu lưu tại đây.
- Tắt tùy chọn để xóa thông tin token đã lưu; token đang nhập vẫn tồn tại trong phiên.
- Kênh nháp, nền tảng đã chọn và báo cáo gần nhất được lưu cục bộ. Lịch sử đầy đủ của các lượt chỉ tồn tại trong phiên.
- Tải lại trang khôi phục kết quả đã lưu nhưng không tự nối lại Actor đang chạy hoặc lấy lại dữ liệu từng phần từ run đã lỗi.
- Frontend không tự đọc `.env`. Không commit hoặc đưa file chứa token thật lên hosting.
- Chỉ thu thập dữ liệu công khai mà bạn có quyền truy cập và sử dụng.

## Kiểm thử

Chạy từ thư mục dự án:

```sh
node --test
```

| Bộ test | Phạm vi |
| --- | --- |
| `key-import-replace.test.cjs` | Upload thay thế, lưu token, xử lý upload chồng nhau, chờ kiểm tra key và log chi phí |
| `token-pool.test.cjs` | Loại key không khả dụng, chuyển token giữa lượt quét, bảo toàn dữ liệu A/B, không trùng bài, lọc token mẫu |
| `usage-summary.test.cjs` | Cộng số dư khả dụng và xử lý tài khoản vượt quota hoặc chưa có dữ liệu số dư |

Test dùng dữ liệu và phản hồi API giả lập, không gọi Apify và không tiêu hao quota thật. Chúng không thay thế kiểm thử giao diện hoặc xác nhận mọi tình huống với Actor thực tế.

## Triển khai GitHub Pages

1. Đưa phiên bản web lên repository GitHub.
2. Vào **Settings → Pages → Build and deployment**.
3. Chọn **Deploy from a branch**, nhánh chứa phiên bản muốn xuất bản và thư mục **`/ (root)`**.
4. Lưu cấu hình và mở URL GitHub Pages cung cấp sau khi triển khai hoàn tất.

Giữ `index.html`, `styles.css`, `app.js`, `apify-client.js`, `excel-export.js` và `.nojekyll` tại thư mục xuất bản. Không cần build hoặc cài package để triển khai.

Xem [hướng dẫn cấu hình nguồn xuất bản của GitHub Pages](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site). Hosting tĩnh không thay thế chi phí sử dụng Apify.

## Cấu trúc dự án

```text
.
├── index.html            # Cấu trúc giao diện và các popup
├── styles.css            # Giao diện và responsive layout
├── app.js                # Trạng thái, nhập file, điều khiển lượt quét
├── apify-client.js       # REST client, adapter nền tảng, retry, token pool
├── excel-export.js       # Xuất báo cáo, đọc file key, tạo file mẫu
├── tests/                # Kiểm thử tự động, không gọi API thật
├── .nojekyll             # Phục vụ file tĩnh trên GitHub Pages
└── README.md
```

## Xử lý sự cố

| Hiện tượng | Kiểm tra |
| --- | --- |
| Không có key khả dụng | Token, hạn mức, kết nối mạng và kết quả kiểm tra số dư |
| Không có bài trong kết quả | Trang có công khai không, khoảng ngày, số bài tối đa và trạng thái Actor |
| Lỗi RAM hoặc quá nhiều run đồng thời | Giảm số luồng; kiểm tra giới hạn tài khoản và RAM Actor |
| Excel không đọc/xuất được | Kết nối CDN ExcelJS; dùng `.xlsx` thay vì `.xls` cũ |
| Chi phí/số dư chưa cập nhật | Kiểm tra lại sau khi Apify cập nhật; đối chiếu run trong Apify Console |
| Giao diện có kết quả phiên trước | Báo cáo gần nhất được khôi phục tự động; upload key chỉ thay danh sách key |
