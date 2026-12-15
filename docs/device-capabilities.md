# 设备能力（手机硬件 → 虚拟机 / 智能体）

参考 openclaw-termux 的 node 能力方案：由原生 App 申请权限、执行硬件命令，
再通过一个只监听 **127.0.0.1:8890** 的本机 HTTP 桥暴露给 proot 虚拟机与
mLm-agent。8889 仍是 OpenAI 兼容推理服务，互不影响。

## 1. 开关与鉴权

- 设置 → **设备能力** → 「启用设备能力桥」。
- 首次启用会生成随机 token，写在 VM 内的 `/root/.mlm/device.json`：
  ```json
  { "enabled": true, "url": "http://127.0.0.1:8890", "token": "dev_..." }
  ```
  App 侧存在 `@device_bridge_settings`（AsyncStorage）。开关关闭时文件里
  `enabled` 变 false，CLI 和智能体工具会直接提示去设置里开启。
- 每个请求必须带 `X-Mlm-Token: <token>` 或 `Authorization: Bearer <token>`。
- 权限在设置页按能力逐个申请（相机、定位、身体传感器、通知）；没有权限时
  对应命令返回 `DEVICE_PERMISSION_DENIED`，不会崩。

## 2. 协议

```
GET  http://127.0.0.1:8890/health
GET  http://127.0.0.1:8890/capabilities
POST http://127.0.0.1:8890/command
     {"command":"battery.status","args":{...}}
→    {"ok":true,"result":{...}}  或  {"ok":false,"error":"..."}
```

## 3. 命令清单

| 能力 | 命令 | 权限/说明 |
|---|---|---|
| 设备信息 | `device.info` | 型号、Android、屏幕、ABI |
| 电池 | `battery.status` | 电量、温度、充电状态、电压 |
| 震动 | `haptic.vibrate` | `{"duration_ms":200}` |
| 手电筒 | `flash.on` `flash.off` `flash.toggle` `flash.status` | 相机权限（部分机型不需要） |
| 相机 | `camera.list` `camera.snap` | 拍照默认写到 `/root/.mlm/camera-<ts>.jpg`，可传 `path`；`camera_id` 0=后置 1=前置 |
| 定位 | `location.get` | `{"timeout":"last"\|"once"}`；GPS/网络定位 |
| 传感器 | `sensor.list` `sensor.read` | `sensor` 可传 `accelerometer`/`gyroscope`… 或名称/类型号 |
| 剪贴板 | `clipboard.get` `clipboard.set` | `{"text":"..."}` |
| 通知 | `notify` `toast.show` | 通知需通知权限；`{"title":"..","body":".."}` |
| 朗读 | `tts.speak` `tts.stop` | 复用 App 的 TTS |
| 画板 | `canvas.clear` `canvas.draw` `canvas.html` | 见下 |
| 浏览器 | `browser.open` | `{"url":"http://127.0.0.1:3000"}` |

### 画板与浏览器

终端页有 4 个标签：**智能体 / Linux / 画板 / 浏览器**。

- **画板**：一个 `1000×1600` 逻辑坐标的 canvas，人可以手绘（调色板 + 笔宽 +
  清空）；智能体可以绘图和显示内容，相当于一块显示器。指令历史保存在内存里
  （最近 300 条），切走再回来或页面重建会按顺序重放。
  - `canvas.clear`
  - `canvas.draw` 的 `args` 是图形对象：
    - `{"type":"line","x1":0,"y1":0,"x2":100,"y2":100,"color":"#f00","width":6}`
    - `{"type":"rect","x":100,"y":100,"w":400,"h":200,"color":"#e53935","width":8,"fill":false}`
    - `{"type":"circle","cx":500,"cy":700,"r":150,"color":"#1e88e5","fill":true}`
    - `{"type":"text","x":100,"y":900,"text":"你好","size":72,"color":"#111"}`
    - `{"type":"image","url":"data:image/png;base64,...","x":0,"y":0,"w":500,"h":400}`
    - `{"type":"stroke","points":[[0,0],[10,10]],"color":"#000","width":6}`
  - `canvas.html`：`{"html":"<h1>Hello</h1>"}` 在画板上显示任意 HTML 内容
    （`clear` 关闭并恢复画布）。
- **浏览器**：内置 WebView 浏览器，带地址栏/前进/后退/刷新；`localhost`、
  `127.0.0.1`、私网 IP 自动补 `http://`，其它补 `https://`。终端页开着时
  `browser.open` 会自动切到浏览器标签并加载；没开着会记为待处理，下次打开
  终端页时进入浏览器。

## 4. 虚拟机 CLI：`mlm-device`

打包在 agent 资产里，`VmModule.installAgentAssets()` 会装到 guest 的
`/usr/local/bin/mlm-device`（纯 bash，用 `/dev/tcp` 发 HTTP，不依赖 curl）。

```bash
mlm-device battery.status
mlm-device haptic.vibrate '{"duration_ms":200}'
mlm-device location.get '{"timeout":"once"}'
mlm-device sensor.read '{"sensor":"accelerometer"}'
mlm-device camera.snap '{"camera_id":"0","path":"/root/.mlm/photo.jpg"}'
mlm-device clipboard.set '{"text":"hello"}'
mlm-device notify '{"title":"mLm","body":"任务完成"}'
mlm-device canvas.draw '{"type":"rect","x":100,"y":100,"w":300,"h":200,"color":"#e53935"}'
mlm-device canvas.html '{"html":"<h1>Hello</h1>"}'
mlm-device browser.open '{"url":"http://127.0.0.1:3000"}'
```

## 5. 智能体工具：`device`

mLm-agent 新增内置工具 `device`：

```json
{"command":"battery.status","args":{}}
{"command":"camera.snap","args":{"camera_id":"0"}}
{"command":"canvas.draw","args":{"type":"text","x":100,"y":900,"text":"你好","size":72}}
```

它读取 `$HOME/.mlm/device.json` 的 url/token 调 `/command`，返回原始 JSON。
未开启设备能力时会明确提示开启。

## 6. 已知限制

- 屏幕录制（MediaProjection）、USB 串口（openclaw-termux 的 screen/serial）
  未实现；通知与相机权限违反系统策略时返回错误。
- 后台读取剪贴板在 Android 10+ 可能返回空（系统限制）。
- 蓝牙只做了存在性探测，未提供操作命令。
