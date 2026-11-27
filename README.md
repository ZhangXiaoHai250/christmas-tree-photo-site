# Merry Christmas · 粒子圣诞树

一棵由着色器粒子点亮的圣诞树。照片绕着树缓慢旋转，点击任意一张，它会从环绕中飞出来摊开在屏幕中央。

> **开源模板说明**：本仓库是脱敏后的可复用模板。`js/config.js` 中的云端配置（UOS bucketId / appId / Supabase 地址与 key）已全部置空，`photos/` 与 `photos.json` 为空模板，不包含任何个人照片与数据。上手请看 [使用手册.md](使用手册.md)，配置云端共享请看 [SUPABASE_SETUP.md](SUPABASE_SETUP.md)。
>
> UOS 凭据请复制 `tools/uos.config.example.json` 为 `tools/uos.config.json` 再填入你自己的值——它含密钥，已被 `.gitignore` 排除，绝不要提交或外发。

- 纯静态站点：HTML + CSS + 原生 ES Module + Three.js（已内置 `vendor/three.module.js`，无构建步骤、无 npm 依赖）
- 照片存在 UOS CDN 上：`admin.html` 后台整册编辑、前台「上传照片」直接追加，都写进同一个相册
- 桌面端 / 移动端自适应：粒子数量、卡片半径、卡片尺寸按视口与指针类型自动调节
- 照片在浏览器里先压缩（≤2MB / 1600px / JPEG），再由本机 Node 写进 UOS，密钥不出本机
- 背景音乐与音效全部是免费授权素材（Pixabay / CC0），共 1.6MB，首次交互后才加载，详见 `audio/CREDITS.md`
- 烟花为 3D 粒子：6 种形状（爱心 / 五角星 / 圆环 / 球形 / 垂柳 / 双层菊），点击空白处即放
- 顶部弹幕：一句祝福会不规则地飘过页面上方；发送链路和照片上传一致（本机 Node 写 UOS，没通道就退回本机）
- 场景泛光：树灯、星星、照片与烟花外面罩了一层柔光，主画面本身仍然保持清晰

## 目录结构

```
index.html          页面骨架（标题、HUD、上传弹窗、弹幕弹窗、查看器、照片墙）
admin.html          照片后台（管理 photos.json 与 photos/，见下文）
css/style.css       全部样式与响应式规则
css/admin.css       照片后台样式
js/config.js        站点与上传策略配置（唯一需要改的地方）
js/scene.js         粒子树 / 雪花 / 星芒 / 锥体体积光 / 泛光 / 相机控制
js/cards.js         照片卡片环（相纸贴图、billboard、投影取矩形）
js/viewer.js        卡片展开与"飞回"动画
js/grid.js          照片墙（按顺序平铺）
js/admin.js         照片后台逻辑（排序 / 文案 / 加删图 / 保存）
js/uploader.js      选图、校验、压缩
js/danmaku.js       顶部弹幕：读清单 / 发送 / 不规则漂浮
js/supabase.js      朋友共享：Supabase REST + Storage（公开 publishable / anon key + RLS）
js/store.js         IndexedDB 照片持久化 + 弹幕本机副本 + 配额计数
js/photo-cache.js   照片本地缓存（Cache Storage + 清单指纹）
js/audio.js         背景音乐循环 + 音效播放（音量/声像/无缝循环）
js/fireworks.js     3D 粒子烟花（6 种形状 + 升空拖尾 + 音频同步）
audio/              音乐与音效素材（Pixabay / CC0）+ CREDITS.md
js/main.js          装配与交互
SUPABASE_SETUP.md   朋友共享的建表 / Storage / RLS 配置说明
danmaku.json        弹幕清单的本地兜底（云端读不到时用它）
photos/             本地不留照片副本（只有 raw/ 里那些没上线的原始大图）
tools/serve.mjs     零依赖静态服务器 + /api 本机接口（status / state / append / danmaku / save / visitor-*）
tools/publish.mjs   相册与弹幕实现：读桶里清单 / 写整张相册 / 追加弹幕（后台与 CLI 共用）
tools/supabase-admin.mjs  访客内容管理：本机用 service_role key 改 / 删 Supabase 上的访客照片与弹幕
tools/publish.bat   命令行发布入口（需要你自己在本地放 photos/ 与 photos.json）
tools/uos.config.json  UOS 凭据（含密钥，已在 .gitignore 排除）
tools/supabase.config.json  Supabase 管理凭据（含 service_role key，已在 .gitignore 排除）
tools/uas.exe       UOS CDN 官方 CLI
vendor/three.module.js
```

