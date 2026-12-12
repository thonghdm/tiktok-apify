# Kế Hoạch Triển Khai: Giveaway Comment Picker Studio (Giống Simpliers + Blacklist Supabase)

> [!IMPORTANT]
> Tài liệu này được viết theo chuẩn **AI-ready specification**: mọi cấu trúc file, schema SQL, RLS policy, data contract, thuật toán, giao diện và checklist kiểm thử đều được đặc tả rõ ràng để bất kỳ AI hoặc lập trình viên nào đọc vào đều có thể triển khai chính xác mà không cần suy đoán.

---

## Trạng thái triển khai — 2026-12-05

- Đã có các module, giao diện Studio 4 bước, trang chứng nhận, import/export và SQL transaction cho lưu / xác nhận / đôn dự phòng.
- Đã kiểm tra `node --test`: 40/40 test pass. Browser local: nhập dữ liệu mẫu → lọc → quay thử → loại / đôn dự phòng → tải lại vẫn giữ trạng thái; trang chứng nhận xử lý thiếu mã.
- Chưa kiểm chứng trên Supabase thật (schema/RLS/Auth/public RPC), chưa gọi Actor trả phí và chưa push/deploy. Kiểm tra tự động tải PNG/Excel trong trình duyệt tích hợp bị timeout; cần kiểm tra download thực tế trên Chrome/Edge.
- Lựa chọn triển khai: Blacklist chỉ ghi khi xác nhận; không bật Auto-blacklist. Thao tác nhiều bảng dùng RPC transaction, UUID cố định chống lưu trùng khi retry. Preview giới hạn 200 dòng, dữ liệu đầy đủ vẫn dùng để quay / export.
- Bản nháp giữ bình luận tại trình duyệt; database chỉ lưu kết quả và luật theo schema. Báo cáo tải lại từ lịch sử không thể khôi phục bình luận đầy đủ nếu không còn bản nháp / file báo cáo ban đầu.

## 1. Mục Tiêu & Nguyên Tắc Kiến Trúc

### 1.1 Mục tiêu

