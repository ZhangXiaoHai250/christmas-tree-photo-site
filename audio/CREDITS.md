# 音频素材来源与许可

本目录下三个音频文件的来源分为两类：背景音乐来自 [Pixabay](https://pixabay.com/music/)（Pixabay Content License），
两个音效来自 [freesound.org](https://freesound.org)（CC0 1.0，公有领域）。均可免费用作本站的背景音乐与音效，
无需授权、无需署名。这里保留出处只是出于礼貌与可追溯。

| 文件 | 原始名称 | 作者 | 许可 | 来源 |
| --- | --- | --- | --- | --- |
| `music.mp3` | leberch - christmas | leberch | Pixabay Content License | https://pixabay.com/music/ |
| `firework.mp3` | Distant Explosion | Mr_KeybOred | CC0 1.0 | https://freesound.org/s/372086/ |
| `card.mp3` | Card.wav | CaptainYulef | CC0 1.0 | https://freesound.org/s/638697/ |

## 体积与转码

原始音乐文件是 256kbps / 44.1kHz / 3.0 MB / 100 秒。为了省流量，用纯 JS 解码 + LAME 重编码成
**128kbps / 44.1kHz 立体声 / 1.53 MB**，听感上无可分辨的差别，体积少了约一半（`lamejs` 在 96kbps
以下会自动把采样率降到 32kHz，所以停在 128kbps 以保留完整频响）。

- `music.mp3` 1.6 MB，100 秒，吉他与铃铛的圣诞氛围曲
- `firework.mp3` 37 KB，约 4.4 秒，远处的爆炸声
- `card.mp3` 9 KB，约 1.0 秒，翻卡片的声音

## 使用方式

- 音乐用 `AudioBufferSourceNode.loop = true` 循环；播放前会裁掉 MP3 首尾的编码静音并做 0.16s
  等功率交叉淡化（`audio.js` 里的 `seamless()`），循环点听不出接缝
- 音量：音乐 0.42，卡片音效 0.4，烟花 0.14（并限制 0.8s 内不重复、72% 概率触发），
  目的是让烟花"有空气感"而不抢戏
- 所有文件都在第一次用户手势之后才请求，不会拖慢首屏

## 替换成自己的音乐

把同格式文件放到 `audio/music.mp3` 即可，无需改代码。若要换成别的文件名，改 `js/audio.js`
顶部的 `FILES` 映射。
