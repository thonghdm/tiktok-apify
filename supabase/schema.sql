-- ============================================================================
-- Giveaway Comment Picker Studio — Supabase Schema, RLS & Public RPC
-- Dán toàn bộ file vào Supabase Dashboard → SQL Editor → New query rồi bấm Run.
-- Có thể chạy lại để cập nhật một project đã cài Studio.
-- ============================================================================

begin;

-- 1. Bảng lưu lịch sử các đợt quay thưởng
create table if not exists public.giveaway_draws (
  id uuid primary key default gen_random_uuid(),
  draw_code text not null unique,                    -- VD: DRAW-20261205-A7K9
  title text not null,                               -- Tên chương trình quay thưởng
  campaign_name text not null default '',            -- Nhãn chiến dịch (lọc blacklist theo chiến dịch)
  source_posts jsonb not null default '[]'::jsonb,   -- [{ platform, url, comment_count }]
  rules_snapshot jsonb not null default '{}'::jsonb, -- Snapshot toàn bộ luật lọc lúc quay
  total_comments integer not null default 0,
  eligible_entries integer not null default 0,
  blacklisted_excluded integer not null default 0,
  is_public boolean not null default true,           -- Cho phép xem qua certificate.html?code=...
  is_dry_run boolean not null default false,         -- true = quay nháp, không đưa vào blacklist
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now()
);

create index if not exists idx_giveaway_draws_created_at
  on public.giveaway_draws(created_at desc);

-- 2. Bảng lưu người trúng chính & người dự phòng của từng đợt
create table if not exists public.giveaway_winners (
  id uuid primary key default gen_random_uuid(),
  draw_id uuid not null references public.giveaway_draws(id) on delete cascade,
  role text not null check (role in ('winner', 'substitute')),
  rank_order integer not null,                       -- Thứ tự #1, #2, #3...
  platform text not null check (platform in ('tiktok', 'facebook', 'manual')),
  user_key text not null,                            -- Định danh duy nhất đã chuẩn hóa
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
  user_key text not null,                            -- Khóa đối chiếu chính (uid: / handle: / fbid: / slug:)
  username text not null default '',
  display_name text not null default '',
  profile_url text not null default '',
  campaign_name text not null default '',
  source_draw_id uuid references public.giveaway_draws(id) on delete set null,
  reason text not null default 'Đã trúng thưởng',
  is_active boolean not null default true,           -- Soft-unban: false khi gỡ khỏi blacklist
  expires_at timestamptz null,                       -- NULL = chặn vĩnh viễn; có giá trị = tự hết hạn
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

-- 3b. Bảng lưu cấu hình API Key nội bộ (Apify Key Pool, Facebook Graph Token...) dạng JSONB
create table if not exists public.studio_secrets (
  id text primary key default 'default' check (id = 'default'),
  config jsonb not null default '{"apify_keys":[],"facebook_graph_token":""}'::jsonb,
  updated_by uuid references auth.users(id),
  updated_at timestamptz not null default now()
);

-- 4. Bật Row Level Security (RLS)
alter table public.giveaway_draws enable row level security;
alter table public.giveaway_winners enable row level security;
alter table public.winner_blacklist enable row level security;
alter table public.studio_secrets enable row level security;

-- Xóa policy cũ nếu chạy lại script
drop policy if exists "auth_full_access_draws" on public.giveaway_draws;
drop policy if exists "auth_full_access_winners" on public.giveaway_winners;
drop policy if exists "auth_full_access_blacklist" on public.winner_blacklist;
drop policy if exists "auth_full_access_secrets" on public.studio_secrets;

-- Chỉ nhân sự đã đăng nhập (authenticated) mới được đọc/ghi dữ liệu quản trị
create policy "auth_full_access_draws" on public.giveaway_draws
  for all to authenticated using (true) with check (true);

create policy "auth_full_access_winners" on public.giveaway_winners
  for all to authenticated using (true) with check (true);

create policy "auth_full_access_blacklist" on public.winner_blacklist
  for all to authenticated using (true) with check (true);

create policy "auth_full_access_secrets" on public.studio_secrets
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
        'avatar_url', w.avatar_url,
        'comment_text', w.comment_text,
        'comment_url', w.comment_url,
        'post_url', w.post_url,
        'status', w.status
      )
      order by case when w.role = 'winner' then 0 else 1 end, w.rank_order
    ),
    '[]'::jsonb
  ) into v_winners
  from public.giveaway_winners w
  where w.draw_id = v_draw.id
    and w.status <> 'disqualified';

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