## 本地预览

**双击 `start.bat` 即可**。它会先起服务器，等端口真的监听起来再打开浏览器，然后把地址打印在窗口里；
那个黑窗口别关，关掉网站就打不开了。

命令行方式：

```bash
node tools/serve.mjs 5173 --open
```

三个必须知道的细节：

- **`start.bat` 会自己找 Node**。Node 经常不在系统 PATH 里（比如只随某个应用分发），所以脚本按
  `Program Files\nodejs` → `%LOCALAPPDATA%\Programs\nodejs` → `%APPDATA%\npm` → 内置的便携版 →
  `where node` 的顺序逐个探测，用找到的第一个。找不到时会停住并提示安装。
- **`start.bat` 只能写纯 ASCII + CRLF**。cmd.exe 按 OEM 代码页解析批处理，中文会被拆成乱码当命令执行；
  行尾不是 CRLF 时标签与 `goto` 也会失效。所有中文输出都由 `serve.mjs` 打印。
- 端口被占用会自动往后顺延（5174、5175…）；站点已在运行时再次双击只把浏览器指过去，不起第二个实例。

必须通过 HTTP 打开：项目使用 ES Module 与 import map，`file://` 协议会被浏览器拦截。
直接双击 `index.html` 时会看到一段说明页，而不是一直转圈。

## 网站上的「上传照片」

前台的上传**直接写进 UOS 相册**，所以传完就是所有人的照片，前端张数永远等于后台张数。
配置了 Supabase 后，部署站的上传会写进 Supabase 共享相册，朋友之间也能互相看到；
没有配置 Supabase 时才退回本机。

链路：浏览器压缩 → `POST /api/append` → 服务端以「当前线上清单」为底合并追加 →
`entries copy` 上传图片 + 重写 `photos.json`。用的是合并而不是整份覆盖，所以别人同时改的顺序不会被冲掉。

文件名自动生成：原名的 slug + 5 位时间戳，例如 `cozy-living-room-firepla-wewe60.jpg`，不会撞名。

**部署到纯静态托管时**：如果配置了 Supabase（见 [SUPABASE_SETUP.md](SUPABASE_SETUP.md)），
上传会写进 Supabase 的共享相册，所有朋友都能看到；如果没有配置，才会退回 IndexedDB，
只有这个浏览器能看到。这时弹窗里的说明会改成「当前是线上浏览模式，没有写入相册的通道」，
不再承诺「所有人都能看到」。

本机启动时会读一次 `/api/status` 的版本号（`v`）。版本太低或接口不存在，
本机上会提示「本机服务是旧版本，关掉黑窗口重新双击 start.bat」；
部署站不再探测这个接口（非回环地址直接按静态模式处理），不会产生无谓的 404。
改了 `tools/` 下的代码之后，记得重启那个黑窗口，Node 不会热加载。

在 `js/config.js` 的 `upload` 段改限制，改完即时生效：

| 配置 | 默认值 | 含义 |
| --- | --- | --- |
| `maxFilesPerBatch` | 9 | 一次能选几张（只是为了浏览器不卡，不是配额） |
| `maxBatchesPerUser` | 不限 | 上传次数 |
| `maxPhotosPerUser` | 不限 | 累计张数 |
| `maxFileMB` | 8 | 单张原始文件上限 |
| `maxOutputMB` | 2 | 压缩后单张硬上限 |
| `maxDimension` | 1600 | 压缩后最长边 |
| `quality` | 0.82 | 初始 JPEG 质量 |

上传次数和累计张数都不设限，**树上能挂多少也不设限**：卡片环会按数量自己长大。

| 张数 | 轨道 | 表现 |
| --- | --- | --- |
| ≤ 8 | 上下两圈 | 围着树，不挤在树干下部 |
| 9–30 | 三圈（原来的构图） | 半径 5.35 / 4.3 / 3.25 |
| 31–70 | 四圈 | 沿树高铺开，圈高 1.95→6.6 |
| ≥ 71 | 五圈 | 圈高 1.8→6.8，铺满整棵树 |

