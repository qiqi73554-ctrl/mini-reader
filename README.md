# 极简阅读器 · iPhone 可用的离线 TXT 阅读器（PWA）· v3

一个不花钱、不上架 App Store、用 iPhone Safari「添加到主屏幕」就能当 App 用的本地 TXT 阅读器。
纯静态网页，没有后端、没有账号、没有追踪，所有书籍、进度、书签只保存在你自己的手机里。

**在线地址（已部署，HTTPS）：<https://qiqi73554-ctrl.github.io/mini-reader/>**  
**源码仓库：<https://github.com/qiqi73554-ctrl/mini-reader>**

> 仓库已接入 **GitHub Actions 自动部署**：以后把改动推送到 `main`（`site/` 有变化时记得把 `site/sw.js` 的 `VERSION` 加 1），GitHub Pages 会自动重新发布，不需要手动上传。iPhone 上保持联网打开 App → 划掉后台再打开一次即可更新；书架、进度、书签都会保留（同一个网址）。

| 分页阅读（菜单收起） | 阅读菜单与状态栏 | 拖动进度条 | 设置面板 | 搜索 | 书签 |
| --- | --- | --- | --- | --- | --- |
| ![阅读](tests/screenshots/03-reader-day.png) | ![菜单](tests/screenshots/04-reader-chrome.png) | ![进度条](tests/screenshots/13-seek.png) | ![设置](tests/screenshots/09-settings.png) | ![搜索](tests/screenshots/08-search.png) | ![书签](tests/screenshots/07-marks.png) |

> 当前为 **v3**（Service Worker 缓存名 `mini-reader-v3`）：新增**可拖动进度条**与**增强版目录识别**。线上已自动部署，手机端联网打开 App 两次即可更新，本地书架数据不受影响。

## 功能

### 书架
- 导入 TXT：一次可选多本；自动识别 `UTF-8`（含 BOM）、`UTF-16 LE/BE`（带 BOM）、`GBK / GB18030` 编码
- 按最近阅读排序，显示「未读 / 已读 xx% / 已读完」
- 「编辑」可删除书籍（同时清除正文、进度、书签）

### 阅读
- **横向分页排版**：CSS 多列分页，一页一屏，自动适配屏幕宽度（横屏、iPad、桌面浏览器自适应，正文最宽 680px）
- **左右翻页（三种方式）**
  - 点按：屏幕**左 30%** 上一页、**右 30%** 下一页、**中间**呼出/收起菜单
  - 滑动：手指**左滑下一页、右滑上一页**（带跟手拖动、阈值与回弹；拖过约 16% 页宽或甩动足够快即翻页）
  - 键盘 / 滚轮（桌面）：`←` `→` `PageUp` `PageDown` `空格`，或鼠标滚轮垂直滚动
- 翻到书末 / 书末会提示「已经是最后一页 / 第一页」；翻页使用平滑动画
- 正文可长按选择复制；翻页与复制互不干扰
- **可拖动进度条**：底栏滑块 0–100% 对应全书页数，手指拖动时实时预览目标页（页码、章节、进度条、书签图标同步变化），松开即定位到该页并保存进度；触摸被系统中断也会自动提交

### 目录
- 自动识别章节标题（支持前置空格 / `# ※ ★ ◆` 等装饰、`正文` 前缀）：
  - 「第X章 / 回 / 节 / 卷 / 集 / 部 / 篇 / 话 / 幕 / 折 / 册 / 辑」，数字支持阿拉伯数字、全角数字、中文小写与大写（如「第壹佰零捌章」「第 100 章」）
  - 「卷X」；「序章 / 序言 / 序幕 / 楔子 / 引子 / 前言 / 后记 / 尾声 / 终章 / 结语 / 完本感言」；「番外 / 番外篇 / 番外一」；「Chapter N / Part N / Prologue / Epilogue / Preface / Afterword」
- 识别不到章节时整本作为「正文」，不报错
- 目录抽屉：标签上显示章节数量徽标；每章右侧显示起始页码（如 `P.12`，随字号 / 字体 / 行距重排自动更新）
- 卷 / 部 / 集级标题加粗，章级标题缩进，层级一目了然；当前章节高亮并自动滚动到可见；点击章节直达该章起始页；与「书签」共用抽屉，顶部可切换