revoke all on function public.get_public_draw(text) from public;
grant execute on function public.get_public_draw(text) to anon, authenticated;

-- All multi-table mutations are transactions; only authenticated staff can invoke them.
create or replace function public.add_giveaway_blacklist(p_entries jsonb)
returns void language plpgsql security invoker set search_path = public as $$
declare e jsonb;
begin
  if auth.uid() is null then raise exception 'Vui lòng đăng nhập'; end if;
  for e in select value from jsonb_array_elements(p_entries) loop
    if coalesce(e->>'user_key', '') = '' then raise exception 'Thiếu định danh tài khoản'; end if;
    update public.winner_blacklist set is_active = false, unbanned_at = now()
      where platform = e->>'platform' and user_key = e->>'user_key' and is_active and expires_at <= now();
    insert into public.winner_blacklist(platform, user_key, username, display_name, profile_url,
      campaign_name, source_draw_id, reason, expires_at, created_by)
    values(e->>'platform', e->>'user_key', coalesce(e->>'username',''), coalesce(e->>'display_name',''),
      coalesce(e->>'profile_url',''), coalesce(e->>'campaign_name',''), (e->>'source_draw_id')::uuid,
      coalesce(e->>'reason','Đã trúng thưởng'), (e->>'expires_at')::timestamptz, auth.uid())
    on conflict (platform, user_key) where is_active = true do nothing;
  end loop;
end; $$;

-- Private snapshot of the original tickets, including repeated tickets when allowed.
alter table public.giveaway_draws add column if not exists eligible_pool jsonb;

create or replace function public.save_giveaway_draw(p_draw jsonb, p_winners jsonb)
returns uuid language plpgsql security invoker set search_path = public as $$
declare v_draw_id uuid := (p_draw->>'id')::uuid; w jsonb; existing public.giveaway_draws%rowtype;
begin
  if auth.uid() is null then raise exception 'Vui lòng đăng nhập'; end if;
  -- Same client-generated UUID makes retries after a lost response idempotent.
  perform pg_advisory_xact_lock(hashtextextended(v_draw_id::text, 0));
  select * into existing from public.giveaway_draws where id = v_draw_id;
  if found then
    if existing.created_by <> auth.uid() or existing.draw_code <> p_draw->>'draw_code' then
      raise exception 'Kết quả đã tồn tại và không khớp';
    end if;
    return v_draw_id;
  end if;
  insert into public.giveaway_draws(id, draw_code, title, campaign_name, source_posts, rules_snapshot,
    total_comments, eligible_entries, blacklisted_excluded, is_public, is_dry_run, created_by, created_at, eligible_pool)
  values(v_draw_id, p_draw->>'draw_code', p_draw->>'title', coalesce(p_draw->>'campaign_name',''),
    coalesce(p_draw->'source_posts','[]'), coalesce(p_draw->'rules_snapshot','{}'),
    (p_draw->>'total_comments')::integer, (p_draw->>'eligible_entries')::integer,
    (p_draw->>'blacklisted_excluded')::integer, (p_draw->>'is_public')::boolean,
    (p_draw->>'is_dry_run')::boolean, auth.uid(), (p_draw->>'created_at')::timestamptz, p_draw->'eligible_pool');
  for w in select value from jsonb_array_elements(p_winners) loop
    insert into public.giveaway_winners(id, draw_id, role, rank_order, platform, user_key, username,
      display_name, profile_url, avatar_url, comment_text, comment_url, post_url, status, status_note)
    values((w->>'id')::uuid, v_draw_id, w->>'role', (w->>'rank_order')::integer, w->>'platform',
      w->>'user_key', coalesce(w->>'username',''), coalesce(w->>'display_name',''),
      coalesce(w->>'profile_url',''), coalesce(w->>'avatar_url',''), coalesce(w->>'comment_text',''),
      coalesce(w->>'comment_url',''), coalesce(w->>'post_url',''),
      case
        when (p_draw->>'is_dry_run')::boolean then coalesce(w->>'status','pending')
        when w->>'status' = 'disqualified' then 'disqualified'
        else 'pending'
      end,
      case
        when (p_draw->>'is_dry_run')::boolean or w->>'status' = 'disqualified' then coalesce(w->>'status_note','')
        else ''
      end);
  end loop;
  return v_draw_id;