每一圈的半径不是写死的：`半径 = max(设计半径, 该圈张数 × 卡宽 / 2π)`，
排不下就自动往外扩；`ring.orbitRadius` 报给 `world.setOrbitRadius()`，相机跟着后退，
让最外圈刚好落在画面边缘——所以照片越多，卡片就一圈圈往外顶，直到把屏幕铺满。
超过 45 张时单张还会线性缩到 0.78 倍（少糊成一片，也给树留出轮廓）。

`maxCards`（默认 200）只是**极端保护**，不是「最多挂几张」：它挡的是「一次塞进几百张」把显存撑爆，
正常相册碰不到；真要放开就调大，代价是低配设备会卡。
照片墙与计数始终是相册全量，不会因为渲染而丢掉条目。

**本机照片以相册为准**：加载时会把 IndexedDB 里那些**没进相册**的照片直接删掉
（早先「只存本机」留下的），免得出现「后台 8 张、前端 9 张」。清理前会核对当前线上清单，
相册读不到时不会动手。唯一例外是上传失败打了 `pending` 标记的——那些留着，等下次发布。

重复的也会处理：相册里已有的图，如果本机还留着一份，展示时自动隐藏。
判断依据是「宽高比例相同」并且「字节数相同或 8×8 灰度指纹差距 ≤ 4」，
所以同一张图重新压一遍也能认出来。

## 顶部弹幕

页面顶部会不规则地飘过一句句祝福。**发送链路和照片上传完全一致**：

```
浏览器（压缩？不用，就是一行字）
  → POST /api/danmaku
  → 本机 Node（tools/serve.mjs + tools/publish.mjs，密钥不出本机）
  → uas entries download / copy danmaku.json
  → UOS CDN
```

前台启动时**先读 CDN 上的 `danmaku.json`**，读不到（断网 / 还没发布过）才回落到本地同名文件；
配置了 Supabase 后会再合并 Supabase 的 `danmaku` 表。发送失败则退回本机 IndexedDB，
弹幕仍会飘起来，但只在这台设备上。

- **位置**：只在标题下方到屏幕约一半之间出现，高度、水平位置、漂移方向、速度、字号、色调都随机，
  不是固定轨道排队，所以看起来是「集中在顶部、不规则地冒出来」
- **朋友共享**：配置 Supabase 后，部署站发的弹幕写进 Supabase，所有朋友都能看到；
  没有配置时才退回本机，弹窗会改成「这条弹幕只会飘在你这台设备上」
- **默认氛围**：云端弹幕少于 6 条时，会混入 `js/config.js` 里 `danmaku.seeds` 的默认祝福；
  真实弹幕多起来之后只飘真实弹幕
- **限制**：单条 ≤ 40 字，署名 ≤ 16 字，同一浏览器 12 秒一条；云端只保留最近 300 条
  （`CONFIG.danmaku.maxItems`）
- **缓存**：和照片清单一样，写进 UOS 后线上大约 1–4 分钟才全部生效；刚发的那条会先留在本机，
  自己刷新不用等缓存

想改字数、间隔、同时最多几条或默认祝福，改 `js/config.js` 的 `danmaku` 段即可；
字数是前后端共用的，服务端也会用同一份配置再截一次。

## 朋友共享（Supabase，可选）

如果希望**部署后所有朋友都能上传照片、发弹幕并互相看到**，配置 Supabase 即可，不需要自己运维服务器：

- 前端只放 Supabase 的 **Publishable key（新版）或 anon public key（旧版）**，它们本来就是公开的；
  权限由数据库的 RLS / Storage policy 限制为「只能新增 + 读取」，anon 不能删除或修改别人的内容
- 照片存 Supabase Storage 的公开桶 `visitor-photos`，弹幕存 `public.danmaku`；
  页面会把它们和 UOS 的相册 / 弹幕合并展示
- 本机有 UOS 通道时，你自己的上传仍优先写 UOS；部署站没有本机通道时才走 Supabase
- 配置步骤和一键 SQL 在 [SUPABASE_SETUP.md](SUPABASE_SETUP.md)
- 没有填 `url` / `anonKey` 时行为完全不变：部署站退回本机 IndexedDB
- 注意：publishable / anon key 删不了内容，但拿到链接的人可以新增；朋友小范围使用够，链接别公开传播

## 照片后台（admin.html）

调顺序、改署名、加图、删图都在这个页面里做。**它只管 UOS 上的东西**：打开读的就是桶里真实的相册，
保存直接写 CDN，不需要连接本地文件夹、不需要任何目录授权。

