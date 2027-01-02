# Magpie FlClash 代理（magpie-flclash）

在 [Magpie](https://github.com/yetone/magpie) 内运行的 FlClash 风格代理插件：基于内置/自动下载的 mihomo 核心，支持订阅管理、节点切换、分供应商独立出口节点，并可一键接管 Magpie 的全局代理。仅监听 `127.0.0.1`，不改系统代理、不开 TUN。

## 功能一览

- **概览**：核心版本、运行模式（规则 `rule` / 全局 `global` / 直连 `direct`）切换、当前配置、实时流量、当前节点、接管 Magpie 全局代理开关、启动时自动连接。
- **配置**：订阅链接（自动按 Clash UA 拉取）或粘贴 YAML 导入；配置更新、启用、删除。
- **节点**：代理分组切换、节点卡片选择、一键测速（实时进度显示）、按默认 / 延迟 / 名称排序；自动/手动分组提示。
- **分流（分供应商独立节点）**：直接读取 Magpie `providers.json` 的供应商列表。给某个供应商选一个节点，插件会开一个专用本地监听端口（`127.0.0.1:18100` 起）并写死到该节点，同时写入 Magpie 该供应商的 `proxy` 字段；未指定的供应商跟随全局。停掉插件时 watchdog 自动清理这些 `proxy` 字段。
- **日志**：完整展示 mihomo 连接日志（哪个域名/目标地址命中哪条规则、走哪个节点或 DIRECT）以及插件自身事件（切换节点、切换模式、供应商分流、重启核心、配置变更等）。
- **主题**：跟随系统 / 浅色 / 暗色三档。
- **安全设计**：mihomo 仅绑定 `127.0.0.1`；本地 API 带每次宿主启动随机生成的令牌；适配 Magpie 的沙箱插件页（`sandbox="allow-scripts"` 下的 CORS 预检）；插件停用时 watchdog 自动恢复 Magpie 代理并清理分流配置，核心退出后自动恢复不留死代理。

## 安装（GitHub 链接，手机/电脑通用）

### 方式 A：Magpie 界面里安装（推荐）

打开 Magpie → **扩展 / 插件 → 发现**，滑到最底部「已有想装的？」输入框，填入：

```text
github:mojinhai/magpie-flclash
```

（也可直接粘贴完整 GitHub 仓库地址 `https://github.com/mojinhai/magpie-flclash`），点 **安装**。如果提示安全警告（因为仓库带有 `data/` 地理数据与 `bin/` 核心文件），确认安装即可。

### 方式 B：命令行安装

```bash
magpie plugin add --yes github:mojinhai/magpie-flclash
```

`--yes` 用于跳过「仓库包含二进制/程序文件」的交互确认（在终端里运行 `magpie` 即可；Windows 可执行文件位于 Magpie 安装目录的 `bin/magpie.exe`）。

### 安装后

1. 如果 Magpie 正在运行，在「插件」列表把本插件关闭再打开（或重启 Magpie）以加载最新宿主。
2. 打开侧边栏「代理中心」（标题可能显示为 FlClash 代理）→ **配置** 页签 → 添加你自己的订阅链接或粘贴 Clash YAML。
3. 勾选「接管 Magpie 全局代理」（默认开启）即可让 Magpie 的模型请求走代理；不接管时，可在「分流」页签只给指定供应商分配节点，或在 Magpie 供应商设置里把代理自定义为 `http://127.0.0.1:18090`。

> **能不能直接用 GitHub 链接（`github:mojinhai/magpie-flclash`）安装？**
> - **电脑（Windows / macOS / Linux）**：**可以，装完就能跑**。仓库里只自带了 macOS arm64 的 `bin/mihomo`，其它平台首次启动会自动从官方下载对应核心（下面说明）。
> - **Android root 手机**：**可以用 GitHub 链接安装，但启动核心前多一步 root 命令**。v1.0.2 起在 Android/Linux 上会自动识别并跳过仓库里自带的 Mac 版核心，改为自动下载官方 `android-arm64` 核心；下载后第一次运行前执行一次 root `chcon` 改标签即可（具体路径会显示在插件错误横幅里，见下方「Android SELinux 执行权限」）。
> - **Android 无 root 手机（targetSdk 34 / Android 10+）**：**不能用 GitHub 链接直接跑核心，用 zip 导入也一样跑不了**——Android 系统 SELinux 禁止私有目录执行未授权标签的二进制，必须 root 改标签。
>
> **mihomo 核心说明**：仓库自带 macOS arm64 版 `bin/mihomo`。Windows（x64/arm64）、Linux（x64/arm64）、macOS x64、Android arm64 首次启动时若找不到**本机格式**核心，会**自动从 [MetaCubeX/mihomo](https://github.com/MetaCubeX/mihomo) 官方 Release（v1.19.33）下载对应核心**，缓存在 `~/.config/magpie/flclash-plugin/core/` 下，之后更新插件不会重复下载。离线环境也可自行下载后通过插件选项 `corePath` 指定绝对路径。
>
> **手机（Android / magpie-android）**：不想在手机上下载 GitHub Release 核心、或者手机直连 GitHub 慢时，直接下载 **[最新 Release 里的 `magpie-flclash-android-arm64-v1.0.6.zip`](https://github.com/mojinhai/magpie-flclash/releases/tag/v1.0.6)**——它已经内置了官方 `mihomo-android-arm64-v8` 核心（替换了 Mac 版，导入就有 Android 核心、无需再联网拉核心；root 手机仍需按下面一节做一次 `chcon` 标签修改）。
>
> 手机端安装步骤（`yqing004-boop/magpie-android` 实测源码流程）：
> 1. 把 zip 放进手机 `Download/`（或任意一个文件夹里，数据线拷入、文件传输助手保存都行）。
> 2. 打开 Magpie 手机版 → 菜单/工具箱里选 **导入本地插件** → 系统文件夹选择器选 **zip 所在的那个文件夹**（如 `Download`）→ 在弹出的多选列表里**勾选 `magpie-flclash-android-arm64-v1.0.6.zip`** → 确定。
> 3. 出现安全扫描警告弹窗时点「确认安装」（因为包里有 mihomo 二进制与地理数据文件）。
> 4. 到手机 Magpie 的 **工具箱** 里点「代理中心」（或 FlClash 代理），添加自己的订阅、切到「规则/全局」，确认核心状态为运行中（监听 `18090`）。
>
> **Android SELinux 执行权限（重要，2026-12-27 小米 14 Pro / Android 16 真机实测）**：
> Android 10+ 的 SELinux 策略禁止 `targetSdk 34` 的应用直接 `exec` 私有目录里标签为 `app_data_file` 的文件（即使 `chmod 755` 也会报 `EACCES: permission denied, posix_spawn`，avc 日志为 `denied { execute_no_trans } ... tcontext=u:object_r:app_data_file:s0`）。而标签为 `apk_data_file` 的二进制可以被 `untrusted_app` 域正常域转换执行。
> - **有 root（KernelSU / Magisk）的手机（已实测通过）**：装好后执行一次改标签命令即可，重启核心/重启 Magpie 标签不会丢：
>   - 若是通过 **GitHub 链接**安装（核心被自动下载到缓存目录）：对错误横幅里提示的路径执行 `chcon`（一般是 `/data/data/com.magpie.android/files/magpie/data/flclash-plugin/core/android-arm64/mihomo`）。
>   - 若是通过 **内置核心 zip** 导入：对插件目录的 `bin/mihomo` 执行（用 `ls` 看 `plugins-local/` 下实际目录名）：
>   ```bash
>   su -c 'chcon u:object_r:apk_data_file:s0 /data/data/com.magpie.android/files/magpie/data/plugins-local/<解压后的目录名>/bin/mihomo'
>   ```
>   若是自己手动 root 解压到 `plugins-local/`（`unzip` 默认目录名为 `magpie-flclash`），还需 `chown -R <app_uid>:<app_uid>` 并 `chmod 755 bin/mihomo`。
> - **非 bun 版 Magpie 手机（targetSdk ≤ 28，如红米 marble 实测）**：**不需要 root 也能直接跑核心**。这类 Magpie 安装包本身把 `targetSdk` 定在 28 以兼容私有目录执行（见 `GatewayService.java`），安卓允许 `targetSdk ≤ 28` 的应用执行私有目录二进制，GitHub 链接装完即可运行，无需 `chcon`。
> - 插件在检测到 Android `EACCES` 时会在错误横幅里直接给出上述命令提示，不会卡满 30 秒超时。
>
> 手机上让别的 App 走这个代理的方法：
> - 最简单：Android **Wi-Fi → 修改网络 → 高级选项 → 代理 → 手动**，主机名填 `127.0.0.1`、端口填 `18090`（mihomo 就跑在手机本机，本机回环即可代理整台手机的 HTTP/HTTPS；用完把 Wi-Fi 代理改回「无」即可）。注意：直连模式下浏览器/其他 App 通过 Wi-Fi 代理访问境外站点会失败，测速时把模式切成「规则」或「全局」。
> - 或在支持自定义代理的 App 里填 `http://127.0.0.1:18090`（HTTP）或 `socks5://127.0.0.1:18090`（混合端口）。
> - Magpie 手机版自身也走这个代理：插件「接管 Magpie 全局代理」开启后会写入手机 Magpie 数据目录 `settings.json` 的 `proxy: "http://127.0.0.1:18090"`（Magpie Android 会读取该字段），关闭插件或取消勾选时自动恢复原值。小米 14 Pro 实测开启后手机 Magpie 模型流量均经本机 mihomo 转发。v1.0.3 起会自动区分 Magpie 手机版的**便携数据目录 `files/magpie/data`**（完整版/轻量包）与 **`~/.config/magpie`**（内置 bun 版软链目录），「分流」页能正确读到 `providers.json`。

## 插件配置（可选）

```bash
magpie plugin options <spec 或安装路径> '{"mixedPort":18090,"controllerPort":18091,"autoStart":true,"takeOverMagpie":true,"mode":"rule"}'
```

- `corePath`：自定义 mihomo 可执行文件绝对路径（设置了但文件不存在会直接报错，不会静默换用别的核心）。
- `mixedPort` / `controllerPort`：代理混合端口（默认 `18090`）与外部控制器端口（默认 `18091`）。端口被占时会自动寻找空闲端口。
- 页面内的开关（接管代理、自动启动、模式、节点选择）直接通过本地服务生效，**不会**触发 `magpie.options.set` 重启宿主。

## 隐私与数据存放位置

- 订阅链接、节点凭据、分流配置、`state.json` 只保存在各机器本地的 `~/.config/magpie/flclash-plugin/`，**不会写回仓库**（`page/state.js`、`state.json`、运行日志均已加入 `.gitignore`）。
- 分发包/仓库本身不包含任何预置订阅、节点账号、API Key 或个人路径。
- 仓库不提交 `DSH_PROJECT_RECORD.md` 等本机运维记录（已忽略）。

## 开发与测试

```bash
node --test
```

要求 Node 20+（插件在 Magpie 内置 Bun 运行时中运行；YAML 解析依赖 npm 包 `js-yaml@4.1.0`，`package.json` 已声明依赖，正常 `magpie plugin add` / `bun install` 会自动安装；若无 `node_modules` 则自动使用已缓存或从 jsDelivr 拉取的 UMD 兜底解析器）。

## 参考来源与致谢

本项目是在已有开源工作基础上的移植与再开发，特此说明来源：

### 1. 直接改造自 dsh-flclash（GPL-3.0）
- 上游：`@local/dsh-flclash`（1.1.5-local.1），一个运行在 DeepSeek Harness 内的 FlClash 风格 mihomo 插件。
- 本插件的控制器 [lib/app.mjs](lib/app.mjs) 改编自上游 `host/app.js`，核心封装 [lib/mihomo.js](lib/mihomo.js) 改编自上游 `host/mihomo.js`。
- 随包转发的 `bin/mihomo`、`data/*`、`LICENSE` 与上游 dsh-flclash 中的对应文件一致；`js-yaml` 改为声明在 `package.json` 中的 npm 依赖。

### 2. 第三方组件（详见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)）

| 组件 | 项目 | 许可 | 在本项目中的用途 |
|------|------|------|------------------|
| **FlClash** | https://github.com/chen08209/FlClash | GPL-3.0 | 功能模型（订阅配置、节点选择、延迟测速）与 GeoIP/GeoSite/ASN 数据文件 |
| **mihomo** | https://github.com/MetaCubeX/mihomo | GPL-3.0 | 代理核心（随包 `bin/mihomo` 或首次运行自动下载官方 Release） |
| **js-yaml** | https://github.com/nodeca/js-yaml | MIT | 解析导入的 Clash / Mihomo YAML 配置 |
| **规则/地理数据** | https://github.com/MetaCubeX/meta-rules-dat 、Loyalsoldier/v2ray-rules-dat、MaxMind ASN 等 | 各自许可 | `data/GeoIP.dat`、`GeoSite.dat`、`ASN.mmdb`、`geoip.metadb` |

### 3. 其他参考
- **Magpie 官方插件文档**（https://usemagpie.ai/docs/plugins）：页面桥接协议、插件清单字段（`magpie.page.*`）以及 `magpie plugin add/on/off/options` 用法。
- 本插件的图标 [page/icon.svg](page/icon.svg) 为自绘 SVG，未使用 FlClash 的原始应用图标。

### 许可
- 本项目整体按 **GPL-3.0** 分发，完整文本见 [LICENSE](LICENSE)。
- 如果你分发本插件或其修改版，请保留 `LICENSE` 与 `THIRD-PARTY-NOTICES.md`，并同样以 GPL-3.0 开源。