end; $$;

create or replace function public.verify_giveaway_winner(p_winner_id uuid, p_status text,
  p_note text default '', p_expires_at timestamptz default null)
returns void language plpgsql security invoker set search_path = public as $$
declare w public.giveaway_winners%rowtype; d public.giveaway_draws%rowtype;
begin
  if auth.uid() is null then raise exception 'Vui lòng đăng nhập'; end if;
  select * into w from public.giveaway_winners where id = p_winner_id;
  if not found then raise exception 'Không tìm thấy người trúng'; end if;
  select * into d from public.giveaway_draws where id = w.draw_id for update;
  select * into w from public.giveaway_winners where id = p_winner_id for update;
  if p_status <> 'confirmed' or w.role <> 'winner' or w.status = 'disqualified' then
    raise exception 'Chỉ xác nhận được người trúng còn hiệu lực';
  end if;
  update public.giveaway_winners set status = 'confirmed', status_note = p_note, updated_at = now() where id = w.id;
  if not d.is_dry_run then
    perform public.add_giveaway_blacklist(jsonb_build_array(jsonb_build_object(
      'platform', w.platform, 'user_key', w.user_key, 'username', w.username,
      'display_name', w.display_name, 'profile_url', w.profile_url,
      'campaign_name', d.campaign_name, 'source_draw_id', d.id,
      'reason', 'Đã trúng thưởng ' || d.draw_code, 'expires_at', p_expires_at)));
  end if;
end; $$;

create or replace function public.promote_giveaway_substitute(p_draw_id uuid, p_winner_id uuid, p_note text)
returns void language plpgsql security invoker set search_path = public as $$
declare w public.giveaway_winners%rowtype; s public.giveaway_winners%rowtype;
begin
  if auth.uid() is null then raise exception 'Vui lòng đăng nhập'; end if;
  perform 1 from public.giveaway_draws where id = p_draw_id for update;
  select * into w from public.giveaway_winners where id = p_winner_id and draw_id = p_draw_id and role = 'winner' for update;
  if not found then raise exception 'Không tìm thấy người trúng'; end if;
  if w.status = 'disqualified' then return; end if;
  update public.giveaway_winners set status = 'disqualified', status_note = p_note, updated_at = now() where id = w.id;
  update public.winner_blacklist set is_active = false, unbanned_at = now()
    where source_draw_id = p_draw_id and platform = w.platform and user_key = w.user_key and is_active;
  select * into s from public.giveaway_winners where draw_id = p_draw_id and role = 'substitute'
    and status = 'pending' order by rank_order limit 1 for update;
  if found then
    update public.giveaway_winners set role = 'winner', rank_order = w.rank_order,
      status = 'promoted', status_note = 'Đôn từ dự phòng #' || s.rank_order, updated_at = now() where id = s.id;
  end if;
end; $$;

create or replace function public.reroll_giveaway_winner(p_draw_id uuid, p_winner_id uuid, p_note text)
returns uuid language plpgsql security invoker set search_path = public as $$
declare
  d public.giveaway_draws%rowtype;
  old_winner public.giveaway_winners%rowtype;
  ticket jsonb;
  replacement_id uuid;
  bl_mode text;
  bl_days integer;