**打开方式**：启动服务后访问 **http://127.0.0.1:5173/admin.html**，或者直接在网站首页左下角点「照片后台」。
那个入口要**两个条件同时成立**才出现：地址是回环地址（`127.0.0.1` / `localhost` / `[::1]`），
**并且**本机 `/api/status` 真的应答且 `ok`。只判断地址是不够的——别人把整个文件夹拷走、用本地服务打开，
地址同样是回环地址；第二个条件是在确认「这台机器上确实有可用的本机服务」。
（端口被占用时会顺延，以 `start.bat` 窗口打印的地址为准。）

**服务端也会挡**：`admin.html`、`css/admin.css`、`js/admin.js` 这三个文件，只要请求不是本机回环地址 +
本机端口，一律返回 **404**（而不是 403，免得告诉对方这里本来有个后台）。
被 `x-forwarded-for` 这类转发头标记过的请求（隧道 / 反向代理）同样当作非本机。
所以就算哪天把 `admin.html` 传到了静态托管上，也只拿到一个 404；
万一页面被单独打开，`admin.js` 会先判断地址，直接显示「仅限本机」，既不读也不写。

**为什么不用密码**：这个页面在本机跑，能写桶的唯一原因是你这台电脑上有 `tools/uos.config.json`。
换台机器、或者别人把 `admin.html` 拷走打开，都拿不到密钥，保存会直接失败。
密钥从头到尾没进过浏览器——它只知道「请本机帮我把这些内容传上去」。

**看到的是线上真实内容**：清单与文件列表都从存储桶直接读（`uas entries download` / `entries list`），
不经过 CDN 缓存，刚存完再刷新看到的也是新的。

**能做的事**

| 操作 | 说明 |
| --- | --- |
| 拖照片进页面 | 任意位置松手即加；拖动时会浮出整页提示，也可以点虚线投放区挑文件 |
| 拖动卡片 / ↑↓ | 调整顺序，即照片墙与卡片环的顺序 |
| 改输入框 | 署名与一句话文案 |
| ✕ | 从相册移除，保存后线上那张也会删掉 |
| 保存到 UOS | 上传新图 → 写清单 → 删除线上多余的文件，日志实时输出 |

拖进来的图片先在浏览器里压到 ≤2MB（最长边 1600 / JPEG），文件名取原名 slug，重名自动加 `-2`。
两种拖动不会打架：拖**文件**是加照片，拖**卡片**是排序。

保存不是逐张操作，而是「整张相册对齐线上」：先传新图，再写 `photos.json`，最后删掉桶里 `photos/`
下不再被引用的文件。顺序是刻意的——清单先到会让访客拿到 404 的图片。

浏览器要求：Chrome / Edge / Safari 16+ / Firefox 110+ 都可以，已经不再依赖 File System Access API。

## 和 UOS 的关联

站点是纯静态的，照片与清单都在 CDN 上；而写存储桶需要 App Service Secret，一旦进前端就等于公开密钥。
所以所有写操作都由本机 Node 代理：

```
admin.html ──POST /api/save──▶ 本机 Node（tools/serve.mjs + tools/publish.mjs）
                                │  读 tools/uos.config.json 里的密钥
                                ▼
                           tools/uas.exe   entries copy / delete / download / list
                                ▼
                         UOS CDN（bucket <你的bucketId>）
                                ▼
                  前台 index.html  fetch photos.json → 渲染卡片环
```

接口除了五个 `/api/`（本机写 UOS），还有一组 `/api/visitor/*`（本机管理 Supabase 上的访客内容，
用 `tools/supabase.config.json` 里的 service_role key，见 `tools/supabase-admin.mjs`），全部只对本机开放
（回环地址 + Host 是本机本端口 + 没有转发头）：

| 接口 | 作用 |
| --- | --- |
| `GET /api/status` | 自检：`uas.exe` 在不在、配置有没有 |
| `GET /api/state` | 桶里真实的相册：清单 + `photos/` 下的文件 + 谁没被引用 |
| `POST /api/append` | 前台「上传照片」：往相册末尾追加几张 |
| `POST /api/danmaku` | 前台「发弹幕」：往 `danmaku.json` 末尾追加一条 |
| `POST /api/save` | 存整张相册，NDJSON 流式回日志 |

### 为什么读清单走 CLI 而不是 CDN