### 书签
- 顶栏书签图标：点击收藏 / 取消**当前页**书签，图标点亮表示当前页已有书签，并弹出轻提示
- 书签保存：所属章节标题、该页附近正文摘录、阅读进度（百分比）
- 「目录 → 书签」标签列出全部书签：点击跳回原页；可单独删除；空列表有说明文字

### 搜索
- 顶栏放大镜：全文搜索当前书籍正文，边输入边搜（200ms 防抖），按 Enter 立即搜索
- 结果列表显示：章节名 + 上下文摘录，命中关键词高亮
- 点击结果**精确跳转到该词所在的那一页**（通过文本 Range 定位），并回到沉浸阅读
- 无结果提示；结果很多时最多展示前 200 条并给出提示

### 外观与排版（底栏「Aa」打开设置面板）
- **主题**：白 / 黄（羊皮纸）/ 绿（护眼）/ 夜（暗色），立即生效并记住；会同步系统主题色 `theme-color`
- **字体**：宋体 / 黑体 / 楷体（使用系统自带字体：iOS 上为 Songti SC、PingFang SC、Kaiti SC；系统没有楷体时自动回退）
- **字号**：15–30px，`A− / A＋` 调整
- **行距**：紧凑 1.6 / 标准 1.85 / 宽松 2.15
- 调整字号 / 字体 / 行距后自动**重排分页**，并按阅读比例回到原位置，不会跳回开头
- 阅读时在支持的浏览器上尝试保持屏幕常亮（Wake Lock，不支持则自动忽略）

### 阅读进度与状态
- 顶部进度条（2px）：随翻页前进；底栏另有一个可拖动滑块用于快速定位
- 菜单底部状态栏：**当前章节名** + **第 X / Y 页 · 百分比**
- 自动保存阅读进度（IndexedDB），切后台、返回书架、整页重载、离线后都能恢复到原页
- 打开书籍时默认沉浸模式（菜单隐藏）；轻点中间呼出菜单

### 离线 / PWA
- 首次在线打开后，Service Worker 缓存全部静态资源；之后**断网也能从主屏幕启动，打开书架、已导入的书籍、翻页、搜索、改设置**
- 书架数据存在 IndexedDB（库名 `mini-reader`）；设置存在 localStorage（键 `mini-reader-settings-v1`）
- 可添加到主屏幕，独立窗口全屏运行（`display: standalone`），适配刘海 / 灵动岛安全区
- 桌面 / 非独立窗口下在 iPhone Safari 显示「添加到主屏幕」提示

**仍然不做的东西（保持极简）**：EPUB / PDF / MOBI、云同步、导出备份、听书、多端同步、账号。单本文件上限 **20MB**（分页排版的布局安全上限）；不支持 Big5 编码（会乱码）。

## 目录结构

```
文本阅读器/
├─ site/                      ← 要部署的全部文件（只需上传这个文件夹）
│  ├─ index.html
│  ├─ styles.css
│  ├─ app.js                  ← 全部阅读逻辑（分页、手势、目录、书签、搜索、设置）
│  ├─ sw.js                   ← Service Worker（离线缓存）；当前 VERSION = 'v3'
│  ├─ manifest.webmanifest
│  └─ icons/                  ← 应用图标（192 / 512 / maskable / apple-touch）
├─ 极简阅读器-PWA.zip          ← site/ 的压缩包（index.html 位于根目录），可直接上传
├─ tests/                     ← 端到端测试、素材与截图（不需要部署）
│  ├─ e2e.mjs                 ← 90 项断言的端到端测试
│  ├─ make_fixtures.py        ← 生成 3 本不同编码的测试小说
│  ├─ fixtures/
│  └─ screenshots/
├─ tools/
│  ├─ make_icons.py           ← 重新生成图标
│  └─ make_zip.py             ← 重新打包 极简阅读器-PWA.zip
└─ README.md
```

## 部署到 iPhone（免费，约 5 分钟）

PWA 的离线能力（Service Worker）**必须在 HTTPS 网址下**运行，所以不能直接把文件传到手机用 `file://` 打开，也不能用局域网 `http://192.168.x.x`。把 `site/` 放到任意一个支持 HTTPS 的免费静态托管即可，三选一：

