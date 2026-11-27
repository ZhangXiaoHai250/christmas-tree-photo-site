/**
 * config.js — 站点配置
 * 注意：这里只放公开信息（bucket id / app id / CDN 域名）。
 * App Secret 与 App Service Secret 只用于 tools/publish.bat 的 CLI 上传，绝不能进前端代码。
 */
export const CONFIG = {
  bucketId: '',   // ← 在这里填入你自己的 UOS bucketId（UOS 空间详情页可查）
  appId: '',      // ← 在这里填入你自己的 UOS appId

  /** UOS CDN 公共读取地址（填了 bucketId 后请同步更新这里） */
  cdnRoot: '',

  /** 照片清单：优先读 CDN，读不到（断网 / 没发布过 / 未配置）才回落本地 */
  manifestLocal: './photos.json',
  manifestRemote: '', // ← 配置好 cdnRoot 后填入：https://a.unity.cn/client_api/v1/buckets/<你的bucketId>/entry_by_path/content/?path=photos.json

  /**
   * 上传策略（既控制滥用，也控制 CDN 流量）
   * 压缩后单张硬上限 2MB；典型手机照片落在 350–600KB。
   */
  upload: {
    maxFilesPerBatch: 9,        // 一次能选几张（只为浏览器不卡，不是配额）
    maxBatchesPerUser: Infinity, // 上传次数不限
    maxPhotosPerUser: Infinity,  // 累计也不限
    maxFileMB: 8,             // 单张原始文件上限
    maxOutputMB: 2,           // 压缩后单张上限（硬约束）
    maxDimension: 1600,       // 压缩后最长边
    quality: 0.82,            // 初始 JPEG 质量
    accept: 'image/jpeg,image/png,image/webp,image/heic,image/heif',
  },

  /**
   * 场景泛光（Bloom）：在原来的画面上再叠一层柔光。
   * 泛光缓冲按 scale 降低分辨率，越小越省；亮度超过 threshold 的部分才会发光。
   * 改完刷新即可，不需要重启本机服务（这是纯前端参数）。
   */
  bloom: {
    enabled: true,
    threshold: 0.78,          // 亮度阈值：树灯、星星、烟花这类亮点才会晕开
    knee: 0.18,               // 阈值附近的柔和过渡，避免一刀切
    strength: 0.5,            // 叠回主画面的强度
    radius: 2.0,              // 第二遍模糊的半径（越大光晕越散）
    scale: 0.42,              // 泛光缓冲相对画布的分辨率
  },

  /**
   * 朋友共享（Supabase，可选）。
   *
   * 前端只放 Publishable key（新版 `sb_publishable_…`）或 anon public key（旧版 `eyJ…`）。
   * 它们本来就是给浏览器公开用的，真正的权限写在数据库的 RLS 与 Storage policy 里
   * （anon 只能 SELECT / INSERT，不能 UPDATE / DELETE）。
   * 绝对不要填 secret / service_role key——那个密钥能绕过所有权限规则。
   *
   * 留空 url / anonKey 时完全保持旧行为（UOS + 本机兜底），不会发任何请求。
   * 配置步骤和一键 SQL 见项目根目录 SUPABASE_SETUP.md。
   */
  supabase: {
    enabled: false,
    url: '', // ← 配置方法见 SUPABASE_SETUP.md，末尾不要带 /rest/v1/
    anonKey: '', // Publishable key（旧项目为 anon public），配置方法见 SUPABASE_SETUP.md
    danmakuTable: 'danmaku',
    photosTable: 'visitor_photos',
    bucket: 'visitor-photos',
    photoFolder: 'visitor',
    maxDanmaku: 300,          // 最多拉最近多少条
    maxPhotos: 500,           // 最多拉多少张访客照片
  },

  /**
   * 弹幕：显示与发送策略。
   * 数据链路和照片一致：本机 /api/danmaku → UOS 的 danmaku.json；
   * 前端先读 CDN 上的弹幕清单，读不到用本地 danmaku.json 兜底；
   * 没有写入通道时只留在这台设备的 IndexedDB 里。
   */
  danmaku: {
    maxLength: 40,        // 单条弹幕最多几个字
    maxNameLength: 16,    // 署名最多几个字
    maxItems: 300,        // 云端只保留最近 300 条，清单不会无限长
    cooldownMs: 12000,    // 同一浏览器两次发送的最短间隔
    spawnMinMs: 900,      // 相邻两条弹幕的间隔（还会再加随机抖动）
    spawnMaxMs: 2400,
    maxActive: 9,         // 屏幕上同时最多漂几条
    /**
     * 默认的「氛围弹幕」：云端还没有弹幕、或真实弹幕少于 6 条时混进来，
     * 免得页面顶部空荡荡。真实弹幕多起来之后就不再出现。
     */
    seeds: [
      '圣诞快乐，今年也要开开心心',
      '愿所有愿望都成真',
      '平安夜快乐，记得吃苹果',
      '希望明年顺顺利利',
      '祝你天天被好运砸中',
      '冬天很冷，但你要暖暖的',
      '圣诞树下的愿望都会实现',
      '新年也要一起看烟花呀',
      '暴富暴富暴富，重要的事说三遍',
      '愿有人陪你过这个冬天',
    ],
  },

  /**
   * 安全上限，不是「场景最多挂几张」。
   * 卡片环会按数量自己往外扩（30 张以上加圈、排不下就加大半径，相机跟着后退），
   * 所以正常相册永远碰不到这个数；它只用来挡住「一次塞进几百张」导致显存爆掉。
   * 要彻底放开就把它调大，代价是低配设备可能卡。
   */
  maxCards: 200,
};

export const CDN_ENTRY = (path) =>
  `${CONFIG.cdnRoot}/entry_by_path/content/?path=${encodeURIComponent(path)}`;