`entry_by_path/content/` 回的是 307 跳转到一个「内容哈希」地址，而这个 307 会被边缘缓存
（`X-Cache-Expires-In` 两天、`X-Cache-Stale-In` 约 4 分钟）。刚写完立刻去读很可能拿到旧清单——
后台据此增删就会删错东西（开发时真踩过一次）。所以后台的状态一律用 `uas entries download photos.json`
直连存储桶读，绕开缓存。

同一件事对前台也有影响：**发布后线上大约 1–4 分钟才全部生效**。

### 相册只有一份

照片与清单**只存在 UOS 上**，本地不再写副本——这一点是刻意的：
以前每次保存都往本地 `photos/` 里镜像一份，结果同一个相册在磁盘和桶里各有一套，
时间一长说不清哪份才算数（还出现过本地文件被清空、页面却显示正常的怪象）。

现在：

- 前台读清单时**先读 CDN**，连不上（断网）才回落到本地 `photos.json`——所以本地预览和线上看到的是同一份数据。
  反过来（本地优先）会出事：后台只写桶不写磁盘，本地那份迟早过期，于是「后台 19 张、前端只显示 10 张」
- 后台保存、前台上传都只写桶，不碰磁盘
- 想在本地留一份备份，自己定期导出即可；`photos/raw/` 里那些原始大图不会被自动清理

### 命令行入口 `tools/publish.bat`（可选）

不开后台时用，走的是另一条路：把你自己放在本地的 `photos/` 与 `photos.json` 同步上去。
注意本地默认是没有这两个的（相册在 UOS 上），要用就得自己先准备。

```
tools\publish.bat             # 正式发布
tools\publish.bat --dry-run   # 只打印会做什么，不上传
```

### 凭据与安全

`tools/uos.config.json`（已在 `.gitignore` 中排除）：

```json
{
  "bucket": "<你的bucketId>",
  "appId": "<你的appId>",
  "appServiceSecret": "…"
}
```

写接口的守卫是几道锁，别人网页上的脚本调不动它：

- 只监听 `127.0.0.1`，且校验 `Host` 必须是本机地址 + 本端口（挡 DNS rebinding）
- 带 `x-forwarded-for` / `forwarded` / `cf-connecting-ip` 等转发头的请求一律不算本机（挡隧道、反代）
- 写操作要求 `Origin` 精确等于本站，且 `Content-Type: application/json`（自定义类型强制预检）
- 403 响应不再回显调用方的 `Origin`，别人的页面读不到错误内容
- 后台三个静态文件对本机之外直接 404；页面自身还会再判断一次地址
- 同一时间只允许一次保存；并发请求返回 409

**改不动的原因在密钥，不在密码**：`tools/uos.config.json` 只在这台电脑上，写桶必须用它。
把 `admin.html` 拷到别的机器、或者传到静态托管上，能打开的只是一张空壳页面（服务端 404 / 页面提示「仅限本机」），
既看不到相册也存不进去。

要提交到公开仓库，删掉这个文件即可，代价是后台不能保存（仍可浏览），发布改走
`uas` 命令并在 UOS 控制台轮换密钥。

### CDN 读取

```
https://a.unity.cn/client_api/v1/buckets/<你的bucketId>/entry_by_path/content/?path=photos/07-xxx.jpg
```

页面先读 CDN 上的 `photos.json`，读不到（断网）才用本地同名文件兜底，所以站点部署到任何静态托管都能拿到照片。
注意这个地址虽然回 `Cache-Control: no-store`，但**它发出的 307 跳转会被边缘缓存**，
所以线上更新有 1–4 分钟的延迟，不能靠加查询参数来绕过（接口只认 `path`，多一个参数就 400）。

## 照片缓存（重复访问不重下）

CDN 的 entry 接口对清单和图片都回 `Cache-Control: no-store`，浏览器 HTTP 缓存完全帮不上忙。
不加一层的话，每个访客每次打开都要把整本相册重新下一遍（现在 8 张约 1.6MB）。

`js/photo-cache.js` 用 Cache Storage 存原图，靠清单里的指纹判断能不能复用：

1. 打开页面 → 先读 `photos.json`（约 1KB）
2. 每条照片带一个 `size` 字段，就是这张图在桶里的字节数，当作内容指纹
3. 用 `src + size` 拼成缓存索引去 Cache Storage 里查：
   - **命中** → 直接用本地那份 blob，不发任何图片请求
   - **没命中**（新图 / 换了图 / 指纹变了）→ 去 CDN 取一次，取回来顺手存下