begin
  if auth.uid() is null then raise exception 'Vui lòng đăng nhập'; end if;

  -- Serialize changes for this draw, including confirmation and other rerolls.
  select * into d from public.giveaway_draws where id = p_draw_id for update;
  if not found then raise exception 'Không tìm thấy đợt quay'; end if;
  select * into old_winner from public.giveaway_winners
    where id = p_winner_id and draw_id = p_draw_id and role = 'winner' for update;
  if not found then raise exception 'Không tìm thấy người trúng'; end if;
  if old_winner.status = 'disqualified' then
    select id into replacement_id from public.giveaway_winners
      where draw_id = p_draw_id and role = 'winner' and rank_order = old_winner.rank_order
        and status <> 'disqualified';
    return replacement_id;
  end if;

  bl_mode := coalesce(d.rules_snapshot->>'blacklist_mode', 'all_active');
  bl_days := greatest(1, coalesce(nullif(d.rules_snapshot->>'blacklist_days', '')::integer, 30));

  select entry into ticket
    from jsonb_array_elements(coalesce(d.eligible_pool, '[]'::jsonb)) as tickets(entry)
    where not exists (
      select 1 from public.giveaway_winners as picked
      where picked.draw_id = p_draw_id and picked.platform = entry->>'platform' and picked.user_key = entry->>'user_key'
    )
    and (
      d.is_dry_run
      or bl_mode = 'off'
      or not exists (
        select 1 from public.winner_blacklist as bl
        where bl.is_active
          and (bl.expires_at is null or bl.expires_at > now())
          and (bl.platform = entry->>'platform' or bl.platform = 'manual' or entry->>'platform' = 'manual')
          and bl.user_key = entry->>'user_key'
          and (
            bl_mode = 'all_active'
            or (bl_mode = 'within_days' and bl.created_at >= now() - make_interval(days => bl_days))
            or (bl_mode = 'same_campaign' and lower(trim(bl.campaign_name)) = lower(trim(d.campaign_name)))
          )
      )
    )
    order by gen_random_uuid() limit 1;

  update public.giveaway_winners set status = 'disqualified', status_note = p_note, updated_at = now()
    where id = old_winner.id;
  update public.winner_blacklist set is_active = false, unbanned_at = now()
    where source_draw_id = p_draw_id and platform = old_winner.platform and user_key = old_winner.user_key and is_active;

  if ticket is not null then
    insert into public.giveaway_winners(draw_id, role, rank_order, platform, user_key, username,
      display_name, profile_url, avatar_url, comment_text, comment_url, post_url, status_note)
    values(p_draw_id, 'winner', old_winner.rank_order, ticket->>'platform', ticket->>'user_key',
      coalesce(ticket->>'username',''), coalesce(ticket->>'display_name',''), coalesce(ticket->>'profile_url',''),
      coalesce(ticket->>'avatar_url',''), coalesce(ticket->>'comment_text',''), coalesce(ticket->>'comment_url',''),
      coalesce(ticket->>'post_url',''), 'Được chọn khi quay lại suất này')
    returning id into replacement_id;
  end if;
  return replacement_id;
end; $$;

revoke all on function public.reroll_giveaway_winner(uuid, uuid, text) from public, anon;
grant execute on function public.reroll_giveaway_winner(uuid, uuid, text) to authenticated;
revoke all on function public.add_giveaway_blacklist(jsonb) from public, anon;
revoke all on function public.save_giveaway_draw(jsonb, jsonb) from public, anon;
revoke all on function public.verify_giveaway_winner(uuid, text, text, timestamptz) from public, anon;
revoke all on function public.promote_giveaway_substitute(uuid, uuid, text) from public, anon;
grant execute on function public.add_giveaway_blacklist(jsonb) to authenticated;
grant execute on function public.save_giveaway_draw(jsonb, jsonb) to authenticated;
grant execute on function public.verify_giveaway_winner(uuid, text, text, timestamptz) to authenticated;
grant execute on function public.promote_giveaway_substitute(uuid, uuid, text) to authenticated;
revoke all on public.giveaway_draws, public.giveaway_winners, public.winner_blacklist, public.studio_secrets from anon;
grant select, insert, update, delete on public.giveaway_draws, public.giveaway_winners, public.winner_blacklist, public.studio_secrets to authenticated;

commit;

select 'Giveaway Studio: đã cài đặt schema' as status;
