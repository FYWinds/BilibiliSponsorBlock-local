# 本地识别片段源

本文描述“本地识别”功能的结构与规则。识别引擎移植自 [SponsorSkipperNet](https://github.com/std-microblock/SponsorSkipperNet)（MIT），移植细节见 [localdetect/README.md](../localdetect/README.md)。

## 行为

- 服务端片段照旧拉取。功能开启后，本地模型同时对当前视频的音轨做识别，结果去重后并入同一条片段列表，由现有的跳过引擎、进度条和提示条处理。
- 模型输出 5 类：`sponsor`、`selfpromo`、`interaction`、`intro`、`outro`，类别 id 与本扩展一致。
- 模型片段的动作：`sponsor` 跟随该类别的现有设置；其余 4 类以及长度 ≥ 视频 75% 的片段最多“手动跳过”，不会自动跳过。
- 模型片段在进度条上带斜纹，弹窗列表里带“本地识别”标签，没有投票按钮。
- 模型片段的提示条默认展开，提供“微调并提交”和“误判”。没有一键提交，也没有任何自动提交。
- 功能默认关闭，仅 Chromium 109+ 可用。关闭时不注册页面脚本，不创建 offscreen 文档。

## 结构

```mermaid
flowchart LR
  subgraph MAIN["页面 MAIN world"]
    H["localdetect/injected.js<br/>MSE / fetch / XHR 旁路"]
  end
  subgraph ISO["页面 isolated world"]
    LD["localdetect/content.js<br/>取流级联 + 扫描调度"]
    BR["src/localDetect<br/>校验 + 去重合并"]
    ENG["跳过引擎 ×2 / 进度条 / 提示条 / 提交"]
  end
  subgraph BG["service worker"]
    LBG["localdetect/background.js<br/>转发 + 结果缓存"]
  end
  subgraph OFF["offscreen 文档"]
    ORT["fbank → encoder → head → decoder<br/>模型下载"]
  end
  SRV[("服务端")]
  H -- postMessage --> LD
  LD -- runtime 消息 --> LBG --> ORT
  LD -- "共享 EventTarget" --> BR --> ENG
  SRV -- skipSegments --> BR
  ENG -- "POST skipSegments" --> SRV
```

`localdetect/` 是独立的 esbuild 子工程，产物在 `dist/localdetect/`。它与 `src/` 之间只有三处约定：

| 约定 | 内容 |
| --- | --- |
| 桥 | `globalThis.__BSB_LOCAL_DETECT_BRIDGE__`，同一 isolated world 内共享的 `EventTarget`，页面不可见。识别端发 `result`（完整片段列表）、`status` 与 `request-gate`；宿主发 `request-state`、`reanalyze` 与 `gate` |
| 配置 | 识别端直接读 `chrome.storage.sync` 里的 `enableLocalDetect`、`localDetectSponsorThreshold`、`localDetectOtherThreshold`、`localDetectBackend`、`localDetectThrottle`、`localDetectPauseOnBattery`、`localDetectModelBaseUrl` |
| 模型管理消息 | 选项页发 `{ type: "LD_MODEL_STATUS" \| "LD_MODEL_DOWNLOAD" \| "LD_MODEL_DELETE" }`，返回 `{ ok, state, receivedBytes, totalBytes, version, error? }` |

识别端的 runtime 消息以 `type` 为键，宿主的消息以 `message` 为键，两套监听互不响应对方的消息。

## 音频获取

沿用上游的三级级联，B 站上的实际情况：

| 级别 | 策略 | B 站 |
| --- | --- | --- |
| A | 钩子观察到音轨 URL 与 Range → 解析 sidx → 按 Range 预取 | 主路径。请求由 content script 发出，带页面的 Origin / Referer |
| C1 | MSE `appendBuffer` 旁路 | A 失败时的回退 |
| C2 | `createMediaElementSource` 实时采集 | 最后的回退；每个 `<video>` 只能绑定一次，可能与音量增强类扩展冲突 |

没有 background 取流回退：B 站 CDN 对没有 Referer 的请求返回 403。识别端不调用任何额外的 B 站接口。

## 放行

识别端绑定媒体后，要等宿主对当前页面发出 `allow` 才会读缓存、取音频和运行模型。宿主的结论由 `localDetectSkipIfServerSegments`（默认开启）决定，规则在 [src/localDetect/gate.ts](../src/localDetect/gate.ts)：

| 服务端查询 | 结论 | 识别端 |
| --- | --- | --- |
| 尚未返回 | `pending` | 等待，状态为“等待服务器片段查询” |
| 有跳过或静音片段 | `deny` | 不识别，状态为 `held_by_host` |
| 200 / 404 且没有这类片段 | `allow` | 开始识别 |
| 请求失败 | `allow` | 开始识别；之后的查询成功时按其结果重新决定 |

- 整视频标签和高光点不算片段。
- 第一次得到服务端答复后，结论在这个视频上不再改变：提交片段后的重新查询不会中断识别。
- 选项关闭时宿主对任何页面都发 `allow`。
- 结论带着页面地址，识别端只接受与当前地址同页的结论；切换视频后旧结论自动失效。

## 结果归属

识别端不知道 cid，媒体键由页面地址和时长构成。宿主只在三个条件同时成立时接受一份结果：已识别出当前视频的 cid；结果的 `pageUrl` 与当前地址相同（忽略 hash）；两边时长都已知时相差不超过 2 秒。切换视频时宿主清空模型片段，并在新视频就绪后请求重放。

## 合并规则

实现在 [src/localDetect/merge.ts](../src/localDetect/merge.ts)。

- 已知区间 `U` = 当前 cid 的服务端片段（含被隐藏和被踩的）、草稿、“误判”区间中动作为跳过或静音的部分。
- 模型片段被 `U` 覆盖 ≥ 50% → 丢弃。类别不同也算重复。
- 否则取它减去 `U` 的残余，只保留 ≥ 5 秒的残余段。5 秒大于模型的起点平均误差（约 3 秒）。
- 片段首次出现时分配 `lm-<cid>-<序号>`；之后边界变化时，与旧片段 IoU ≥ 0.5 的沿用原 UUID。`lm-` UUID 不发往服务端。

提交成功后新片段进入 `U`，对应的模型片段随下一次合并消失。“误判”区间按 cid 存在本地存储，上限 200 个视频、每个 50 段。

## 提交

“微调并提交”把模型片段克隆为普通草稿并打开提交编辑器，之后与手动标注走同一条路径，包括提交前必须预览。来自模型的草稿在提交时会给请求的 `userAgent` 追加 `+ssn/v1.3`，服务端可据此识别模型辅助的提交。

## 模型

- 权重不随包分发。开启功能或在选项页点击下载时，由 offscreen 文档从固定提交的地址下载两份 ONNX（共 36.3 MB），校验 SHA-256 后存入 IndexedDB。下载地址可在选项页改为镜像，文件名与校验值不变。
- 随包分发的只有 onnxruntime 的 WASM 运行时（28.7 MB）与两份 JSON 元数据。
- 推理在 offscreen 文档的 Worker 里运行，优先 WebGPU，失败回退 WASM。offscreen 文档空闲 5 分钟后关闭。
- 扫描结果按媒体键缓存在 `chrome.storage.local`，与模型版本绑定，保留 7 天、最多 500 条。

## 风险

- SponsorSkipperNet 的作者明确不建议在 Bilibili 上使用该模型（平台条款与账号风控）。本功能默认关闭，开启时在选项页提示。
- 钩子包装了 `fetch`、`XMLHttpRequest`、`MediaSource` 并通过 `window.postMessage` 通信，页面脚本有心检测是可以发现的。上游的显式标记 `window.__SPONSOR_SKIPPER_NET__` 已去掉，也不读取 `__SPONSOR_SKIPPER_NET_POLICY__`。
- 模型偏精度、召回不全，定位是服务端数据的补充。
- 模型片段回流到众包库可能影响数据质量，所以提交必须经过人工编辑器。

## 验证

- `npm run test:localdetect`：识别端的类型检查与单元测试。
- `npx jest test/localDetectMerge.test.ts test/localDetectBridge.test.ts test/localDetectGate.test.ts`：合并规则、结果校验与放行规则。
- `npx playwright test e2e/local-detect.real.spec.ts`：真实页面上的端到端流程（下载模型、识别、跳过、微调提交、误判），两套播放引擎各跑一遍。需要能访问 bilibili.com 与模型下载地址。