4. 最后按当前清单清一遍缓存：不在清单里的、指纹变了的旧副本都删掉

实测（同一个浏览器 profile 连开两次，第二次把 CDN 上的图片全部拦掉）：

| | 清单请求 | 图片请求 | 卡片 |
| --- | --- | --- | --- |
| 首次 | 1 | 8 | 8 张正常 |
| 再次 | 1 | **0** | 8 张正常 |

`size` 由服务端在保存时写进去（取 `entries list` 里的真实字节数），前端不用算哈希。
后台的缩略图走同一套缓存，所以它第二次打开也不用再拖 1.6MB。

代价：如果把某张图换成**字节数完全相同**的另一张，缓存不会失效。概率可以忽略；
真碰上就改名（换 `src`）或者清一下站点数据。

## 流量控制

1. **入口压缩**：单张原图 > 8MB 直接拒收；所有图片在浏览器内缩到 1600px / q0.82，**压缩结果强制 ≤ 2MB**
   （先降质量、再降尺寸，最多迭代 7 轮）
2. **上限约束**：上传次数与累计张数不限；树上也不设「最多几张」，卡片环按数量加圈并向外扩
   （见「网站上的上传照片」一节），只剩单张 ≤2MB 的压缩硬约束和 `maxCards` 这个极端保护值
3. **懒加载**：照片墙使用 `loading="lazy"` + `IntersectionObserver`，只为视口附近解码
4. **本地缓存**：照片存进 Cache Storage，靠清单里的 `size` 指纹判断失效，重复访问零图片请求（见上一节）
5. **缓存**：CDN 对 entry 有缓存（实测 `X-Cache-Expires-In` ≈ 2 天），重复访问不重复计费
6. **渲染节省**：卡片贴图按 600×750 生成，DPR 上限 2（移动端 1.8），页面隐藏时暂停渲染

按 8 张 / 单人、每张 400–600KB 估算，单个访客的图片流量约 3–5MB。想进一步压缩可直接调低
`maxDimension` 与 `quality`，2MB 只是上限而非目标值。

## 音乐与音效

素材全部是免费授权的现成录音，可商用、免署名（`audio/CREDITS.md` 里有出处）：背景音乐来自
Pixabay（Pixabay Content License），两个音效来自 freesound.org（CC0 1.0）。

| 文件 | 内容 | 体积 | 用法 |
| --- | --- | --- | --- |
| `audio/music.mp3` | leberch — christmas | 1.53 MB / 100s | 吉他与铃铛，圣诞氛围曲 |
| `audio/firework.mp3` | Distant Explosion | 37 KB / 4.4s | 远处的爆炸声 |
| `audio/card.mp3` | Card.wav | 9 KB / 1.0s | 翻卡片 |

原曲是 256kbps / 3.0MB，用纯 JS 解码 + LAME 重编码成 128kbps / 44.1kHz 立体声，体积减半而听感无差
（`lamejs` 在 96kbps 以下会自动降到 32kHz 采样率，所以停在 128kbps 保留完整频响）。

- **无缝循环**：MP3 首尾有编码静音，直接 loop 会有断点。加载后用 `seamless()` 裁掉开头并把那段
  等功率交叉淡化进结尾（0.16s），循环点听不出来
- **音量克制**：音乐 0.42、卡片 0.5、烟花 **0.14**；烟花另外做两道限制——0.8 秒内不重复、
  只有 72% 的概率触发，连发齐射时也不会轰成一片
- **不拖首屏**：三个文件只在第一次用户手势（点击 / 按键）后才请求，并由 CDN / 浏览器缓存
- **自动播放策略**：未解锁时音乐按钮带一圈呼吸光；第一次点按只负责"开声"，不会误关
- 开关状态记在 `localStorage`（`xmas:music:v1`）
- 想换成自己的音乐：直接覆盖 `audio/music.mp3`，不需要改代码

## 烟花

| 形状 | 生成方式 |
| --- | --- |
| 爱心 | 心形参数方程，按弧长等距重采样（否则尖角会堆积、两侧变虚线） |
| 五角星 | 10 边形顶点路径等距采样 |
| 圆环 | 正圆轮廓 |
| 球形 | 球面均匀随机方向 |
| 垂柳 | 上半球方向 + 低阻尼 + 高重力，长时间下垂 |
| 双层菊 | 内外两层球壳 |

