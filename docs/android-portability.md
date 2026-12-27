# Android 适配笔记（fork 内）

主人 2026-12-27 说：手机装了 `yqing004-boop/magpie-android`（Magpie for Android，
`https://github.com/yqing004-boop/magpie-android`，v1.8.492，开源），
「很牛逼，后续插件也可能装到手机」→ 写插件时就按「桌面 + 手机都跑」的同一份代码写，别到时候大改。

## 手机版是什么（读了源码，不是猜）

- 是官方 magpie（yetone/magpie）的 Android 移植外壳：Go 内核 + Web UI + **Bun 插件宿主**都有。
  `README.dev.md:351`：「实测 bun 1.4.2 在设备上正常运行，`magpie plugin add` 可以成功安装插件」。
- 插件安装 = 手机「插件页 → 手动安装」或「本地插件（SAF 选文件夹/zip）」→ 拷到
  `files/magpie/data/plugins-local/<name>` → `POST /api/plugins/add`（spec 是绝对路径）。
  校验：`package.json` 必须有 `name`（PluginTools.validatePackageJson）。
- 页面插件支持：Android 的「工具箱」读 `GET /api/plugin-pages`（和桌面同一份接口，同字段
  key/title/titles/icon/url/service），点条目 → WebView 落到 `?view=plugin-xxx`（同桌面 Web UI）。
  页面插件**必须**有 `magpie.page.service`（服务型）才在「工具箱」列；`plugin-xxx` 的 key 自动生成。
- **手机没有桌面版的「全局代理」设置**：读遍 `SettingsActivity/Prefs/AddProviderActivity`，
  `proxy` 只在 `saveEchoBody` 的字段表里出现一次（回填老数据），没有 UI 写入它。
  → 本插件「接管 Magpie 全局代理」这一招在手机上无从下手（写 settings.json 的 proxy 没人读）。
  Android 侧只能：起 mihomo 的 mixed 端口（默认 18090，但手机默认 17890），把**手机系统/应用**
  指过去要另想办法（系统代理设置 / 用户自己选 app 的代理）。
- **进程/平台**：bun 的 `process.platform` 在 Android 是 `'android'`（in 官方 magpie 的
  补丁：`if (platform === "android") return \`android_${cpu}\``）。我们的平台判断不能只认
  win32/darwin/linux 三个。
- **路径**：Android 的 dataDir = `files/magpie/data`（portable）或 `files/home/.config/magpie`
  （bun 版），`HOME = files/home`（`os.homedir()` 能用）。我们的 `~/.config/magpie/flclash-plugin`
  在 Android 对应 `files/home/.config/magpie/flclash-plugin`（跟 `MAGPIE_CONFIG_DIR` 约定一致）。
- **bun 包**：Android 的 bun 跑 `node:child_process.spawn` 是能用的（官方 bun Android 构建）；
  `process.platform === 'android'`，`process.arch === 'arm64'`。
- Android mihomo 核心：MetaCubeX/mihomo v1.19.33 有 `mihomo-android-arm64-v8-v1.19.33.gz`
  （ELF aarch64，PIE，interpreter /system/bin/linker64，NDK 编的）→ 可作 `corePath`。

## 要做的（最低限度，让代码「平台中立」）

1. `CORE_BIN_NAMES` 加 `android: ['mihomo']`（手机放 bin/mihomo 或 corePath）。
2. 配置目录：`process.platform === 'android'` 时 `os.homedir()` 已指到 files/home，
   `~/.config/magpie` 就是 `files/home/.config/magpie` → 现有逻辑不坏。别写死 Windows 路径。
3. 任何 `process.platform === 'win32'` 专用分支要保证 Android 不走（现在两处：taskkill、detached 已统一）。
4. 页面：`page/` 是纯静态 + `_magpie/bridge.js`，Android WebView 也一样加载（同上游 Web UI）。
   **不要**用只能在桌面 Web 用的 API（比如 `magpie.open` 需要 click 手势等）。
5. 文档里写清楚 Android 上如何 install（`plugins-local`）和 corePath。
