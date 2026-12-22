# <img src="extension/icons/48.png" alt="" width="32" height="32"> 拾帧 · 视频下载

在桌面版 Chrome 或 Edge 里，把正在观看的抖音、哔哩哔哩视频保存为 MP4。支持选择清晰度、查看下载进度和取消下载。B 站的分离音视频会在浏览器内合并，使用时无需安装 FFmpeg。

**[下载拾帧 v1.0.0（ZIP）](https://github.com/panghuangdehaozi/video-download/raw/refs/heads/main/shizhen-1.0.0.zip)**

## 安装

1. 下载上方 ZIP，解压到准备长期保留的文件夹。
2. 在浏览器地址栏打开 `chrome://extensions/`（Chrome）或 `edge://extensions/`（Edge）。
3. 开启**开发者模式**，点击**加载已解压的扩展程序**，选择直接包含 `manifest.json` 的文件夹。
4. 在浏览器的扩展菜单里找到「拾帧 · 视频下载」，可以将它固定到工具栏。

如果你下载的是整个仓库或使用了 `git clone`，第 3 步选择仓库内的 [`extension`](./extension/) 文件夹即可，无需构建。

图文安装步骤见 [Chrome 官方说明](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world?hl=zh-cn#load-unpacked) 和 [Edge 官方说明](https://learn.microsoft.com/microsoft-edge/extensions/getting-started/extension-sideloading)。

## 下载视频

| 平台 | 操作 | 保存内容 |
| --- | --- | --- |
| 抖音 | 打开作品详情页或在推荐流中播放目标视频 | 当前作品，按可用分辨率选择 |
| 哔哩哔哩 | 打开普通投稿，多分 P 视频先切换到目标分 P | 当前分 P 的 MP4，文件名包含分 P 编号和标题 |

点击扩展图标，核对封面和标题，选择清晰度后点击**下载 MP4**。处理完成后，文件按浏览器的下载设置保存。

**下载期间请保留原视频标签页。** 可以关闭弹窗，再次打开即可查看进度或取消。刷新、关闭原标签页或离开当前网页会中断任务。

## 常见问题

- **没识别到视频或切换作品后标题没变？** 先播放目标视频，再点击弹窗右上角的刷新图标。抖音推荐流中也可以打开作品详情页重试。
- **为什么没有更高清晰度？** 扩展展示站点为当前账号和视频返回的可用画质。B 站的文件大小按码率估算，实际大小可能略有差异。
- **下载中断怎么办？** 刷新视频页并重新识别，获取新的媒体地址。长视频还需要足够的本机临时存储空间。

仅下载你有权保存的内容。暂不支持直播、图集、番剧和受保护的媒体。平台更改播放器或接口后，部分视频可能无法识别。

## 权限与数据

扩展使用 Manifest V3，只声明两项权限。

| 权限 | 用途 |
| --- | --- |
| `activeTab` | 点击扩展时临时访问当前标签页 |
| `scripting` | 在视频页识别作品、下载媒体并合并音视频 |

B 站请求沿用浏览器当前登录状态，扩展不读取或保存 Cookie。视频直接从站点的媒体服务器获取，不经过第三方解析服务。

## 本地测试

使用 Node.js 22.12 或更新版本。完整测试还需要在命令行中可用的 FFmpeg（含 libx264）和 ffprobe。

```sh
git clone https://github.com/panghuangdehaozi/video-download.git
cd video-download
node --test tests/*.test.mjs
```

测试使用模拟站点数据和本地生成的媒体，覆盖作品识别、分 P 选择、音视频合并、异常分片和取消操作。只运行视频识别测试可执行 `node --test tests/sources.test.mjs`。