- 每颗粒子同时输出一个光点和一个"拖尾线段"，共 2 个 draw call
- 发射流程：地面火星升空（带拖尾）→ 到顶炸开 → 中心闪光
- 自动施放间隔 2.8–5.4s，第 6 次触发一个小齐射（3 连发）
- **点击画面空白处**会在点击方向上放一朵，并同步播放升空 / 爆炸音效
- 爆点用投影反查做拒绝采样，保证落在画面内，且优先选两侧，避免被树挡住
- `prefers-reduced-motion` 下自动施放间隔拉长到 8–14s

## 场景泛光（Bloom）

整棵树、星星、照片和烟花外面都罩了一层柔光。没有引入任何后处理库，全部用 Three.js 自带能力实现：

- 主画面仍按原来的方式直接渲染到 canvas，颜色、清晰度和之前完全一样
- 再把场景用 0.42 倍分辨率重画一遍作为泛光来源；体积光、星云光晕、地面光不参与，
  避免把整棵树糊成一团
- 只提取亮度超过阈值的部分 → 横向 / 纵向两轮高斯模糊 → 用加色混合叠回主画面
- 泛光缓冲只有 605×378（1440×900 / DPR 1），移动端再降一档；Retina 上模糊半径按 DPR 放大，
  所以在不同屏幕上看到的光晕宽度一致
- 参数都在 `js/config.js` 的 `bloom` 段：`threshold` 越高只有越亮的点发光，`strength` 是叠加强度，
  `radius` 是扩散范围，`scale` 是缓冲分辨率；`enabled: false` 可整层关掉
- 代价是多渲染一遍低分辨率场景；低端设备如果卡，把 `scale` 调到 0.32 左右即可

## 交互

| 操作 | 效果 |
| --- | --- |
| 拖动 / 单指滑动 | 旋转视角 |
| 滚轮 / 双指 | 缩放 |
| 悬停卡片 | 轻微放大 + 暖光晕 |
| 点击卡片 | 从卡片位置飞出并在屏幕中央展开 |
| 点击空白处 | 放一朵烟花 |
| 上传照片 | 本机写 UOS；部署站配置 Supabase 后写共享相册，否则退回本机 |
| 发弹幕 | 本机写 UOS 的 `danmaku.json`；部署站配置 Supabase 后写共享弹幕，否则只留本机 |
| ← / → | 上一张 / 下一张 |
| Esc | 关闭当前浮层 |
| 全部照片 | 按挂上树的顺序平铺 |
| 右下角音符按钮 | 开关背景音乐 |

## 部署

整站是静态文件，可放到任意 HTTPS 托管（UOS CDN 也可以直接托管整站）：

- 需要上传：`index.html`、`css/`、`js/`、`vendor/`、`audio/`、`fonts/`、`danmaku.json`
  （照片、照片清单与弹幕清单都在 UOS，页面运行时自己去取；本地那份 `photos.json` / `danmaku.json`
  只是预览与断网兜底，可以不传）
- 不需要上传：`admin.html`、`css/admin.css`、`js/admin.js`（只读写本地文件与调本机接口，上线毫无用处；
  本机服务对非本机请求也不会给这三个文件，一律 404）、
  `tools/`（含 19MB 的 `uas.exe` 与凭据）、`photos/raw/`、`README.md`
- `SUPABASE_SETUP.md` 只是配置说明（不含密钥），可以随包上传，也可以留在本地
- 想让朋友之间共享上传和弹幕：先按 [SUPABASE_SETUP.md](SUPABASE_SETUP.md) 建好表和桶，
  把 `Project URL` / `Publishable key`（旧项目为 `anon public`）填进 `js/config.js`，再生成部署包；不填则部署站保持本机兜底

## 浏览器支持

Chrome / Edge / Safari 16+ / Firefox 110+。需要 WebGL2（自动回落到 WebGL1 亦可运行）、IndexedDB 与 Web Audio。
音频在 iOS 上表现为 `suspended`，第一次点击后才会出声，这是系统限制而非缺陷。

## 许可证

代码以 [MIT License](LICENSE) 发布。`audio/` 内的音乐与音效为 Pixabay Content License / CC0 1.0（见 `audio/CREDITS.md`），
`fonts/` 内为站酷快乐体（免费商用授权）；均可在遵守各自许可的前提下随本项目使用与再分发。