> 如果只是想用这个阅读器，**直接用上面的在线地址即可，不需要做任何部署**。以下内容是备选托管方式或想另起站点时用；更新到 GitHub 仓库会自动部署，详见「升级 / 后续优化」。

### 方案 A：Cloudflare Pages（直传无需 Git）
1. 打开 <https://dash.cloudflare.com> 注册/登录免费账号
2. 进入 **Workers & Pages → Create → Pages → Upload assets**（不同时期界面可能是 **Direct Upload / 直接上传**）
3. 填一个项目名（如 `my-reader`），把 **`site` 文件夹**（或 `极简阅读器-PWA.zip`）拖进去，点 **Deploy**
4. 得到形如 `https://my-reader.pages.dev` 的网址，用 iPhone Safari 打开

### 方案 B：GitHub Pages
1. 新建公开仓库，把 `site/` **里面的文件**（`index.html`、`styles.css`、`app.js`、`sw.js`、`manifest.webmanifest` 和 `icons/` 文件夹）上传到仓库根目录
2. 仓库 **Settings → Pages → Build and deployment**：Source 选 `Deploy from a branch`，Branch 选 `main`，目录选 `/(root)`，保存
3. 等 1–2 分钟，得到 `https://<用户名>.github.io/<仓库名>/`，用 iPhone Safari 打开

### 方案 C：Netlify Drop
打开 <https://app.netlify.com/drop>（登录免费账号以长期保留站点），把 `site` 文件夹拖进去，部署完成后用得到的 HTTPS 网址在 iPhone Safari 打开。

> 国内网络环境下各托管平台的可达性因运营商/时段而异，哪个能打开就用哪个。本站点无任何外部依赖，只要能打开一次，之后离线都能用。

### 在 iPhone 上安装
1. 用 **Safari** 打开上面的 HTTPS 网址，等页面加载完（首次会写入离线缓存；可以在主屏幕打开后再断网验证一次）
2. 点底部分享按钮 → **添加到主屏幕** → 确认名称 → 添加
3. 从主屏幕图标打开，就是全屏独立 App；进入「书架 → 导入 TXT」从「文件」里选择小说即可

## 使用说明

- **翻页**：轻点屏幕左侧 1/3 上一页、右侧 1/3 下一页、中间呼出/收起菜单；或左右滑动；桌面用方向键 / 滚轮
- **目录**：点中间 → 顶栏「目录」→ 点章节跳转；「书签」标签查看收藏页
- **书签**：顶栏书签图标点亮 = 当前页已收藏；再点一次取消
- **搜索**：顶栏放大镜 → 输入关键词 → 点结果直接跳到该词所在页
- **设置**：底部「Aa」→ 主题 / 字体 / 字号 / 行距；点空白处关闭
- **数据在哪**：书籍正文、进度、书签存在浏览器 IndexedDB（库名 `mini-reader`），设置存在 localStorage。数据绑定在**部署域名**上：换网址、换浏览器、清理 Safari 网站数据、删除主屏幕图标、使用无痕模式都会导致数据丢失。**不要在无痕模式里用，也不要随意清 Safari 数据。**

## 升级 / 后续优化

**当前仓库已经接入 GitHub Actions 自动部署**，所以更新只有三步：

1. 改动 `site/` 里的文件（或让我来改）；**把 `site/sw.js` 顶部的 `VERSION` 改成新的、没用过的值**（当前 `v3`，下次 `v4`……）
2. 本地验证：`node tests/e2e.mjs` 全过；需要的话 `python tools/make_zip.py` 重新打包
3. `git add -A && git commit -m "..." && git push` → GitHub Actions 自动构建并发布到 <https://qiqi73554-ctrl.github.io/mini-reader/>；在 GitHub 仓库的 **Actions** 页可以看到每次运行
4. iPhone 保持联网打开 App → 等几秒 → 划掉后台再打开一次即可看到新版（这是当前「缓存优先」Service Worker 的特性）

> 注意：Actions 的触发条件配置为 `site/**` 或工作流文件有变化（`.github/workflows/deploy.yml`）。只改 README 不会触发重新部署；只要 `site/` 变了就会自动发布。若手动删改过 Pages 设置，需在仓库 **Settings → Pages** 确认 Source 为 **GitHub Actions**。

如果部署在别处（Cloudflare Pages / Netlify / 自建），或者想手动发布，流程如下：