Xây dựng ứng dụng **Quay thưởng từ bình luận (Giveaway Studio)** hoạt động giống [Simpliers](https://simpliers.com/en) cho **TikTok** và **Facebook (Post / Reel / Video)**, kết hợp **Supabase** để:

- Lưu lịch sử các đợt quay thưởng minh bạch (có **Draw Code** & trang chứng nhận công khai).
- Quản lý **Blacklist người đã trúng thưởng** tập trung trên DB để tự động loại ở các đợt quay sau.
- Tái sử dụng hạ tầng **Apify REST API v2** (token pool, kiểm tra số dư, tự chuyển key) đã có trong dự án.

### 1.2 Nguyên tắc bắt buộc (Constraints)

1. **Tách hoàn toàn giao diện khỏi trang cũ:**
   - KHÔNG nhồi nhét tính năng quay thưởng vào `index.html`, `app.js` hay `styles.css`.
   - Xây dựng trang riêng `giveaway.html` + `giveaway.css` với phong cách **Giveaway Studio** tách biệt, và trang chứng nhận công khai `certificate.html`.
   - Trên `index.html` chỉ thêm **1 nút/link chuyển trang** ở thanh `topbar` dẫn sang `./giveaway.html` (và ngược lại).
2. **Giữ nguyên chuẩn GitHub Pages (Zero-Build):**
   - HTML5 / CSS3 / Vanilla JS thuần, không dùng bundler (`webpack`/`vite`), không cần `npm install` để deploy.
   - Thư viện ngoài tải qua CDN (`@supabase/supabase-js@2`, `exceljs@4.4.0`).
3. **Chuẩn hóa Module để chạy Unit Test với `node --test`:**
   - Mọi module JS xử lý logic (`giveaway-engine.js`, `comments-client.js`, ...) phải viết theo mẫu UMD/IIFE giống [apify-client.js](file:///d:/HUIYI/tiktok-apify-automation/apify-client.js#L1419-L1425): gắn vào `window.Giveaway*` trên trình duyệt và `module.exports` trên Node.js.
4. **An toàn bảo mật trên Frontend tĩnh:**
   - Chỉ nhúng `SUPABASE_URL` và `SUPABASE_ANON_KEY` (khóa công khai) ở frontend.
   - Mọi thao tác ghi/sửa/xóa DB và đọc bảng `winner_blacklist` **bắt buộc** phải qua **Supabase Auth + Row Level Security (RLS)**.
   - Trang chứng nhận công khai `certificate.html` chỉ đọc dữ liệu qua 1 PostgreSQL RPC (`SECURITY DEFINER`) trả về đúng các trường công khai, **tuyệt đối không lộ bảng blacklist hay thông tin nhân sự**.

---

## 2. Kiến Trúc Tổng Thể & Cấu Trúc Thư Mục

### 2.1 Sơ đồ luồng hệ thống

```mermaid
flowchart LR
    User["Nhân sự quay thưởng"] --> UI["giveaway.html\n(GitHub Pages)"]
    Viewer["Khách xem kết quả"] --> Cert["certificate.html?code=...\n(GitHub Pages)"]

    UI -->|"Lấy bình luận\n(dùng chung Key Pool)"| Apify["Apify REST API v2\n(TikTok / FB Comments Actors)"]
    UI -->|"Auth + CRUD Draws,\nWinners, Blacklist"| Supa["Supabase\n(Auth + PostgreSQL + RLS)"]
    Cert -->|"RPC get_public_draw\n(Read-only)"| Supa
    UI -->|"Xuất PNG 9:16 / 1:1"| Canvas["HTML5 Canvas\n(Client-side)"]
    UI -->|"Xuất .xlsx 3 sheets"| Excel["ExcelJS 4.4.0\n(Client-side)"]
```

### 2.2 Cấu trúc file dự kiến

```text
tiktok-apify-automation/
├── index.html                        # [SỬA NHẸ] Thêm nút điều hướng sang ./giveaway.html
├── giveaway.html                     # [MỚI] Trang chính Giveaway Studio (tách biệt hoàn toàn)
├── certificate.html                  # [MỚI] Trang chứng nhận kết quả công khai (?code=DRAW-XXXX)
├── giveaway.css                      # [MỚI] Stylesheet riêng cho Giveaway Studio & Certificate
├── giveaway/
│   ├── config.js                     # [MỚI] Cấu hình Supabase URL/AnonKey + hằng số mặc định
│   ├── supabase-client.js            # [MỚI] Auth + CRUD Draws, Winners, Blacklist + Public RPC
│   ├── comments-client.js            # [MỚI] Gọi Apify lấy bình luận TikTok/FB + chuẩn hóa schema
│   ├── giveaway-engine.js            # [MỚI] Pure logic: lọc luật, đối chiếu blacklist, quay CSPRNG, đôn dự phòng
│   ├── certificate-renderer.js       # [MỚI] Vẽ ảnh chứng nhận PNG (9:16 Story & 1:1 Post) bằng Canvas
│   ├── giveaway-export.js            # [MỚI] Xuất Excel 3 sheets & đọc file comment/blacklist .xlsx/.csv
│   ├── giveaway-app.js               # [MỚI] Controller UI của giveaway.html (Wizard 4 bước + Stage + Tabs)
│   └── certificate-app.js            # [MỚI] Controller UI của certificate.html
├── tests/
│   ├── giveaway-engine.test.cjs      # [MỚI] Unit test bộ lọc, blacklist, CSPRNG, đôn dự phòng
│   └── comments-client.test.cjs      # [MỚI] Unit test parse URL bài viết, normalize comment TikTok/FB
└── supabase/
    └── schema.sql                    # [MỚI] File SQL tạo bảng, index, RLS và RPC cho Supabase
```

### 2.3 Tái sử dụng từ codebase hiện tại

`giveaway.html` sẽ load `./apify-client.js` để tái sử dụng trực tiếp từ `window.TikTokApify`:

- `createApifyTokenPool` — tự động xoay vòng token khi hết quota.
- `verifyApifyToken` & `fetchApifyLimits` — kiểm tra token và hạn mức.
- `isTokenExhaustedError`, `isRetryableError` — cơ chế retry & phát hiện cạn quota.
- Đọc chung `localStorage` keys: `tiktok_tracker_apify_token` và `tiktok_tracker_key_pool` để người dùng đã nhập key ở `index.html` sang `giveaway.html` là dùng được ngay (vẫn có nút nhập/đổi key ngay trên `giveaway.html`).

---

## 3. Thiết Kế Database Supabase (`supabase/schema.sql`)

### 3.1 Sơ đồ quan hệ dữ liệu (ER Diagram)

```mermaid
erDiagram
    giveaway_draws ||--o{ giveaway_winners : "has"
    giveaway_draws ||--o{ winner_blacklist : "originates"

    giveaway_draws {
        uuid id PK
        text draw_code UK
        text title
        text campaign_name
        jsonb source_posts
        jsonb rules_snapshot
        int total_comments
        int eligible_entries
        int blacklisted_excluded
        boolean is_public
        boolean is_dry_run
        uuid created_by
        timestamptz created_at
    }

    giveaway_winners {
        uuid id PK
        uuid draw_id FK
        text role
        int rank_order
        text platform
        text user_key
        text username
        text display_name
        text profile_url
        text avatar_url
        text comment_text
        text comment_url
        text post_url
        text status
        text status_note
        timestamptz created_at
        timestamptz updated_at
    }

    winner_blacklist {
        uuid id PK
        text platform
        text user_key
        text username
        text display_name
        text profile_url
        text campaign_name
        uuid source_draw_id FK
        text reason
        boolean is_active
        timestamptz expires_at
        uuid created_by
        timestamptz created_at
        timestamptz unbanned_at
    }
```

### 3.2 Script SQL hoàn chỉnh (`supabase/schema.sql`)

AI hoặc người dùng chỉ cần chạy toàn bộ file này trong **Supabase Dashboard → SQL Editor**:

```sql
-- 1. Bảng lưu lịch sử các đợt quay thưởng
create table if not exists public.giveaway_draws (
  id uuid primary key default gen_random_uuid(),
  draw_code text not null unique,              -- VD: DRAW-20261205-A7K9
  title text not null,                         -- Tên chương trình quay thưởng
  campaign_name text not null default '',      -- Nhãn chiến dịch (phục vụ lọc blacklist theo chiến dịch)
  source_posts jsonb not null default '[]'::jsonb,   -- [{ platform, url, comment_count }]
  rules_snapshot jsonb not null default '{}'::jsonb, -- Snapshot toàn bộ luật lọc lúc quay
  total_comments integer not null default 0,
  eligible_entries integer not null default 0,
  blacklisted_excluded integer not null default 0,
  is_public boolean not null default true,     -- Cho phép xem qua certificate.html?code=...
  is_dry_run boolean not null default false,   -- true = quay nháp, không đưa vào blacklist
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now()
);

-- 2. Bảng lưu người trúng chính & người dự phòng của từng đợt
create table if not exists public.giveaway_winners (
  id uuid primary key default gen_random_uuid(),
  draw_id uuid not null references public.giveaway_draws(id) on delete cascade,
  role text not null check (role in ('winner', 'substitute')),
  rank_order integer not null,                 -- Thứ tự #1, #2, #3...
  platform text not null check (platform in ('tiktok', 'facebook', 'manual')),
  user_key text not null,                      -- Định danh duy nhất đã chuẩn hóa
  username text not null default '',
  display_name text not null default '',
  profile_url text not null default '',
  avatar_url text not null default '',
  comment_text text not null default '',
  comment_url text not null default '',
  post_url text not null default '',
  status text not null default 'pending'
    check (status in ('pending', 'confirmed', 'disqualified', 'promoted')),
  status_note text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_giveaway_winners_draw_id
  on public.giveaway_winners(draw_id, role, rank_order);

-- 3. Bảng Blacklist người đã trúng thưởng
create table if not exists public.winner_blacklist (
  id uuid primary key default gen_random_uuid(),
  platform text not null check (platform in ('tiktok', 'facebook', 'manual')),
  user_key text not null,                      -- Khóa đối chiếu chính (vd: uid:123 hoặc handle:abc)
  username text not null default '',
  display_name text not null default '',
  profile_url text not null default '',
  campaign_name text not null default '',
  source_draw_id uuid references public.giveaway_draws(id) on delete set null,
  reason text not null default 'Đã trúng thưởng',
  is_active boolean not null default true,     -- Soft-unban: false khi gỡ khỏi blacklist
  expires_at timestamptz null,                 -- NULL = chặn vĩnh viễn; có giá trị = tự hết hạn
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  unbanned_at timestamptz null
);

-- Tránh tạo trùng 2 bản ghi active cho cùng 1 người trên cùng 1 nền tảng
create unique index if not exists uq_active_blacklist_user
  on public.winner_blacklist(platform, user_key)
  where is_active = true;

create index if not exists idx_blacklist_active_lookup
  on public.winner_blacklist(is_active, platform, expires_at);

-- 4. Bật Row Level Security (RLS)
alter table public.giveaway_draws enable row level security;
alter table public.giveaway_winners enable row level security;
alter table public.winner_blacklist enable row level security;

-- Chỉ nhân sự đã đăng nhập (authenticated) mới được đọc/ghi dữ liệu quản trị
create policy "auth_full_access_draws" on public.giveaway_draws
  for all to authenticated using (true) with check (true);

create policy "auth_full_access_winners" on public.giveaway_winners
  for all to authenticated using (true) with check (true);

create policy "auth_full_access_blacklist" on public.winner_blacklist
  for all to authenticated using (true) with check (true);

-- 5. RPC công khai cho trang certificate.html (KHÔNG lộ bảng blacklist hay user nội bộ)
create or replace function public.get_public_draw(p_draw_code text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_draw public.giveaway_draws%rowtype;
  v_winners jsonb;
begin
  select * into v_draw
  from public.giveaway_draws
  where draw_code = upper(trim(p_draw_code))
    and is_public = true
    and is_dry_run = false
  limit 1;

  if not found then
    return null;
  end if;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'role', w.role,
        'rank_order', w.rank_order,
        'platform', w.platform,
        'username', w.username,
        'display_name', w.display_name,
        'profile_url', w.profile_url,
        'comment_text', w.comment_text,
        'post_url', w.post_url,
        'status', w.status
      )
      order by case when w.role = 'winner' then 0 else 1 end, w.rank_order
    ),
    '[]'::jsonb
  ) into v_winners
  from public.giveaway_winners w
  where w.draw_id = v_draw.id;

  return jsonb_build_object(
    'draw_code', v_draw.draw_code,
    'title', v_draw.title,
    'campaign_name', v_draw.campaign_name,
    'source_posts', v_draw.source_posts,
    'rules_snapshot', v_draw.rules_snapshot,
    'total_comments', v_draw.total_comments,
    'eligible_entries', v_draw.eligible_entries,
    'blacklisted_excluded', v_draw.blacklisted_excluded,
    'created_at', v_draw.created_at,
    'winners', v_winners
  );
end;
$$;

grant execute on function public.get_public_draw(text) to anon, authenticated;
```

### 3.3 Hướng dẫn thiết lập Supabase (1 lần duy nhất)

1. Tạo project miễn phí tại [supabase.com](https://supabase.com).
2. Vào **SQL Editor**, dán toàn bộ `supabase/schema.sql` và bấm **Run**.
3. Vào **Authentication → Providers → Email**: bật Email/Password.
4. Vào **Authentication → Settings**: **tắt "Allow new users to sign up"** để người lạ không tự đăng ký được; Admin tự tạo tài khoản cho nhân sự trong **Authentication → Users → Add user**.
5. Lấy **Project URL** và **anon public key** ở **Settings → API**, điền vào `giveaway/config.js` (hoặc nhập trực tiếp trong modal Cấu hình Supabase trên `giveaway.html`).

---

## 4. Đặc Tả Dữ Liệu & Thuật Toán Lõi (Data Contracts)

### 4.1 Chuẩn hóa định danh người dùng (`user_key`) — Rất quan trọng cho Blacklist

Để tránh trùng tên hoặc người dùng đổi tên hiển thị lách luật, `buildUserKey(raw)` phải tuân thủ thứ tự ưu tiên:

- **TikTok:**
  1. Nếu có `uid` / `authorId`: `uid:<id>`
  2. Nếu có `uniqueId` (`@username`): `handle:<lowercase_without_at>`
  3. Fallback: `name:<normalized_display_name>`
- **Facebook:**
  1. Nếu có `profileId` / `authorId`: `fbid:<id>`
  2. Nếu có `profileUrl` dạng `facebook.com/<slug>` hoặc `profile.php?id=<id>`: trích `<id>` thành `fbid:<id>` hoặc `<slug>` thành `slug:<lowercase_slug>`
  3. Fallback: `name:<normalized_display_name>`
- **Đối chiếu Blacklist thông minh:** Khi kiểm tra 1 comment có nằm trong blacklist không, đối chiếu theo `user_key` trước, và kiểm tra thêm `username` (nếu không rỗng) hoặc `profile_url` (đã chuẩn hóa bỏ query tracking `?fbclid=...`) để tăng độ chính xác.

### 4.2 Schema `NormalizedComment`

Mọi nguồn (TikTok Apify, Facebook Apify, Excel/CSV import) đều phải map về object chuẩn sau:

```js
{
  id: "string",              // ID bình luận (hoặc hash nội dung + user + thời gian)
  platform: "tiktok" | "facebook" | "manual",
  post_url: "string",        // Link bài viết chứa bình luận
  user_key: "string",        // Định danh duy nhất dùng cho lọc trùng & blacklist
  username: "string",        // @handle hoặc slug (không có @ ở đầu)
  display_name: "string",    // Tên hiển thị
  profile_url: "string",     // Link mở nhanh profile để kiểm tra tay
  avatar_url: "string",      // Link ảnh đại diện (có thể rỗng)
  comment_text: "string",    // Nội dung bình luận
  comment_url: "string",     // Link trực tiếp tới bình luận (nếu có)
  commented_at: "ISO-8601 | null", // Thời gian bình luận
  likes_count: 0,
  mentions_count: 0,         // Số lượng @tag phát hiện được
  is_reply: false,           // Là reply hay bình luận gốc
  raw_source: "apify" | "file"
}
```

### 4.3 Schema `DrawRules` (Bộ luật giống Simpliers)

```js
{
  winner_count: 1,                  // Số người trúng chính (1..50)
  substitute_count: 2,              // Số người dự phòng (0..50)
  dedupe_by_user: true,             // true = mỗi user tối đa 1 phiếu hợp lệ
  dedupe_strategy: "first",         // "first" (bình luận sớm nhất) | "latest"
  include_replies: false,           // Có tính bình luận trả lời (reply) hay không
  required_keywords: [],            // Mảng từ khóa/hashtag bắt buộc (vd: ["#huiyi", "chuc mung"])
  keyword_match_mode: "any",        // "any" (chứa ít nhất 1) | "all" (chứa tất cả)
  ignore_accents: true,             // Bỏ dấu tiếng Việt & không phân biệt hoa thường khi so từ khóa
  min_tags: 0,                      // Số @tag bạn bè tối thiểu (0 = không yêu cầu)
  date_from: null,                  // ISO timestamp bắt đầu (tùy chọn)
  date_to: null,                    // ISO timestamp chốt sổ (tùy chọn)
  exclude_hosts: [],                // Danh sách user_key/username chủ kênh cần loại
  manual_excluded_keys: [],         // Danh sách user_key loại thủ công trước khi quay
  blacklist_mode: "all_active",     // "off" | "all_active" | "within_days" | "same_campaign"
  blacklist_days: 30,               // Dùng khi blacklist_mode === "within_days"
  campaign_name: ""                 // Dùng khi blacklist_mode === "same_campaign"
}
```

### 4.4 Thuật toán chọn ngẫu nhiên chuẩn mật mã (`pickRandomWinners`)

- **KHÔNG dùng `Math.random()`.**
- Dùng `crypto.getRandomValues(new Uint32Array(1))` với **rejection sampling** (loại bỏ modulo bias) để cài đặt **Fisher-Yates shuffle** trên mảng phiếu hợp lệ `eligible`.
- Bảo đảm **1 người không bao giờ vừa là Winner vừa là Substitute** (ngay cả khi `dedupe_by_user = false`, khi một `user_key` đã được rút trúng thì loại các phiếu còn lại của cùng `user_key` khỏi pool rút tiếp theo).
- Sinh `draw_code` duy nhất dạng `DRAW-YYYYMMDD-XXXX` (4 ký tự chữ hoa/số từ tập không gây nhầm lẫn `ABCDEFGHJKLMNPQRSTUVWXYZ23456789`).

### 4.5 Logic Đôn Người Dự Phòng (`disqualifyAndPromote`)

- Khi nhân sự kiểm tra profile của Winner `#k` và bấm **"Loại & Đôn dự phòng"**:
  1. Đổi `status` của Winner `#k` thành `'disqualified'` (ghi kèm lý do, ví dụ: `"Chưa follow page"`).
  2. Lấy người dự phòng đầu tiên đang có `status === 'pending'` (theo `rank_order` tăng dần).
  3. Đổi người dự phòng đó thành `role = 'winner'`, `rank_order = k`, `status = 'promoted'`.
  4. Cập nhật lên Supabase; **chỉ khi bấm "Xác nhận trúng giải" (hoặc chế độ Auto-blacklist khi không phải quay nháp)** mới ghi vào `winner_blacklist`. Nếu người bị loại trước đó đã lỡ bị đưa vào blacklist thì tự động gỡ (`is_active = false`).

---

## 5. Thiết Kế Giao Diện Trang Mới (`giveaway.html` & `certificate.html`)

### 5.1 Phong cách thị giác (Tách biệt hoàn toàn khỏi `index.html`)

- Trang cũ `index.html` là dashboard phân tích số liệu dạng bảng (tông xanh đậm kỹ thuật).
- Trang mới `giveaway.html` mang phong cách **Giveaway Studio** hiện đại, giàu năng lượng (tông nền tối sâu phối điểm nhấn tím/vàng kim hoặc sáng sạch kiểu Simpliers, dùng biến CSS riêng tiền tố `--gw-*` trong `giveaway.css`), bố cục tập trung vào **trải nghiệm trình chiếu & livestream**.

### 5.2 Thanh điều hướng (Topbar) của `giveaway.html`

- Bên trái: Logo **Giveaway Studio** + nút quay về **`← Tracker Tương Tác`** (`./index.html`).
- Ở giữa (3 Tab chính):
  1. **Quay thưởng (Studio)**
  2. **Blacklist (`<số lượng đang chặn>`)**
  3. **Lịch sử đợt quay**
- Bên phải:
  - Badge trạng thái **Apify Key Pool** (bấm để mở modal quản lý/nhập key — đồng bộ với `localStorage` của `index.html`).
  - Badge trạng thái **Supabase Auth** (`Đăng nhập` / email nhân sự + nút `Đăng xuất` + nút `Cài đặt Supabase`).

### 5.3 Chi tiết Tab 1 — Giveaway Studio (Wizard 4 bước giống Simpliers)

#### Bước 1: Nguồn bình luận (Import Comments)

- Ô nhập tên chương trình (`title`), tên chiến dịch (`campaign_name`), công tắc **Chế độ Quay thử (Dry Run — không lưu Blacklist)**.
- Textarea dán **1 hoặc nhiều link bài viết** (tự động nhận diện `tiktok.com` vs `facebook.com`, hiện badge nền tảng cho từng link).
- Cấu hình nhanh: Số bình luận tối đa mỗi bài (mặc định `500`), Có lấy bình luận trả lời (replies) hay không, Actor ID nâng cao.
- Nút **`Lấy bình luận từ Apify`** (có thanh tiến độ, nhật ký trực tiếp, chi phí tạm tính, nút dừng).
- Nút phụ **`Nhập bình luận từ Excel/CSV`** (phòng trường hợp đã có file bình luận sẵn).
- Thẻ thống kê sau khi tải: Tổng bài viết · Tổng bình luận thô · Số tài khoản duy nhất.

#### Bước 2: Luật lọc & Kiểm tra Blacklist (Rules & Preview)

- Chia 2 cột:
  - **Cột trái (Cấu hình luật):**
    - Số người trúng chính (`Winners`) & Số người dự phòng (`Substitutes`).
    - Toggle: Mỗi người chỉ tính 1 phiếu (chống spam).
    - Ô nhập từ khóa / hashtag bắt buộc + chế độ khớp (`Chứa 1 trong các từ` / `Chứa tất cả`) + bỏ dấu tiếng Việt.
    - Số `@tag` tối thiểu.
    - Khung thời gian bình luận (Từ ngày/giờ → Đến ngày/giờ).
    - **Khối Blacklist Supabase:** Chọn chế độ (`Chặn tất cả đang active` / `Chặn người trúng trong X ngày` / `Chỉ chặn cùng chiến dịch` / `Tắt`) + nút `Đồng bộ lại Blacklist`.
    - Danh sách loại thủ công (tài khoản chủ page hoặc tài khoản spam).
  - **Cột phải (Live Preview tức thời):**
    - Cập nhật ngay lập tức khi đổi luật (không cần gọi lại Apify):
      - **Hợp lệ để quay:** `X` phiếu (`Y` người).
      - **Bị loại do Blacklist:** `A` người (bấm để xem danh sách ai bị chặn & lý do).
      - **Bị loại do trùng / thiếu từ khóa / thiếu tag / quá giờ:** `B` bình luận.
    - Bảng xem nhanh danh sách hợp lệ có ô tìm kiếm + nút loại thủ công từng dòng.

#### Bước 3: Sân khấu quay thưởng (Live Draw Stage)

- Nút **`Chế độ Toàn màn hình (Livestream)`** để ẩn thanh công cụ phụ, chỉ giữ sân khấu quay đẹp mắt.
- Cài đặt thời lượng đếm ngược (`3s`, `5s`, `10s`).
- Nút lớn **`BẮT ĐẦU QUAY THƯỞNG`**.
- **Hiệu ứng trình chiếu:**
  1. Đếm ngược lớn ở giữa màn hình (`3 → 2 → 1`).
  2. Hiệu ứng slot-machine / cuộn nhanh tên các tài khoản hợp lệ.
  3. Hiệu ứng pháo giấy (CSS/Canvas confetti nhẹ) khi công bố lần lượt từng **Người trúng chính (#1, #2...)** và danh sách **Người dự phòng**.
  4. Hiện rõ tên, `@username`, nội dung bình luận gốc và nguồn bài viết.

#### Bước 4: Xác nhận, Blacklist & Chứng nhận (Verify & Share)

- Danh sách **Người trúng chính** với các nút hành động trên từng thẻ:
  - `Mở Profile ↗` (để nhân sự kiểm tra tay điều kiện follow/like).
  - `Xác nhận & Lưu Blacklist` (đổi trạng thái `confirmed` và ghi vào `winner_blacklist` trên Supabase; có cấu hình thời hạn chặn: vĩnh viễn / 30 ngày / 90 ngày).
  - `Loại & Đôn dự phòng` (đổi thành `disqualified` và tự động đôn Substitute tiếp theo lên thay).
- Thanh công cụ xuất kết quả:
  - **`Sao chép link chứng nhận công khai`** (`https://<domain>/certificate.html?code=DRAW-...`).
  - **`Tải ảnh Story (9:16)`** và **`Tải ảnh Bài đăng (1:1)`** (PNG nét cao 1080px).
  - **`Xuất báo cáo Excel (.xlsx)`** gồm 3 sheet: `Ket Qua Quay`, `Binh Luan Hop Le`, `Bi Loai & Blacklist`.

### 5.4 Chi tiết Tab 2 — Quản lý Blacklist

- Thanh tìm kiếm theo tên, `@username`, `user_key`, chiến dịch.
- Bộ lọc: Nền tảng (`Tất cả` / `TikTok` / `Facebook`) · Trạng thái (`Đang chặn` / `Hết hạn` / `Đã gỡ`).
- Bảng danh sách: Tài khoản · Nền tảng · Chiến dịch / Đợt trúng · Ngày thêm · Hạn chặn · Lý do · Thao tác (`Gỡ chặn` / `Gia hạn`).
- Nút **`+ Thêm thủ công vào Blacklist`** và **`Xuất / Nhập Excel Blacklist`**.

### 5.5 Chi tiết Tab 3 — Lịch sử đợt quay

- Danh sách các đợt đã lưu trên Supabase (lọc theo tên sự kiện, chiến dịch, có ẩn/hiện các lượt quay nháp).
- Bấm vào từng đợt để xem lại chi tiết Winners/Substitutes, tiếp tục xác nhận/đôn dự phòng, tải lại ảnh chứng nhận hoặc copy link `certificate.html?code=...`.

### 5.6 Trang Chứng nhận Công khai (`certificate.html`)

- Không yêu cầu đăng nhập. Đọc tham số `?code=DRAW-...` từ URL.
- Gọi RPC `get_public_draw(code)` từ Supabase.
- Hiển thị trang chứng nhận tối giản, trang trọng kiểu Simpliers:
  - Dấu xác thực **"Kết quả quay thưởng đã được ghi nhận"** + `Draw Code` + Thời điểm quay.
  - Thống kê minh bạch: Tổng bình luận · Hợp lệ · Loại do Blacklist · Tóm tắt luật lọc.
  - Danh sách **Người trúng thưởng** & **Người dự phòng** kèm trích dẫn bình luận.
  - Link bài viết gốc.
  - Nếu mã không tồn tại hoặc đợt quay để chế độ riêng tư → hiển thị trạng thái không tìm thấy rõ ràng.

---

## 6. Lộ Trình Triển Khai Từng Bước (Step-by-Step Execution Plan)

### Phase 0: Chuẩn bị Supabase & Cấu hình nền

- [x] Tạo `supabase/schema.sql` với đầy đủ 3 bảng, indexes, RLS policies và RPC `get_public_draw`.
- [x] Tạo `giveaway/config.js` lưu cấu hình mặc định (hỗ trợ override từ `localStorage` qua modal cài đặt trên UI để dễ đổi project Supabase mà không sửa code).
- [ ] **Kiểm chứng:** Chạy `supabase/schema.sql` trên Supabase không lỗi; test đăng nhập 1 tài khoản nhân sự và kiểm tra anonymous không đọc trực tiếp được bảng `winner_blacklist`.

### Phase 1: Xây dựng Core Engine & Unit Tests (`giveaway-engine.js`)

- [x] Implement `giveaway/giveaway-engine.js` (UMD/IIFE) gồm các hàm thuần:
  - `normalizeText(str, ignoreAccents)`
  - `buildUserKey(platform, rawUser)`
  - `countMentions(text, rawMentions)`
  - `isUserBlacklisted(comment, blacklistRecords, rules, nowDate)`
  - `filterComments(comments, blacklistRecords, rules, nowDate)` → trả về `{ eligible, rejected, stats }`
  - `pickRandomWinners(eligible, winnerCount, substituteCount, rngFn)` (dùng `crypto.getRandomValues` rejection sampling)
  - `disqualifyAndPromote(outcome, winnerIndex, reason)`
  - `generateDrawCode(date, rngFn)`
- [x] Viết `tests/giveaway-engine.test.cjs` phủ đủ các case:
  - Lọc trùng user (`first` vs `latest`), giữ 1 người không trúng 2 giải.
  - Lọc từ khóa tiếng Việt có dấu/không dấu, chế độ `any` và `all`.
  - Lọc `min_tags`, khung thời gian, loại reply, loại chủ kênh.
  - Lọc Blacklist: vĩnh viễn, hết hạn (`expires_at < now`), theo số ngày (`within_days`), theo chiến dịch (`same_campaign`), đã gỡ (`is_active = false`).
  - Đôn người dự phòng chính xác khi loại người trúng chính; xử lý khi hết người dự phòng.
  - Không lặp vô hạn khi `eligible.length < winnerCount + substituteCount`.
- [x] **Kiểm chứng:** Chạy `node --test` pass 100% (bao gồm cả 3 bộ test cũ của dự án).

### Phase 2: Xây dựng Comments Scraper Adapter (`comments-client.js`)

- [x] Implement `giveaway/comments-client.js` (UMD/IIFE):
  - `detectPostPlatform(url)` — nhận diện TikTok video/photo URL và Facebook post/reel/video/permalink URL.
  - `buildCommentsRunInput(platform, postUrls, options)` cho `clockworks/tiktok-comments-scraper` và `apify/facebook-comments-scraper`.
  - `normalizeTikTokComment(item, fallbackPostUrl)` và `normalizeFacebookComment(item, fallbackPostUrl)` → trả về đúng schema `NormalizedComment`.
  - `fetchPostComments({ postUrls, tokenPool, maxCommentsPerPost, includeReplies, actorOverrides, onProgress, signal })` — tái sử dụng `window.TikTokApify.createApifyTokenPool`, retry lỗi tạm thời, gom chi phí theo `runId`.
- [x] Viết `tests/comments-client.test.cjs` test parse URL, chuẩn hóa payload mẫu từ TikTok & Facebook Actor, và mock luồng chuyển token khi hết quota.
- [x] **Kiểm chứng:** Chạy `node --test` pass 100%.

### Phase 3: Xây dựng Supabase Service (`supabase-client.js`)

- [x] Implement `giveaway/supabase-client.js` bọc `@supabase/supabase-js@2`:
  - Khởi tạo client từ `config.js` hoặc `localStorage`.
  - Auth: `signInWithPassword`, `signOut`, `getSession`, `onAuthStateChange`.
  - Blacklist: `fetchBlacklist()`, `addToBlacklist(entries)`, `unbanBlacklistEntry(id)`, `updateBlacklistExpiry(id, expiresAt)`.
  - Draws & Winners: `saveDrawOutcome(drawPayload, winnersPayload)`, `fetchDrawHistory(filters)`, `fetchDrawDetail(drawId)`, `updateWinnerStatus(winnerId, status, note)`, `promoteSubstituteInDb(drawId, disqualifiedWinnerId, substituteId, note)`.
  - Public: `fetchPublicDrawByCode(drawCode)` gọi RPC `get_public_draw`.
- [x] Xử lý lỗi rõ ràng bằng tiếng Việt (chưa đăng nhập, mất mạng, trùng blacklist, cấu hình Supabase sai).

### Phase 4: Xây dựng Giao diện mới (`giveaway.html`, `giveaway.css`, `giveaway-app.js`)

- [x] Thêm nút điều hướng `🎁 Quay thưởng` vào topbar của [index.html](file:///d:/HUIYI/tiktok-apify-automation/index.html#L27-L42) (không thay đổi bất kỳ logic nào của `app.js`).
- [x] Xây dựng `giveaway.html` và `giveaway.css` với layout Studio riêng biệt, responsive trên desktop/tablet, hỗ trợ Fullscreen Stage Mode.
- [x] Xây dựng `giveaway/giveaway-app.js`:
  - Kết nối đồng bộ Apify Key Pool từ `localStorage` + modal nhập key Excel.
  - Modal đăng nhập Supabase + cài đặt URL/AnonKey.
  - Wizard 4 bước mượt mà: Import → Filter Live Preview → Stage Countdown & Slot Animation → Verify & Blacklist.
  - Tab Quản lý Blacklist (tìm kiếm, lọc, thêm tay, gỡ chặn, xuất/nhập Excel).
  - Tab Lịch sử đợt quay.

### Phase 5: Chứng nhận ảnh, Trang Công Khai & Xuất Excel

- [x] Implement `giveaway/certificate-renderer.js`:
  - Vẽ canvas `1080x1920` (Story 9:16) và `1080x1080` (Post 1:1) hỗ trợ tốt font tiếng Việt, tự động xuống dòng cho bình luận dài, xuất file `.png`.
- [x] Implement `certificate.html` + `giveaway/certificate-app.js`:
  - Đọc `?code=`, gọi `fetchPublicDrawByCode`, render chứng nhận công khai + nút tải ảnh chứng nhận.
- [x] Implement `giveaway/giveaway-export.js`:
  - Xuất báo cáo Excel 3 sheets (`Ket Qua Quay`, `Binh Luan Hop Le`, `Bi Loai & Blacklist`) bằng ExcelJS.
  - Đọc file `.xlsx`/`.csv` để nhập bình luận thủ công hoặc nhập hàng loạt Blacklist.

### Phase 6: Kiểm thử tổng thể & Triển khai GitHub Pages

- [x] Chạy toàn bộ `node --test` đảm bảo 0 lỗi ở cả module cũ và module mới.
- [ ] Test local bằng `python -m http.server 8080 --bind 127.0.0.1`:
  - Kiểm tra trang cũ `index.html` hoạt động nguyên vẹn.
  - Kiểm tra luồng quay thử (Dry Run) trên `giveaway.html` không ghi Blacklist.
  - Kiểm tra luồng quay thật: lấy comment → lọc Blacklist → quay hiệu ứng → loại Winner #1 & đôn Substitute #1 → xác nhận lưu Blacklist → quay lần 2 xác nhận người vừa trúng bị tự động loại.
  - Kiểm tra mở `certificate.html?code=...` ở cửa sổ ẩn danh (chưa đăng nhập) xem được kết quả nhưng không truy cập được bảng Blacklist.
- [x] Cập nhật `README.md` bổ sung mục hướng dẫn sử dụng Giveaway Studio & thiết lập Supabase.
- [ ] Push lên GitHub Pages và xác minh đường dẫn tương đối (`./giveaway.html`, `./certificate.html`) chạy đúng trên subpath `/<repo-name>/`.

---

## 7. Các Edge Cases Bắt Buộc Phải Xử Lý

| Tình huống                                     | Cách xử lý chuẩn                                                                                                                                                                           |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Quay nháp / test giao diện                     | Bật toggle **Quay thử (Dry Run)**: vẫn chạy đủ hiệu ứng nhưng không ghi vào `winner_blacklist` và đánh dấu `is_dry_run = true`.                                                            |
| Số người hợp lệ < `winners + substitutes`      | Tự động giới hạn số lượng rút theo số người duy nhất hiện có và hiển thị cảnh báo rõ ràng trước khi bấm quay.                                                                              |
| Người trúng bị loại sau khi kiểm tra profile   | Bấm **Loại & Đôn dự phòng**; nếu người đó đã lỡ lưu vào blacklist thì tự động gỡ (`is_active = false`), không chặn oan họ ở lần sau.                                                       |
| Mất mạng khi đang lưu Supabase sau lúc quay    | Giữ nguyên kết quả trong state/localStorage và hiển thị nút **Thử lưu lại lên Supabase** để không mất kết quả đã livestream.                                                               |
| Nhiều nhân sự cùng thêm 1 người vào Blacklist  | Index `uq_active_blacklist_user` ở PostgreSQL chống trùng; client dùng `upsert` / bắt lỗi conflict để báo nhẹ nhàng.                                                                       |
| Deploy trên GitHub Pages có subpath (`/repo/`) | Mọi đường dẫn nội bộ và link chứng nhận phải dùng đường dẫn tương đối (`new URL('certificate.html?code=...', window.location.href)`), **không** dùng `/certificate.html` có dấu `/` ở đầu. |
