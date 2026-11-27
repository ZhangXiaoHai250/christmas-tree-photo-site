# 朋友共享（Supabase）配置

这个站点可以保持纯静态，同时让朋友之间互相看到新上传的照片和弹幕。做法是用 Supabase 的 **公开 anon key + Row Level Security（RLS）**：

- 前端只放 `anon public` key。它本来就是给浏览器公开使用的，不是秘密。
- 数据库规则限制 anon **只能新增和读取**，不能修改或删除别人的内容。
- 照片存在 Supabase Storage 的公开桶 `visitor-photos` 里；弹幕存在 `public.danmaku` 表。
- **绝对不要**把 `service_role` key 填到前端；它能绕过所有权限规则。

## 1. 创建项目

打开 <https://supabase.com> 注册并新建一个免费项目，等它初始化完成。

## 2. 在 SQL Editor 里执行下面整段 SQL

Supabase 控制台 → **SQL Editor** → 粘贴 → Run。可以重复执行，不会重复建表。

```sql
-- ========== 共享弹幕 ==========
create table if not exists public.danmaku (
  id uuid primary key default gen_random_uuid(),
  client_id text not null unique,
  text text not null check (char_length(text) between 1 and 40),
  name text not null default '' check (char_length(name) <= 16),
  created_at timestamptz not null default now()
);
alter table public.danmaku enable row level security;
grant usage on schema public to anon;
grant select, insert on public.danmaku to anon;

drop policy if exists "danmaku read" on public.danmaku;
create policy "danmaku read" on public.danmaku
  for select to anon using (true);

drop policy if exists "danmaku insert" on public.danmaku;
create policy "danmaku insert" on public.danmaku
  for insert to anon
  with check (
    char_length(text) between 1 and 40
    and char_length(name) <= 16
  );

-- ========== 访客照片元数据 ==========
create table if not exists public.visitor_photos (
  id uuid primary key default gen_random_uuid(),
  client_id text not null unique,
  path text not null unique check (path like 'visitor/%'),
  name text not null default '' check (char_length(name) <= 16),
  text text not null default '' check (char_length(text) <= 40),
  size bigint not null check (size > 0 and size <= 2097152),
  width integer not null default 0,
  height integer not null default 0,
  created_at timestamptz not null default now()
);
alter table public.visitor_photos enable row level security;
grant select, insert on public.visitor_photos to anon;

drop policy if exists "visitor photos read" on public.visitor_photos;
create policy "visitor photos read" on public.visitor_photos
  for select to anon using (true);

drop policy if exists "visitor photos insert" on public.visitor_photos;
create policy "visitor photos insert" on public.visitor_photos
  for insert to anon
  with check (
    path like 'visitor/%'
    and size > 0 and size <= 2097152
    and char_length(name) <= 16
    and char_length(text) <= 40
  );

-- 可选：以后用 secret key 做后台管理 / 清理时才需要；纯前端共享不需要。
-- 这段可以单独在 SQL Editor 再跑一次。
grant usage on schema public to service_role;
grant select, insert, update, delete on public.danmaku to service_role;
grant select, insert, update, delete on public.visitor_photos to service_role;

-- ========== Storage 桶 ==========
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'visitor-photos',
  'visitor-photos',
  true,
  2097152,
  array['image/jpeg', 'image/png', 'image/webp']
)
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

-- ========== Storage 权限 ==========
-- 公开读；anon 只能往 visitor/ 上传；不开放 update / delete
drop policy if exists "visitor photos public read" on storage.objects;
create policy "visitor photos public read" on storage.objects
  for select to anon
  using (bucket_id = 'visitor-photos');

drop policy if exists "visitor photos upload" on storage.objects;
create policy "visitor photos upload" on storage.objects
  for insert to anon
  with check (
    bucket_id = 'visitor-photos'
    and (storage.foldername(name))[1] = 'visitor'
  );
```

执行完可以在 **Table Editor** 看到 `danmaku`、`visitor_photos`，在 **Storage** 看到 `visitor-photos`。

## 3. 把 URL 和 key 填进 `js/config.js`

Supabase 控制台 → 左下角 **Settings（齿轮）→ API Keys**：

- **Project URL**：项目主页 / Data API 页显示的 `https://xxxx.supabase.co`（末尾不要带 `/rest/v1/`）
- **Publishable key**（新版，`sb_publishable_…`）：前端用这个
- 旧项目也可能只有 **anon public**（`eyJ…`）：同样可用
- **不要**复制 secret key / `service_role`

> 新版控制台没有单独的 **Settings → API** 页了；key 在 **Settings → API Keys**，URL 在 Data API 页。

然后编辑 [js/config.js](js/config.js)：

```js
supabase: {
  enabled: true,
  url: 'https://abcdefgh.supabase.co',
  anonKey: 'sb_publishable_...', // 新版 Publishable key；旧项目填 anon public（eyJ…）
  danmakuTable: 'danmaku',
  photosTable: 'visitor_photos',
  bucket: 'visitor-photos',
  photoFolder: 'visitor',
  maxDanmaku: 300,
  maxPhotos: 500,
},
```

字段名虽然叫 `anonKey`，但**新版 publishable key 也可以直接填这里**；代码会按 key 的格式自动决定要不要带 `Authorization` 头。

保存后刷新页面即可。**改的是源码里的 `js/config.js`，部署前要重新生成 deploy / zip**。

## 4. 验证

1. 本机 `start.bat` 打开站点，发一条弹幕；Supabase → Table Editor → `danmaku` 应出现一行。
2. 上传一张照片；Storage → `visitor-photos/visitor/` 应出现文件，`visitor_photos` 表应出现一行。
3. 用另一台设备 / 浏览器打开部署站，应该能看到朋友新发的内容。
4. Table Editor / Storage 里可以直接删除不当内容；anon 前端没有删除权限。

## 注意事项

- **Publishable / anon key 是公开的**，这不是漏洞；安全边界是 RLS / Storage policy。不要换成 secret key / `service_role`。
- 目前没有服务端限流：拿到链接的人可以新增内容（但改不了、删不了）。朋友小范围使用足够；链接别公开传播。
- 免费额度有限（Storage / 数据库 / 流量），照片已经压到 ≤2MB，按朋友使用量通常够。可在 Supabase 控制台看用量。
- 照片桶是公开读的：知道 URL 的人可以看照片。朋友之间共享没问题，但不要上传敏感照片。
- Supabase 免费项目长时间没有请求可能会被暂停；在控制台点 **Restore** 即可，数据不会丢。
- 如果以后想改成“先审核再显示”，可以在 `visitor_photos` / `danmaku` 加一个 `approved` 字段，把读策略改成 `approved = true`，再在后台审核。
