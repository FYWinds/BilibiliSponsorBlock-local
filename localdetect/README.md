# localdetect

本地音频片段识别，移植自 [std-microblock/SponsorSkipperNet](https://github.com/std-microblock/SponsorSkipperNet)（MIT，见 [LICENSE](LICENSE)）。设计见 [docs/local-detect.md](../docs/local-detect.md)。

- 上游提交：`b42c960cd99d88538ff6a4ac37a04ee5cb15af32`（扩展 v1.4.0，模型 v1.3）
- 构建：`npm run build:localdetect`，产物在 `dist/localdetect/`，由 `build:chrome` / `build:edge` / `build:dev:chrome` 自动调用
- 检查：`npm run test:localdetect`（`tsc` + vitest）

## 相对上游的改动

| 位置 | 改动 |
| --- | --- |
| `src/popup/`、`src/content/{player-ui,skip-controller,skip-notice-stack}.ts`、`src/core/{skip-engine,notice-model}.ts`、Firefox 入口与桥 | 删除。跳过、提示条、进度条由宿主扩展负责 |
| `src/content/bsb-bridge.ts` | 新增。把片段与状态发布到与宿主 content script 共享的 `EventTarget` |
| `src/content/index.ts` | 输出改接 `BsbBridge`；设置变更改为监听 `chrome.storage`；去掉 background 取流回退（无 Referer 必 403）；去掉站点开关 |
| `src/background/index.ts` | 重写为精简模块，经 `importScripts` 载入宿主 service worker；按开关注册页面脚本；offscreen 空闲 5 分钟后关闭；模型下载消息 |
| `src/shared/storage.ts` | 设置改为读取宿主的 `localDetect*` 配置键；模型权重存 IndexedDB |
| `src/shared/model-manifest.ts`、`src/offscreen/model-download.ts` | 新增。权重不随包分发，首次启用时下载并校验 SHA-256 |
| `src/offscreen/engine.ts` | 模型从 IndexedDB 读取；去掉自定义 head |
| `src/core/progress-bar-finder.ts` | 只保留媒体元素查找，改名 `media-element-finder.ts` |
| `src/core/media-sniffer.ts` | 追踪参数表加入 B 站分享/归因参数 |
| `src/injected/media-hook.ts`、`src/shared/site-policy.ts` | 去掉页面可见的 `window.__SPONSOR_SKIPPER_NET__` 标记与安装标志；不读取 `__SPONSOR_SKIPPER_NET_POLICY__` |
| `src/shared/{i18n,messages,site-access}.ts`、`public/_locales` | 只保留状态文案与仍在使用的消息类型 |

同步上游时以该提交为基准对比 `extension/src`。
