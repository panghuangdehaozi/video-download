# <img src="extension/icons/48.png" alt="" width="32" height="32"> 拾帧 · 视频下载

在桌面版 Chrome 或 Edge 里，把抖音、哔哩哔哩、YouTube 和腾讯视频播放页提供的直链保存为 MP4。**点一次下载，就可以关闭原视频标签页。** 扩展在后台下载，遇到分开的音视频轨道会自动合并，无需另装 FFmpeg。

**[下载拾帧 v1.2.0（ZIP）](https://github.com/panghuangdehaozi/video-download/raw/refs/heads/main/shizhen-1.2.0.zip)**

## 安装

请使用 Chrome 116 或更新版本，或新版桌面 Edge。

1. 下载上方 ZIP，解压到准备长期保留的文件夹。
2. 在浏览器地址栏打开 `chrome://extensions/`（Chrome）或 `edge://extensions/`（Edge）。
3. 开启**开发者模式**，点击**加载已解压的扩展程序**，选择直接包含 `manifest.json` 的文件夹。
4. 在浏览器的扩展菜单里找到「拾帧 · 视频下载」，可以将它固定到工具栏。

如果你下载的是整个仓库或使用了 `git clone`，第 3 步选择仓库内的 [`extension`](./extension/) 文件夹即可，无需构建。

**升级**时，先等现有任务完成。将新版解压到原扩展文件夹并覆盖旧文件，或在源码目录执行 `git pull --ff-only`。回到扩展管理页，点击拾帧的「重新加载」，确认版本号为 1.2.0。若浏览器提示新增权限，请确认对 YouTube 和腾讯视频媒体域名的访问权限。

图文安装步骤见 [Chrome 官方说明](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world?hl=zh-cn#load-unpacked) 和 [Edge 官方说明](https://learn.microsoft.com/microsoft-edge/extensions/getting-started/extension-sideloading)。

## 下载视频

| 平台 | 操作 | 保存内容 |
| --- | --- | --- |
| 抖音 | 打开作品详情页或在推荐流中播放目标视频 | 推荐流优先选择正在播放的画质，详情页优先选择高清。两者都可手动切换 |
| 哔哩哔哩 | 打开普通投稿，多分 P 视频先切换到目标分 P | 当前分 P 的 MP4，文件名包含分 P 编号和标题 |
| YouTube | 打开视频或 Shorts，等广告结束 | 页面提供的完整 MP4，或由视频和音频直链合并的 MP4 |
| 腾讯视频 | 在 `v.qq.com` 播放正片，先在播放器里选好画质 | 当前画质的 MP4 直链文件 |

点击扩展图标，核对封面和标题，选择清晰度后点击**下载 MP4**。现在可以关闭弹窗和原视频页，也可以继续浏览其他视频。

从任意标签页打开拾帧，都能查看后台任务的进度或单独取消任务。进入「保存中」后，由浏览器按下载设置保存文件。若启用了「每次下载前询问保存位置」，请在弹出的窗口中选定目录。

**请保持浏览器运行。** 退出浏览器、禁用或重新加载扩展会中断未完成的任务。当前版本不支持重启后续传。

## 常见问题

- **没识别到视频或切换作品后标题没变？** 先播放目标视频，再点击弹窗右上角的刷新图标。抖音推荐流中也可以打开作品详情页重试。
- **能播放，为什么提示「未提供可直接下载的 MP4」？** 有些 YouTube 视频只提供播放器专用流（SABR）或需要额外签名处理的地址，有些腾讯视频只提供分片播放列表（HLS）。拾帧只下载页面直接提供的完整文件或音视频轨道，无法下载时会显示提示，不会录屏。
- **抖音推荐流出现 HTTP 403？** 某条播放地址被拒绝时，扩展会尝试同分辨率的其他地址。如果仍然失败，请打开作品详情页，开始播放后重新识别并下载。
- **为什么没有更高清晰度？** 扩展展示站点为当前账号和视频返回的可用画质。B 站的文件大小按码率估算，实际大小可能略有差异。
- **下载中断怎么办？** 刷新视频页并重新识别，获取新的媒体地址。长视频还需要足够的本机临时存储空间。

仅下载你有权保存的内容。暂不支持直播、图集、番剧和受保护的媒体。平台更改播放器或接口后，部分视频可能无法识别。

## 权限与数据

扩展使用 Manifest V3。后台下载需要访问平台的媒体服务器，权限范围如下。

| 权限 | 用途 |
| --- | --- |
| `activeTab` | 点击扩展时临时访问当前标签页 |
| `scripting` | 从当前视频页读取播放信息和可选清晰度 |
| `offscreen` | 在独立的扩展文档中下载和合并音视频，关闭原标签页后仍可运行 |
| `downloads` | 把生成的 MP4 交给浏览器保存，按任务编号确认保存结果 |
| `declarativeNetRequestWithHostAccess` | 只为扩展自身发往下列媒体域名的取流请求设置来源页，不改动普通网页请求 |
| 抖音和 B 站媒体 | `*.douyinvod.com`、`*.bilivideo.com`、`*.bilivideo.cn`、`*.bilivideo.net` |
| YouTube 媒体 | `*.googlevideo.com` |
| 腾讯视频媒体 | `*.v.smtcdns.com`、`*.gtimg.com`、`*.tc.qq.com`、`*.video.qq.com` |

B 站请求沿用浏览器当前登录状态，扩展不读取或保存 Cookie。视频直接从站点的媒体服务器获取，不经过第三方解析服务。

## 本地测试

使用 Node.js 22.12 或更新版本。完整测试还需要在命令行中可用的 FFmpeg（含 libx264）和 ffprobe。

```sh
git clone https://github.com/panghuangdehaozi/video-download.git
cd video-download
node --test tests/*.test.mjs
```

测试使用模拟站点数据和本地生成的媒体，覆盖四个平台的视频识别、分 P 和音轨选择、无直链提示、按字节范围下载、音视频合并、跨标签页取消及后台错误回显。仅运行后台下载测试可执行 `node --test tests/download.test.mjs`。