1. 把 `site/sw.js` 顶部的 `VERSION` 改成**新的、没用过的值**（当前 `v3`，下次改 `v4`……）；否则手机上仍会使用旧缓存
2. 本地验证：`node tests/e2e.mjs`（全过再发布）；需要的话 `python tools/make_zip.py` 重新打包
3. 重新部署到**同一个项目 / 同一个网址**（Cloudflare Pages：Create new deployment 重传 `site` 或 `npx wrangler pages deploy site --project-name=<项目名>`；GitHub Pages：`git push`；Netlify：`npx netlify deploy --prod --dir=site`）
4. iPhone 保持联网，从主屏幕打开 App → 等几秒 → 划掉后台再打开一次，即可看到新版；**书架、进度、书签不受影响**（只要网址不变、数据库版本仍为 1）
5. 不要更换部署域名 / 子路径；不要改 `indexedDB.open('mini-reader', 1)` 的库名与版本（要改结构就把版本号 +1 并写 `onupgradeneeded` 迁移）

## 本地预览与测试

桌面预览（Service Worker 在 `localhost` 可用）：

```powershell
cd site
npx serve .        # 打开提示的 http://localhost 地址
# 或（若已安装 Python）：
python -m http.server 8080
```

直接双击 `site/index.html` 可以看基本功能，但 `file://` 下没有 Service Worker，离线缓存不生效。

端到端测试（需要本机有 Chrome，Node ≥ 18，在 Node 24 上验证；脚本用 Chrome DevTools 协议管道模式驱动无头 Chrome，模拟 iPhone 390×844 视口与触摸事件）：

```powershell
python tests/make_fixtures.py   # 生成 3 本测试小说（UTF-8 / GBK / UTF-16 LE BOM）
node tests/e2e.mjs              # 90 项断言；截图输出到 tests/screenshots/
```

**当前测试结果：90 项全部通过。** 覆盖内容：

- 空书架、安装提示、Service Worker 激活与 v3 离线缓存写入、重载受控
- UTF-8 BOM / UTF-16 BOM / GBK 解码、章节解析（章 / 卷 / 话 / 幕 / Chapter / 大写数字 / 数字空格 / 番外 / 正文前缀 / 卷级层级 / 无标题回退 / 排除正文里的假标题）
- 导入 3 本不同编码小说、书架列表与「未读」状态
- 分页排版：页数、页宽、滚动范围、章节起始页递增、默认字号 / 行距
- 点按翻页（右 / 左 / 连续 / 边界）、**左滑 / 右滑翻页**、小幅拖动回弹、翻页后页码与进度条同步
- 目录打开 / 数量徽标 / 当前章节高亮 / 每章显示 `P.x` 页码 / 点击第四章跳转 / 目录与菜单自动收起
- 书签：添加与点亮、写入 IndexedDB、离开该页熄灭、书签列表内容与徽标、点击跳回、删除、空状态、重新添加
- 搜索：打开与自动聚焦、「风暴」28 处结果与关键词高亮、点击结果后关键词正好落在当前页可见范围、无结果提示、取消回到菜单
- 设置：Aa 面板打开、默认高亮、字号 +2 与位置保持、行距紧凑（1.6 倍）、黑体 / 楷体 / 宋体切换、夜 / 绿 / 羊皮纸 / 白主题与 theme-color、全部还原、遮罩关闭
- 进度条：与当前页同步；`input` 实时预览目标页；`change` 落定并写入 IndexedDB；真实触摸从 30% 拖到约 70% 准确落到目标页
- 进度：翻页后进度与书签写入 IndexedDB、返回书架百分比更新、重新打开恢复原页、书签仍在、整页重载后书籍 / 进度 / 设置 / 书签 / 页码全部保留
- GBK 与 UTF-16 书籍实际打开无乱码、编辑模式删除书籍并同步清理正文
- 断网重载后书架可读、打开书籍分页阅读、离线翻页正常
- 全程无 JS 异常、无 console.error、无网络错误日志

> 说明：端到端测试在 Windows 的无头 Chrome 里完成（触摸事件、iPhone UA 与视口模拟）；iOS Safari 真机上的安装、安全区（刘海 / 灵动岛）、独立窗口以及「左右滑动」的原生手感，需要你装到 iPhone 上最终确认一次。
