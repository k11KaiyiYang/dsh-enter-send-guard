# dsh-enter-send-guard（回车发送控制）

> 让输入框里的 Enter 键听你的：保持原生发送、只换行不发送、或者连按两次才发送。

**English** — A client-side plugin for the DeepSeek Harness (DSH) Web UI that decides what a plain <kbd>Enter</kbd> does in the composer: send natively, insert a newline instead of sending, or require pressing Enter twice.

DSH（DeepSeek Harness）Web 客户端插件，只改变输入框里 **Enter 键**的行为，不碰发送按钮、附件发送和排队/插话逻辑。默认模式等同于原生行为，安装后不会改变任何操作或提示词。注意：未在Mac上测试。由DeepSeek-v4.1-flash-1017自行编写。

你是否常常因为打提示词打了一半误触Enter发送而红温？你是否常常因为写长提示词的时候想换行却不小心发送然后导致浪费Token而苦恼？这个插件就是用来解决这一问题的。

## 功能

| 模式 | Enter | Shift+Enter | Ctrl/Cmd+Enter | 发送按钮 |
| --- | --- | --- | --- | --- |
| **原生行为**（默认） | 发送 | 换行 | 发送 | 不变 |
| **禁用 Enter 发送** | **换行，不发送** | 换行 | 发送 | 不变 |
| **连按两次 Enter 发送** | 第一次不发送并显示提示；时限内第二次发送 | 换行 | 发送 | 不变 |

始终保留的逃生通道：

- `Ctrl+Enter`（macOS 为 `Cmd+Enter`）在任何模式下都**直接发送**，不会被拦截。
- `Shift+Enter` 在任何模式下都是**换行**。
- 发送按钮、附件、排队/插话等宿主行为完全不受影响。

边界情况：

- 输入法组合输入（IME）期间不拦截，Enter 仍用于提交候选词。
- 命令 `/` 或 `@` 提及菜单打开时，Enter 仍交给菜单选择，不会被插件截走。
- 按住 Enter 产生的重复按键（`event.repeat`）不会被误判成「第二次 Enter」。
- 第一次 Enter 之后，继续打字、点击页面、焦点移出输入框、窗口失焦或超时，都会取消待发送状态。

## 安装

这是 DSH 的 **bundle 插件**（清单里带 `dsh.bundle.patch` 与 `dsh.client`，宿主侧是空实现，功能全部在浏览器半侧），通过 `link:` 指向本地仓库目录即可安装，不需要 `npm install`，包内没有运行时依赖。

前提：DSH 需要支持 bundle 插件机制，即 **0.2.2-rc.1 级别**（Cordis 组合 patch、`dsh.client` 清单、以及 `shell.overlay` / `plugins.bundle.config` 两个客户端槽位）。更旧的版本没有这些槽位，插件不会加载。

```powershell
# 安装（把 <profile> 换成你的 profile 名，<仓库路径> 换成插件目录）
dsh plugin --profile <profile> add link:"<仓库路径>"

# 卸载
dsh plugin --profile <profile> remove dsh-enter-send-guard
```

`dsh` 可执行文件的位置取决于安装方式：桌面端安装包通常把它放在安装目录的 `resources/runtime/cli/bin` 下，从源码安装时它可能已经在 `PATH` 里。Windows 下如果路径包含空格，用 `& "<dsh 可执行文件>"` 的形式调用。也可以走宿主插件页的插件管理器（`install_bundle`），传入同一份 `link:` 规格。

安装后刷新一次页面（`Ctrl+R` / `F5`）：宿主半侧的热加载立即生效，浏览器半侧的模块在页面加载时装配。

## 配置

打开 **插件页 → 本插件（回车发送控制）→ 配置卡片**：

| 项目 | 说明 |
| --- | --- |
| Enter 键行为 | 三选一：原生行为 / 禁用 Enter 发送 / 连按两次 Enter 发送 |
| 连按两次的时限 | 0.4–3.0 秒（默认 1.2 秒），超出后重新计数 |
| 显示提示 | 第一次 Enter 后在输入框上方提示「再按一次 Enter 发送」 |

设置保存在浏览器 `localStorage` 的键 `dsh-enter-send-guard/prefs/v1`，内容是 `{ mode, doubleWindowMs, showHint }`；改动立即生效，并在同一浏览器的多个窗口/标签之间同步（`storage` 事件）。清空该站点的浏览器数据会恢复默认值（原生行为）。

因为设置存在浏览器里而不是 profile 配置里，不同浏览器、不同设备之间互不共享。

## 工作原理

1. 在 `document` 的**捕获阶段**监听 `keydown`，只处理命中 `[data-composer-input]`（DSH 输入框的 Lexical `contenteditable`）的**纯 Enter**——不带 `Ctrl` / `Cmd` / `Alt` / `Shift`。
2. 拦截方式是 `preventDefault()` + `stopImmediatePropagation()`，宿主键盘映射根本收不到这次按键，因此不会触发发送。
3. **换行**不是自己往 DOM 里插节点，而是向编辑器根节点派发一次合成的 `Shift+Enter` `KeyboardEvent`。DSH 的 Lexical 键盘处理只读取 `key` / `shiftKey`，于是会走宿主自己的「插入换行」命令——不依赖私有 API，也不会破坏撤销栈。合成事件 `isTrusted === false`，插件自己会忽略它，不会递归拦截。
4. **连按两次**：第一次 Enter 被吞掉并记录时间戳；在时限内再次按下纯 Enter 时不再拦截，交给宿主键盘映射完成正常发送（空闲/排队/插话语义与原生完全一致）。
5. **提示**渲染在官方 `shell.overlay` 浮层里，按输入卡片的位置实时测量定位，带一条倒计时进度条；**配置卡片**注册在官方 `plugins.bundle.config`（key 为包名）。样式使用宿主主题 token（`--dsw-alias-*`），跟随浅色/深色主题。
6. 只监听事件与注册槽位，**不修改宿主源码**，不向输入框注入 DOM，不替换发送按钮。

## 兼容性与限制

- 适配 **DSH 0.2.2-rc.1**。
- 依赖以下 DOM 标记：`data-composer-input`、`data-composer-card`、`data-trigger-menu`、以及发送按钮的 `button[aria-busy]`。DSH 大版本升级后如果这些标记改名，插件会静默不生效（不会让页面报错或崩溃），届时需要复核选择器。
- 只拦截「纯 Enter」。`Ctrl/Cmd+Enter` 始终直接发送，`Shift+Enter` 始终换行，`Alt+Enter` 等其他组合不拦截。
- 命令或 `@` 提及菜单打开时一律放行。
- 提示框位置按输入卡片实时测量；窗口尺寸变化时会隐藏，下一次按 Enter 重新定位。
- 设置是**浏览器级**的（localStorage），不是 profile 级配置。
- 不改变发送按钮、附件发送、排队/插话等宿主行为。
- 这是非官方社区插件，DSH 升级后建议复核一次实际按键效果。

## 开发与测试

只用 Node.js（无第三方依赖）：

```powershell
node --check index.js
node --check client.js
node --test
```

`node --test` 当前 **25 项全部通过**，覆盖：纯决策逻辑（模式、时限、连按判定）、假 DOM 下的按键拦截行为、提示与配置卡片的组件树、以及清单（`package.json` / `cordis.patch.yml` / locale / icon）校验。

页面控制台可用的调试入口：

```js
window.__dshEnterSendGuard.version          // '0.1.0'
window.__dshEnterSendGuard.getPrefs()       // { mode, doubleWindowMs, showHint }
window.__dshEnterSendGuard.updatePrefs({ mode: 'newline' })
window.__dshEnterSendGuard.__test.state()   // 待发送状态与提示可见性
```

## 目录结构

```
dsh-enter-send-guard/
├─ package.json          # bundle patch + dsh.client（web、immediately、inject）
├─ cordis.patch.yml      # 在 profile 组合里插入 enter-send-guard 行
├─ index.js              # 宿主半侧：空 apply（功能全在浏览器端）
├─ client.js             # 浏览器半侧：键位拦截、提示、配置卡片
├─ locale/zh.json、en.json  # 插件管理页的显示名与描述
├─ icon.svg              # 原创图标
├─ tests/                # node:test 单测（25 项）
├─ LICENSE               # MIT
├─ .gitignore
└─ README.md
```

## License

[MIT](LICENSE) © 2026 dsh-enter-send-guard contributors

## 声明

非官方插件，与 DeepSeek 官方无隶属关系；DSH 及其相关商标归其各自所有者。
