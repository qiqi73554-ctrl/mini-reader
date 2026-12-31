/* eslint-disable no-console */
/**
 * 极简阅读器 v2 · 端到端测试
 * 用无头 Chrome + DevTools 协议（管道模式）模拟 iPhone 390×844 视口，真实走一遍：
 * 空书架 → 导入 3 种编码 → 分页阅读 / 点按翻页 / 左右滑动 / 键盘
 * → 目录与书签 → 全文搜索并定位 → 字号/字体/行距/主题设置 → 进度保存与恢复
 * → 重载持久化 → 删除 → 断网离线阅读
 *
 * 运行：node tests/e2e.mjs   （需要本机有 Chrome；可用 CHROME_PATH 环境变量指定）
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', 'site');
const FIXTURES = path.join(__dirname, 'fixtures');
const SHOTS = path.join(__dirname, 'screenshots');
fs.mkdirSync(SHOTS, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------------- 静态文件服务器 ---------------- */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
};

function startServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      try {
        const urlPath = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
        const rel = urlPath === '/' ? '/index.html' : urlPath;
        const file = path.join(ROOT, rel);
        if (!file.startsWith(ROOT)) {
          res.writeHead(403).end();
          return;
        }
        if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
          res.writeHead(404).end('not found');
          return;
        }
        res.writeHead(200, {
          'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
          'Cache-Control': 'no-cache',
        });
        fs.createReadStream(file).pipe(res);
      } catch {
        res.writeHead(500).end();
      }
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
  ].filter(Boolean);
  for (const p of candidates) if (fs.existsSync(p)) return p;
  throw new Error('找不到 Chrome，请设置 CHROME_PATH');
}

/* ---------------- 极简 CDP 客户端（--remote-debugging-pipe） ----------------
 * 本机到 Chrome 调试端口的 TCP 连接可能被安全软件/防火墙拦截，
 * 因此使用 Chrome 官方支持的管道模式：写 fd3、读 fd4，消息以 \0 分隔。
 */
class CDP {
  constructor(child) {
    this.id = 0;
    this.pending = new Map();
    this.handlers = new Map();
    this.events = [];
    this.buf = Buffer.alloc(0);
    this.writeStream = child.stdio[3];
    this.readStream = child.stdio[4];
    this.pageSessionId = null;
  }
  async connect() {
    this.readStream.on('data', (chunk) => {
      this.buf = Buffer.concat([this.buf, chunk]);
      let idx;
      while ((idx = this.buf.indexOf(0)) >= 0) {
        const raw = this.buf.subarray(0, idx).toString('utf8');
        this.buf = this.buf.subarray(idx + 1);
        if (!raw.trim()) continue;
        let msg;
        try {
          msg = JSON.parse(raw);
        } catch {
          continue;
        }
        this.handleMessage(msg);
      }
    });
  }
  handleMessage(msg) {
    if (msg.id && this.pending.has(msg.id)) {
      const { resolve, reject } = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      if (msg.error) reject(new Error(`${msg.error.message} (${JSON.stringify(msg.error.data || '')})`));
      else resolve(msg.result);
    } else if (msg.method) {
      this.events.push(msg);
      const fns = this.handlers.get(msg.method);
      if (fns) fns.forEach((fn) => fn(msg.params));
    }
  }
  send(method, params = {}) {
    const id = ++this.id;
    const payload = { id, method, params };
    if (this.pageSessionId && !method.startsWith('Target.') && !method.startsWith('Browser.')) {
      payload.sessionId = this.pageSessionId;
    }
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.writeStream.write(JSON.stringify(payload) + '\0');
    });
  }
  on(method, fn) {
    if (!this.handlers.has(method)) this.handlers.set(method, []);
    this.handlers.get(method).push(fn);
  }
  close() {
    try {
      this.readStream.removeAllListeners('data');
    } catch {
      /* ignore */
    }
  }
}

/* ---------------- 测试主体 ---------------- */
const problems = [];
const passes = [];

async function main() {
  const server = await startServer();
  const base = `http://127.0.0.1:${server.address().port}/`;

  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mini-reader-e2e-'));
  const chromeLog = path.join(userDir, 'chrome.log');
  const chromeLogFd = fs.openSync(chromeLog, 'w');
  const chrome = spawn(
    findChrome(),
    [
      '--headless=new',
      '--remote-debugging-pipe',
      '--no-sandbox',
      `--user-data-dir=${userDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-crash-reporter',
      '--disable-gpu',
      '--hide-scrollbars',
      '--disable-extensions',
      '--disable-background-networking',
      '--disable-sync',
      '--window-size=390,844',
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', chromeLogFd, 'pipe', 'pipe'] }
  );

  let cdp = null;
  try {
    cdp = new CDP(chrome);
    await cdp.connect();
    let targetId = null;
    const deadline = Date.now() + 20000;
    while (!targetId && Date.now() < deadline) {
      try {
        const t = await cdp.send('Target.createTarget', { url: 'about:blank' });
        targetId = t.targetId;
      } catch {
        await sleep(250);
      }
    }
    if (!targetId) throw new Error('Chrome 调试管道未就绪');
    const attached = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    cdp.pageSessionId = attached.sessionId;

    cdp.on('Runtime.exceptionThrown', (p) => {
      problems.push('pageexception: ' + (p.exceptionDetails?.exception?.description || p.exceptionDetails?.text));
    });
    cdp.on('Runtime.consoleAPICalled', (p) => {
      if (p.type === 'error') problems.push('console.error: ' + p.args.map((a) => a.value || a.description).join(' '));
    });
    cdp.on('Log.entryAdded', (p) => {
      if (p.entry.level === 'error') problems.push('log.error: ' + p.entry.text + ' ' + (p.entry.url || ''));
    });

    const evalJS = async (expression) => {
      const r = await cdp.send('Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
        userGesture: true,
      });
      if (r.exceptionDetails) {
        throw new Error('EVAL ERROR: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text) + '\n  expr: ' + expression.slice(0, 160));
      }
      return r.result.value;
    };

    const waitFor = async (expression, timeout = 8000, label = expression.slice(0, 60)) => {
      const end = Date.now() + timeout;
      let lastErr = null;
      while (Date.now() < end) {
        try {
          if (await evalJS(`Boolean(${expression})`)) return true;
        } catch (e) {
          lastErr = e;
        }
        await sleep(90);
      }
      throw new Error(`TIMEOUT waiting for: ${label}` + (lastErr ? ` (${lastErr.message})` : ''));
    };

    const ok = (name, cond = true, extra = '') => {
      if (!cond) throw new Error(`FAIL: ${name}${extra ? ' — ' + extra : ''}`);
      passes.push(name);
      console.log(`PASS  ${name}${extra ? '  — ' + extra : ''}`);
    };

    const shot = async (name) => {
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(SHOTS, name), Buffer.from(data, 'base64'));
    };

    const tap = async (x, y) => {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1 }] });
      await sleep(40);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await sleep(140);
    };

    const swipe = async (fromX, toX, y = 420, steps = 8, stepMs = 22) => {
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [{ x: fromX, y, id: 1, radiusX: 2, radiusY: 2, force: 1 }],
      });
      for (let i = 1; i <= steps; i++) {
        const x = fromX + ((toX - fromX) * i) / steps;
        await sleep(stepMs);
        await cdp.send('Input.dispatchTouchEvent', {
          type: 'touchMove',
          touchPoints: [{ x, y, id: 1, radiusX: 2, radiusY: 2, force: 1 }],
        });
      }
      await sleep(25);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await sleep(700);
    };

    const reload = async () => {
      await cdp.send('Page.reload', { ignoreCache: false });
      await sleep(180);
      await waitFor(`document.readyState === 'complete'`, 10000, 'reload complete');
      await waitFor(`typeof state !== 'undefined' && !!state.db && !!document.querySelector('#emptyState')`, 9000, 'app booted');
    };

    const snap = () =>
      evalJS(`(() => {
        const s = document.querySelector('#readerScroll');
        return {
          page: state.page,
          totalPages: state.totalPages,
          pageW: state.pageW,
          scrollLeft: s.scrollLeft,
          scrollWidth: s.scrollWidth,
          chapterNow: document.querySelector('#chapterNow').textContent,
          pageInfo: document.querySelector('#pageInfo').textContent,
          chapterStartPages: state.chapterStartPages.slice(),
          chrome: document.querySelector('#reader').classList.contains('chrome-on'),
        };
      })()`);

    const waitSettled = async (page, timeout = 5000) => {
      await waitFor(
        `state.page === ${page} && Math.abs(document.querySelector('#readerScroll').scrollLeft - state.pageW * ${page}) < 1.5`,
        timeout,
        'page ' + page + ' settled'
      );
      await sleep(160);
    };

    // 用 JS 滚动到目标页（仅用于快速搭建测试前置状态，不走手势）
    const gotoPageJS = async (page) => {
      await evalJS(`goToPage(${page}, false)`);
      await sleep(180);
    };

    const clickBook = async (title) =>
      evalJS(`(() => {
        const li = [...document.querySelectorAll('#bookList .book-item')].find(li => li.querySelector('.book-title').textContent === ${JSON.stringify(title)});
        if (!li) return false;
        li.querySelector('.book-open').click();
        return true;
      })()`);

    /* ================= 启动 ================= */
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable');
    await cdp.send('DOM.enable');
    await cdp.send('Network.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
      screenWidth: 390,
      screenHeight: 844,
    });
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
    await cdp.send('Emulation.setUserAgentOverride', {
      userAgent:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
    });

    await cdp.send('Page.navigate', { url: base });
    await sleep(250);
    await waitFor(`document.readyState === 'complete'`, 10000, 'initial load');
    await waitFor(`typeof state !== 'undefined' && !!state.db`, 9000, 'app booted & db open');
    await waitFor(`!document.querySelector('#emptyState').hidden`, 9000, 'empty shelf shown');
    ok('首次打开显示空书架');
    ok('iPhone Safari（非独立窗口）显示添加到主屏幕提示', (await evalJS(`document.querySelector('#installHint').hidden`)) === false);
    await shot('01-empty.png');

    /* ================= Service Worker ================= */
    const swState = await evalJS(
      `(async () => { const reg = await navigator.serviceWorker.ready; return { active: !!reg.active, url: reg.active && reg.active.scriptURL }; })()`
    );
    ok('Service Worker 已激活', swState.active === true, swState.url);
    await waitFor(`!!navigator.serviceWorker.controller`, 5000, 'sw controller');
    const cacheKeys = await evalJS(`caches.keys()`);
    ok('离线缓存已写入（v3）', cacheKeys.includes('mini-reader-v3'), JSON.stringify(cacheKeys));
    await reload();
    await waitFor(`!document.querySelector('#emptyState').hidden`, 9000, 'empty shelf after reload');
    ok('重载后由 Service Worker 接管', (await evalJS(`!!navigator.serviceWorker.controller`)) === true);

    /* ================= 编码 / 章节解析单元检查 ================= */
    const enc = await evalJS(`(() => {
      const e = new TextEncoder();
      const a = decodeBuffer(new Uint8Array([0xEF,0xBB,0xBF, ...e.encode('你好')]).buffer);
      const b = decodeBuffer(new Uint8Array([0xFF,0xFE,0x60,0x4F,0x7D,0x59]).buffer);
      const c = decodeBuffer(new Uint8Array([0xC4,0xE3,0xBA,0xC3]).buffer);
      return [a, b, c];
    })()`);
    ok('解码器：UTF-8 BOM / UTF-16LE BOM / GBK 均正确', JSON.stringify(enc) === JSON.stringify(['你好', '你好', '你好']), JSON.stringify(enc));

    const parsed = await evalJS(`parseChapters('序言部分\\n第一章 开始\\n正文一\\n卷二 风起\\n正文二\\n第5话 番外篇\\n正文三\\nChapter 12 End\\n正文四\\n前言不搭后语的句子')`);
    ok(
      '章节解析：章 / 卷 / 话 / 前言 / 非标题行',
      parsed.length === 5 &&
        parsed[0].title === '' &&
        parsed[1].title === '第一章 开始' &&
        parsed[2].title === '卷二 风起' &&
        parsed[3].title === '第5话 番外篇' &&
        parsed[4].title === 'Chapter 12 End' &&
        parsed[4].body.includes('前言不搭后语'),
      JSON.stringify(parsed.map((c) => c.title))
    );
    const parsedNoHeading = await evalJS(`parseChapters('只是一段没有章节标题的纯文本。\\n第二段。')`);
    ok('无章节标题时整本当「正文」', parsedNoHeading.length === 1 && parsedNoHeading[0].title === '' && parsedNoHeading[0].body.includes('纯文本'));

    const parsed2 = await evalJS(`parseChapters('版权信息\\n序章 雪夜\\n正文A\\n第一章 开始\\n正文B\\n卷二 风起\\n正文C\\n第5话 番外篇\\n正文D\\nChapter 12 End\\n正文E\\n  第 100 章 归来\\n正文F\\n番外一 小剧场\\n正文G\\n第3卷 终章\\n正文H\\n正文 第十章 新开始\\n正文I\\n第壹佰零捌章 大结局\\n正文J\\n前言不搭后语的句子\\n第一章的内容非常精彩。\\n第7幕 尾声来临\\n正文K')`);
    const expectTitles2 = ['', '序章 雪夜', '第一章 开始', '卷二 风起', '第5话 番外篇', 'Chapter 12 End', '第 100 章 归来', '番外一 小剧场', '第3卷 终章', '第十章 新开始', '第壹佰零捌章 大结局', '第7幕 尾声来临'];
    ok(
      '章节识别增强：序章/卷/话/章/Chapter/数字空格/番外/大写数字/幕/正文前缀',
      parsed2.length === expectTitles2.length &&
        JSON.stringify(parsed2.map((c) => c.title)) === JSON.stringify(expectTitles2) &&
        parsed2[3].level === 1 && parsed2[8].level === 1 && parsed2[2].level === 2 &&
        parsed2[10].body.includes('前言不搭后语') && parsed2[10].body.includes('第一章的内容非常精彩'),
      JSON.stringify(parsed2.map((c) => c.title + '/' + c.level))
    );

    /* ================= 导入 ================= */
    const { root } = await cdp.send('DOM.getDocument', { depth: 0 });
    const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: '#fileInput' });
    const fixtureFiles = ['星海之上.txt', '旧时光.txt', '雪国来信.txt'].map((f) => path.join(FIXTURES, f));
    for (const f of fixtureFiles) if (!fs.existsSync(f)) throw new Error('缺少测试素材: ' + f + '（先运行 tests/make_fixtures.py）');
    await cdp.send('DOM.setFileInputFiles', { files: fixtureFiles, nodeId });
    await waitFor(`document.querySelectorAll('#bookList .book-item').length === 3`, 12000, '3 books imported');
    const titles = await evalJS(`[...document.querySelectorAll('.book-title')].map(e => e.textContent).sort()`);
    ok('导入 3 本中文 TXT（UTF-8 / GBK / UTF-16）', JSON.stringify(titles) === JSON.stringify(['旧时光', '星海之上', '雪国来信'].sort()), JSON.stringify(titles));
    ok('新导入书籍显示「未读」', (await evalJS(`[...document.querySelectorAll('.book-meta')].every(e => e.textContent === '未读')`)) === true);
    await shot('02-shelf.png');

    /* ================= 打开书籍 / 分页排版 ================= */
    ok('点击打开《星海之上》', (await clickBook('星海之上')) === true);
    await waitFor(`!document.querySelector('#reader').hidden`, 8000, 'reader open');
    await sleep(450);

    const chapTitles = await evalJS(`state.chapters.map(c => c.title)`);
    ok('识别出 4 个章节', chapTitles.length === 4 && chapTitles[0] === '第一章 启航' && chapTitles[3] === '第四章 归途', JSON.stringify(chapTitles));
    ok('阅读页标题正确', (await evalJS(`document.querySelector('#readerTitle').textContent`)) === '星海之上');

    let st = await snap();
    ok('正文排版为多页（横向分页）', st.totalPages >= 20, `共 ${st.totalPages} 页，页宽 ${st.pageW}px`);
    ok('横向滚动范围覆盖所有页（含最后一页完整边距）', st.scrollWidth >= st.totalPages * st.pageW - 2, `scrollWidth ${st.scrollWidth} vs ${st.totalPages * st.pageW}`);
    ok('打开时位于第 1 页且菜单隐藏', st.page === 0 && Math.abs(st.scrollLeft) < 1 && st.chrome === false);
    ok('底部状态栏：章节与页码', st.chapterNow === '第一章 启航' && st.pageInfo === `第 1 / ${st.totalPages} 页 · 0%`, st.pageInfo);
    ok('默认字号 19px、行距 1.85', (await evalJS(`getComputedStyle(document.querySelector('.chapter-body')).fontSize`)) === '19px' && Math.abs(parseFloat(await evalJS(`getComputedStyle(document.querySelector('.chapter-body')).lineHeight`)) - 19 * 1.85) < 0.2);
    ok('章节起始页递增且首章在第 1 页', st.chapterStartPages.length === 4 && st.chapterStartPages[0] === 0 && st.chapterStartPages[1] > 0 && st.chapterStartPages[2] > st.chapterStartPages[1] && st.chapterStartPages[3] > st.chapterStartPages[2], JSON.stringify(st.chapterStartPages));
    await shot('03-reader-day.png');

    /* ================= 菜单 / 点按翻页 ================= */
    await tap(195, 420);
    await sleep(200);
    st = await snap();
    ok('轻点中间呼出菜单', st.chrome === true);
    await shot('04-reader-chrome.png');

    await tap(195, 420);
    await sleep(200);
    ok('再点中间收起菜单', (await snap()).chrome === false);

    await tap(342, 420);
    await waitSettled(1);
    st = await snap();
    ok('点右侧翻到下一页', st.page === 1 && Math.abs(st.scrollLeft - st.pageW) < 1.5, `page ${st.page} / scrollLeft ${st.scrollLeft}`);
    ok('点按翻页后页码与进度同步', st.pageInfo === `第 2 / ${st.totalPages} 页 · ${Math.round((1 / (st.totalPages - 1)) * 100)}%`, st.pageInfo);
    const fillW = await evalJS(`parseFloat(document.querySelector('#progressFill').style.width)`);
    ok('进度条随翻页前进', fillW > 0 && fillW <= 100, `${fillW.toFixed(1)}%`);

    await tap(342, 420);
    await waitSettled(2);
    ok('连续点按继续翻页', (await snap()).page === 2);

    await tap(48, 420);
    await waitSettled(1);
    ok('点左侧翻回上一页', (await snap()).page === 1);

    /* ================= 左右滑动翻页 ================= */
    await swipe(310, 110);
    await waitSettled(2);
    ok('左滑翻到下一页', (await snap()).page === 2);

    await swipe(80, 290);
    await waitSettled(1);
    ok('右滑翻回上一页', (await snap()).page === 1);

    // 小幅拖动（未过阈值）应回弹到原页
    await swipe(200, 155, 420, 10, 30);
    await waitSettled(1);
    ok('小幅拖动未过阈值则回弹', (await snap()).page === 1);

    /* ================= 目录 ================= */
    await tap(195, 420);
    await sleep(160);
    await evalJS(`document.querySelector('#tocBtn').click()`);
    await sleep(350);
    ok('目录抽屉打开并列出 4 章（带数量徽标）', (await evalJS(`!document.querySelector('#tocPanel').hidden`)) === true && (await evalJS(`document.querySelectorAll('#tocList .toc-item').length`)) === 4 && (await evalJS(`document.querySelector('#tocCount').textContent`)) === '4');
    const tocInfo = await evalJS(`({ active: document.querySelector('#tocList .toc-item.active .toc-title').textContent, pages: [...document.querySelectorAll('#tocList .toc-item')].map(b => b.querySelector('.toc-page').textContent), titles: [...document.querySelectorAll('#tocList .toc-title')].map(e => e.textContent), starts: state.chapterStartPages.slice() })`);
    ok('目录高亮当前章节、显示章节页码', tocInfo.active === '第一章 启航' && JSON.stringify(tocInfo.pages) === JSON.stringify(tocInfo.starts.map((p) => 'P.' + (p + 1))), JSON.stringify(tocInfo));
    await shot('05-toc.png');

    await evalJS(`document.querySelectorAll('#tocList .toc-item')[3].click()`);
    await sleep(400);
    st = await snap();
    ok('点击「第四章 归途」跳转到该章起始页', st.page === st.chapterStartPages[3] && st.chapterNow === '第四章 归途', `page ${st.page} / chapter ${st.chapterNow}`);
    ok('跳转后目录与菜单收起', (await evalJS(`document.querySelector('#tocPanel').hidden`)) === true && st.chrome === false);
    await shot('06-reader-chapter4.png');
    const p4 = st.page;

    /* ================= 书签 ================= */
    await tap(195, 420);
    await sleep(160);
    await evalJS(`document.querySelector('#bookmarkBtn').click()`);
    await sleep(250);
    ok('添加当前页书签（图标点亮 + 提示）', (await evalJS(`document.querySelector('#bookmarkBtn').classList.contains('active') && document.querySelector('#toast').textContent === '已添加书签'`)) === true);
    const bmMeta = await evalJS(`(async () => {
      const tx = state.db.transaction('books', 'readonly');
      const m = await reqAsPromise(tx.objectStore('books').get(state.currentBook.id));
      return { count: (m.bookmarks || []).length, progress: (m.bookmarks || [])[0] && m.bookmarks[0].progress };
    })()`);
    ok('书签进度已写入 IndexedDB', bmMeta.count === 1 && Math.abs(bmMeta.progress - p4 / (st.totalPages - 1)) < 0.002, JSON.stringify(bmMeta));

    // 翻到上一页，书签图标应熄灭
    await tap(195, 420); // 先收起菜单
    await sleep(160);
    await tap(48, 420);
    await waitSettled(p4 - 1);
    ok('离开书签页后书签图标不再点亮', (await evalJS(`document.querySelector('#bookmarkBtn').classList.contains('active')`)) === false);

    // 打开目录面板 → 书签 tab
    await tap(195, 420);
    await sleep(160);
    await evalJS(`document.querySelector('#tocBtn').click()`);
    await sleep(300);
    await evalJS(`document.querySelector('[data-panel-tab="marks"]').click()`);
    await sleep(250);
    const markInfo = await evalJS(`({
      visible: !document.querySelector('#markList').hidden,
      count: document.querySelectorAll('#markList .mark-item').length,
      title: document.querySelector('#markList .mark-title') && document.querySelector('#markList .mark-title').textContent,
      snippet: document.querySelector('#markList .mark-snippet') && document.querySelector('#markList .mark-snippet').textContent,
      badge: document.querySelector('#markCount').textContent,
    })`);
    ok('书签列表显示 1 条并带章节与摘录', markInfo.visible && markInfo.count === 1 && markInfo.title === '第四章 归途' && markInfo.snippet.length > 5 && markInfo.badge === '1', JSON.stringify(markInfo));
    await shot('07-marks.png');

    await evalJS(`document.querySelector('#markList .mark-open').click()`);
    await sleep(400);
    st = await snap();
    ok('点击书签跳回书签所在页', st.page === p4 && st.chrome === false && (await evalJS(`document.querySelector('#tocPanel').hidden`)) === true, `page ${st.page} vs ${p4}`);

    // 再次打开书签列表 → 删除 → 重新添加（供后续持久化校验）
    await tap(195, 420);
    await sleep(160);
    await evalJS(`document.querySelector('#tocBtn').click()`);
    await sleep(300);
    await evalJS(`document.querySelector('[data-panel-tab="marks"]').click()`);
    await sleep(200);
    await evalJS(`document.querySelector('#markList .mark-del').click()`);
    await sleep(250);
    ok('删除书签后显示空提示', (await evalJS(`document.querySelectorAll('#markList .mark-item').length === 0 && !!document.querySelector('#markList .mark-empty')`)) === true);
    ok('删除书签后图标熄灭', (await evalJS(`document.querySelector('#bookmarkBtn').classList.contains('active')`)) === false);
    await evalJS(`document.querySelector('#tocClose').click()`);
    await sleep(250);
    await evalJS(`document.querySelector('#bookmarkBtn').click()`);
    await sleep(250);
    ok('可重新添加书签（持久化用）', (await evalJS(`state.currentBook.bookmarks.length === 1 && document.querySelector('#bookmarkBtn').classList.contains('active')`)) === true);
    await tap(195, 420); // 先收起菜单
    await sleep(160);
    await tap(48, 420);
    await waitSettled(p4 - 1);

    /* ================= 搜索 ================= */
    await tap(195, 420);
    await sleep(160);
    await evalJS(`document.querySelector('#searchBtn').click()`);
    await sleep(350);
    ok('搜索面板打开且菜单收起', (await evalJS(`!document.querySelector('#searchPanel').hidden && !document.querySelector('#reader').classList.contains('chrome-on')`)) === true);
    ok('搜索框自动聚焦', (await evalJS(`document.activeElement === document.querySelector('#searchInput')`)) === true);

    await evalJS(`(() => { const i = document.querySelector('#searchInput'); i.value = '风暴'; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    await waitFor(`document.querySelector('#searchStatus').textContent.includes('找到')`, 4000, 'search done');
    const searchInfo = await evalJS(`({
      status: document.querySelector('#searchStatus').textContent,
      nodes: document.querySelectorAll('#searchList .search-item').length,
      results: state.searchResults.length,
      firstMark: document.querySelector('#searchList mark') && document.querySelector('#searchList mark').textContent,
      first: state.searchResults[0] ? { chapter: state.searchResults[0].chapter, offset: state.searchResults[0].offset, length: state.searchResults[0].length } : null,
      firstCap: document.querySelector('#searchList .search-cap') && document.querySelector('#searchList .search-cap').textContent,
    })`);
    ok('全文搜索「风暴」返回结果并高亮关键词', searchInfo.nodes >= 2 && searchInfo.nodes === searchInfo.results && searchInfo.firstMark === '风暴' && /找到 \d+ 处/.test(searchInfo.status), `${searchInfo.status} / 首条：${searchInfo.firstCap}`);
    await shot('08-search.png');

    const firstRes = searchInfo.first;
    await evalJS(`document.querySelector('#searchList .search-item').click()`);
    await sleep(400);
    const afterSearch = await snap();
    ok('点击搜索结果后关闭搜索面板', (await evalJS(`document.querySelector('#searchPanel').hidden`)) === true && afterSearch.chrome === false);
    const vis = await evalJS(`(() => {
      const sec = state.chapterEls[${firstRes.chapter}];
      const body = sec && sec.querySelector('.chapter-body');
      const node = body && body.firstChild;
      if (!node) return { ok: false, why: 'no text node' };
      const r = document.createRange();
      r.setStart(node, ${firstRes.offset});
      r.setEnd(node, ${firstRes.offset} + ${firstRes.length});
      const rect = r.getBoundingClientRect();
      const W = window.innerWidth;
      return { ok: rect.left >= -1 && rect.left < W && rect.right > 0 && rect.right <= W + 1, left: rect.left, right: rect.right, W, page: state.page };
    })()`);
    ok('跳转后关键词所在位置正好在当前页可见', vis.ok === true, JSON.stringify(vis));

    // 搜索无结果
    await tap(195, 420);
    await sleep(160);
    await evalJS(`document.querySelector('#searchBtn').click()`);
    await sleep(300);
    await evalJS(`(() => { const i = document.querySelector('#searchInput'); i.value = '不存在的词汇xyz'; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    await waitFor(`document.querySelector('#searchStatus').textContent.includes('没有找到')`, 4000, 'search no result');
    ok('搜索无结果时给出提示', (await evalJS(`document.querySelectorAll('#searchList .search-item').length === 0`)) === true);
    await evalJS(`document.querySelector('#searchCancel').click()`);
    await sleep(300);
    ok('取消搜索回到阅读页菜单', (await evalJS(`document.querySelector('#searchPanel').hidden && document.querySelector('#reader').classList.contains('chrome-on')`)) === true);

    /* ================= 设置（在第三章页面上测试布局保持） ================= */
    // 通过目录跳到第三章
    await evalJS(`document.querySelector('#tocBtn').click()`);
    await sleep(300);
    await evalJS(`document.querySelectorAll('#tocList .toc-item')[2].click()`);
    await sleep(450);
    st = await snap();
    ok('跳转到第三章', st.chapterNow === '第三章 群岛' && st.page === st.chapterStartPages[2]);

    await tap(195, 420);
    await sleep(160);
    await evalJS(`document.querySelector('#settingsBtn').click()`);
    await sleep(350);
    ok('点击 Aa 打开设置面板', (await evalJS(`!document.querySelector('#settingsSheet').hidden && !document.querySelector('#settingsMask').hidden`)) === true);
    ok('设置面板默认高亮：白 / 宋体 / 标准行距', (await evalJS(`document.querySelector('[data-theme-btn="day"]').classList.contains('active') && document.querySelector('[data-font-btn="song"]').classList.contains('active') && document.querySelector('[data-lh-btn="normal"]').classList.contains('active')`)) === true);
    await shot('09-settings.png');

    const beforeStyle = await evalJS(`({ total: state.totalPages, ratio: state.page / (state.totalPages - 1), chapter: document.querySelector('#chapterNow').textContent })`);

    // 字号 +2
    await evalJS(`(() => { const b = document.querySelector('#fontUp'); b.click(); b.click(); return true; })()`);
    await sleep(350);
    const afterFont = await evalJS(`({ total: state.totalPages, ratio: state.page / (state.totalPages - 1), chapter: document.querySelector('#chapterNow').textContent, fs: getComputedStyle(document.querySelector('.chapter-body')).fontSize, label: document.querySelector('#fontSizeLabel').textContent, stored: JSON.parse(localStorage.getItem('mini-reader-settings-v1')) })`);
    ok('A＋ 放大字号到 21px 并持久化', afterFont.fs === '21px' && afterFont.label === '21' && afterFont.stored.fontSize === 21);
    ok('改字号后页数变化但阅读位置（比例/章节）保持', afterFont.total > beforeStyle.total && afterFont.chapter === beforeStyle.chapter && Math.abs(afterFont.ratio - beforeStyle.ratio) <= 0.02, `pages ${beforeStyle.total}→${afterFont.total}, ratio ${beforeStyle.ratio.toFixed(3)}→${afterFont.ratio.toFixed(3)}`);

    // 行距：紧凑
    await evalJS(`document.querySelector('[data-lh-btn="compact"]').click()`);
    await sleep(350);
    const afterLh = await evalJS(`({ lh: parseFloat(getComputedStyle(document.querySelector('.chapter-body')).lineHeight), fs: 21, total: state.totalPages, ratio: state.page / (state.totalPages - 1), chapter: document.querySelector('#chapterNow').textContent, stored: JSON.parse(localStorage.getItem('mini-reader-settings-v1')).lineHeight, active: document.querySelector('[data-lh-btn="compact"]').classList.contains('active') })`);
    ok('行距「紧凑」= 1.6 倍并保持位置', Math.abs(afterLh.lh - 21 * 1.6) < 0.25 && afterLh.stored === 'compact' && afterLh.active && afterLh.chapter === beforeStyle.chapter && Math.abs(afterLh.ratio - beforeStyle.ratio) <= 0.025, `lineHeight ${afterLh.lh}px, pages ${afterLh.total}`);

    // 字体：黑体 / 楷体 / 宋体
    await evalJS(`document.querySelector('[data-font-btn="hei"]').click()`);
    await sleep(300);
    const heiFf = await evalJS(`getComputedStyle(document.querySelector('.chapter-body')).fontFamily`);
    ok('字体切换为黑体', heiFf.includes('PingFang SC') && (await evalJS(`document.querySelector('[data-font-btn="hei"]').classList.contains('active') && JSON.parse(localStorage.getItem('mini-reader-settings-v1')).font === 'hei'`)) === true);
    await evalJS(`document.querySelector('[data-font-btn="kai"]').click()`);
    await sleep(300);
    const kaiFf = await evalJS(`getComputedStyle(document.querySelector('.chapter-body')).fontFamily`);
    ok('字体切换为楷体', kaiFf.includes('Kaiti') && (await evalJS(`JSON.parse(localStorage.getItem('mini-reader-settings-v1')).font === 'kai'`)) === true);
    await evalJS(`document.querySelector('[data-font-btn="song"]').click()`);
    await sleep(300);
    const songFf = await evalJS(`getComputedStyle(document.querySelector('.chapter-body')).fontFamily`);
    ok('字体切回宋体', songFf.includes('Songti') && (await evalJS(`JSON.parse(localStorage.getItem('mini-reader-settings-v1')).font === 'song'`)) === true);

    // 主题：夜 / 绿 / 羊皮纸 / 白
    await evalJS(`document.querySelector('[data-theme-btn="night"]').click()`);
    await sleep(450);
    ok('夜间主题生效', (await evalJS(`document.documentElement.dataset.theme`)) === 'night' && (await evalJS(`getComputedStyle(document.body).backgroundColor`)) === 'rgb(16, 18, 21)' && (await evalJS(`document.querySelector('#metaTheme').getAttribute('content')`)) === '#101215');
    await shot('10-reader-night.png');
    await evalJS(`document.querySelector('[data-theme-btn="green"]').click()`);
    await sleep(450);
    ok('护眼绿主题生效', (await evalJS(`document.documentElement.dataset.theme`)) === 'green' && (await evalJS(`getComputedStyle(document.body).backgroundColor`)) === 'rgb(230, 239, 226)' && (await evalJS(`document.querySelector('#metaTheme').getAttribute('content')`)) === '#e6efe2');
    await evalJS(`document.querySelector('[data-theme-btn="sepia"]').click()`);
    await sleep(400);
    ok('羊皮纸主题生效', (await evalJS(`document.documentElement.dataset.theme`)) === 'sepia' && (await evalJS(`getComputedStyle(document.body).backgroundColor`)) === 'rgb(242, 232, 213)');
    await evalJS(`document.querySelector('[data-theme-btn="day"]').click()`);
    await sleep(400);

    // 还原：字号 19、行距标准
    await evalJS(`(() => { const b = document.querySelector('#fontDown'); b.click(); b.click(); return true; })()`);
    await sleep(300);
    await evalJS(`document.querySelector('[data-lh-btn="normal"]').click()`);
    await sleep(350);
    const restored = await evalJS(`({ fs: getComputedStyle(document.querySelector('.chapter-body')).fontSize, lh: parseFloat(getComputedStyle(document.querySelector('.chapter-body')).lineHeight), stored: JSON.parse(localStorage.getItem('mini-reader-settings-v1')), total: state.totalPages, ratio: state.page / (state.totalPages - 1), chapter: document.querySelector('#chapterNow').textContent })`);
    ok('还原默认排版后设置正确', restored.fs === '19px' && Math.abs(restored.lh - 19 * 1.85) < 0.25 && restored.stored.fontSize === 19 && restored.stored.theme === 'day' && restored.stored.font === 'song' && restored.stored.lineHeight === 'normal', JSON.stringify(restored.stored));
    ok('多次重排后仍停留在第三章且位置比例不变', restored.chapter === '第三章 群岛' && Math.abs(restored.ratio - beforeStyle.ratio) <= 0.02, `ratio ${beforeStyle.ratio.toFixed(3)}→${restored.ratio.toFixed(3)}, pages ${restored.total}`);

    await evalJS(`document.querySelector('#settingsMask').click()`);
    await sleep(300);
    ok('点击遮罩关闭设置面板', (await evalJS(`document.querySelector('#settingsSheet').hidden && document.querySelector('#reader').classList.contains('chrome-on')`)) === true);

    /* ================= 进度条拖动定位 ================= */
    // 此时菜单打开，位于第三章起始页附近
    const seekInit = await evalJS(`({ value: Number(document.querySelector('#seekSlider').value), total: state.totalPages, page: state.page, ratio: state.page / (state.totalPages - 1), w: state.pageW, scrollLeft: document.querySelector('#readerScroll').scrollLeft, disabled: document.querySelector('#seekSlider').disabled })`);
    ok('底栏进度条存在且与当前页同步', seekInit.value === Math.round(seekInit.ratio * 1000) && seekInit.disabled === false && Math.abs(seekInit.scrollLeft - seekInit.page * seekInit.w) < 1.5, JSON.stringify(seekInit));

    // 合成 input 事件：拖到约 30% 处实时预览
    await evalJS(`(() => { const s = document.querySelector('#seekSlider'); s.value = '300'; s.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    await sleep(250);
    const seekPreview = await evalJS(`({ page: state.page, total: state.totalPages, scrollLeft: document.querySelector('#readerScroll').scrollLeft, w: state.pageW, info: document.querySelector('#pageInfo').textContent, seeking: state.seeking })`);
    const previewPage = Math.round(0.3 * (seekPreview.total - 1));
    ok('拖动进度条时实时预览目标页', seekPreview.page === previewPage && Math.abs(seekPreview.scrollLeft - previewPage * seekPreview.w) < 1.5 && seekPreview.seeking === true && seekPreview.info.startsWith(`第 ${previewPage + 1} / ${seekPreview.total} 页`), JSON.stringify(seekPreview));

    // 触发 change：落定并保存进度
    await evalJS(`document.querySelector('#seekSlider').dispatchEvent(new Event('change', { bubbles: true }))`);
    await sleep(900);
    const seekDone = await evalJS(`(async () => { const tx = state.db.transaction('books', 'readonly'); const m = await reqAsPromise(tx.objectStore('books').get(state.currentBook.id)); return { page: state.page, total: state.totalPages, seeking: state.seeking, info: document.querySelector('#pageInfo').textContent, val: Number(document.querySelector('#seekSlider').value), progress: m.progress, ratio: state.page / (state.totalPages - 1), scrollLeft: document.querySelector('#readerScroll').scrollLeft, w: state.pageW }; })()`);
    ok('松开后定位到目标页并保存进度', seekDone.seeking === false && Math.abs(seekDone.scrollLeft - seekDone.page * seekDone.w) < 1.5 && Math.abs(seekDone.progress - seekDone.ratio) < 0.002 && seekDone.val === Math.round(seekDone.ratio * 1000) && seekDone.info.startsWith(`第 ${seekDone.page + 1} / `), JSON.stringify(seekDone));
    await shot('13-seek.png');

    // 真实触摸拖动：从当前滑块位置拖到约 70% 处
    const seekRect = await evalJS(`(() => { const r = document.querySelector('#seekSlider').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, val: Number(document.querySelector('#seekSlider').value) }; })()`);
    const trackPad = 9;
    const xAt = (p) => seekRect.x + trackPad + (seekRect.w - trackPad * 2) * p;
    const startSeekX = xAt(seekDone.val / 1000);
    const endSeekX = xAt(0.7);
    const seekY = seekRect.y + seekRect.h / 2;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: startSeekX, y: seekY, id: 1 }] });
    for (let i = 1; i <= 8; i++) {
      const x = startSeekX + ((endSeekX - startSeekX) * i) / 8;
      await sleep(28);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: seekY, id: 1 }] });
    }
    await sleep(50);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await sleep(900);
    const dragged = await evalJS(`({ page: state.page, total: state.totalPages, val: Number(document.querySelector('#seekSlider').value), scrollLeft: document.querySelector('#readerScroll').scrollLeft, w: state.pageW, seeking: state.seeking, info: document.querySelector('#pageInfo').textContent })`);
    const dragTarget = Math.round(0.7 * (dragged.total - 1));
    ok('触摸拖动进度条可定位到约 70% 处', Math.abs(dragged.page - dragTarget) <= 2 && Math.abs(dragged.scrollLeft - dragged.page * dragged.w) < 1.5 && dragged.seeking === false && dragged.info.startsWith(`第 ${dragged.page + 1} / `), JSON.stringify({ ...dragged, dragTarget }));

    /* ================= 进度保存 / 恢复 ================= */
    await tap(195, 420); // 收起菜单
    await sleep(160);
    const beforeProgress = await snap();
    const startPageForProgress = beforeProgress.page;
    const turnDir = startPageForProgress <= beforeProgress.totalPages - 3 ? 1 : -1;
    const targetPage = startPageForProgress + turnDir * 2;
    await tap(turnDir > 0 ? 342 : 48, 420);
    await waitSettled(startPageForProgress + turnDir);
    await tap(turnDir > 0 ? 342 : 48, 420);
    await waitSettled(targetPage);
    await sleep(900);
    const saved = await evalJS(`(async () => {
      const tx = state.db.transaction('books', 'readonly');
      const m = await reqAsPromise(tx.objectStore('books').get(state.currentBook.id));
      return { progress: m.progress, lastReadAt: m.lastReadAt, bookmarks: (m.bookmarks || []).length, total: state.totalPages, page: state.page, ratio: state.page / (state.totalPages - 1), chapter: state.chapters[chapterIndexForPage(state.page)].title };
    })()`);
    ok('翻页后进度与书签写入 IndexedDB', saved.page === targetPage && Math.abs(saved.progress - saved.ratio) < 0.002 && saved.lastReadAt > 0 && saved.bookmarks === 1, `page ${saved.page}/${saved.total}, progress ${saved.progress.toFixed(4)}`);

    await tap(195, 420);
    await sleep(160);
    await evalJS(`document.querySelector('#backBtn').click()`);
    await waitFor(`document.querySelector('#reader').hidden && !document.querySelector('#shelf').hidden`, 8000, 'back to shelf');
    await waitFor(`document.querySelectorAll('#bookList .book-item').length === 3`, 5000, 'shelf rendered');
    await sleep(300);
    const expectedPct = Math.max(1, Math.round(saved.ratio * 100));
    const shelfInfo = await evalJS(`[...document.querySelectorAll('#bookList .book-item')].map(li => ({ title: li.querySelector('.book-title').textContent, meta: li.querySelector('.book-meta').textContent }))`);
    ok('返回书架后首项为《星海之上》且进度更新', shelfInfo[0].title === '星海之上' && shelfInfo[0].meta === `已读 ${expectedPct}%`, JSON.stringify(shelfInfo));
    await shot('11-shelf-progress.png');

    ok('重新打开《星海之上》', (await clickBook('星海之上')) === true);
    await waitFor(`!document.querySelector('#reader').hidden`, 8000, 'reader reopen');
    await sleep(500);
    st = await snap();
    ok('重新打开恢复到上次页码', st.page === targetPage && Math.abs(st.scrollLeft - targetPage * st.pageW) < 1.5 && st.chapterNow === saved.chapter, `page ${st.page}, 期望 ${targetPage}，章节 ${saved.chapter}`);
    ok('重新打开后书签仍在', (await evalJS(`state.currentBook.bookmarks.length === 1`)) === true);

    await tap(195, 420);
    await sleep(160);
    await evalJS(`document.querySelector('#backBtn').click()`);
    await waitFor(`document.querySelector('#reader').hidden && !document.querySelector('#shelf').hidden`, 8000, 'back to shelf 2');
    await sleep(300);

    /* ================= 重载持久化 ================= */
    await reload();
    await waitFor(`document.querySelectorAll('#bookList .book-item').length === 3`, 9000, 'books after reload');
    const shelfAfterReload = await evalJS(`[...document.querySelectorAll('#bookList .book-item')].map(li => ({ title: li.querySelector('.book-title').textContent, meta: li.querySelector('.book-meta').textContent }))`);
    ok('整页重载后书籍与进度仍在', shelfAfterReload[0].title === '星海之上' && shelfAfterReload[0].meta === `已读 ${expectedPct}%`, JSON.stringify(shelfAfterReload));
    const settingsAfterReload = await evalJS(`JSON.parse(localStorage.getItem('mini-reader-settings-v1'))`);
    ok('重载后排版/主题设置仍在', settingsAfterReload.fontSize === 19 && settingsAfterReload.theme === 'day' && settingsAfterReload.font === 'song' && settingsAfterReload.lineHeight === 'normal');

    ok('重载后再次打开《星海之上》', (await clickBook('星海之上')) === true);
    await waitFor(`!document.querySelector('#reader').hidden`, 8000, 'reader reopen 2');
    await sleep(500);
    st = await snap();
    ok('重载后阅读位置与书签仍保留', st.page === targetPage && (await evalJS(`state.currentBook.bookmarks.length === 1`)) === true, `page ${st.page}`);
    await tap(195, 420);
    await sleep(160);
    await evalJS(`document.querySelector('#backBtn').click()`);
    await waitFor(`document.querySelector('#reader').hidden && !document.querySelector('#shelf').hidden`, 8000, 'back to shelf 3');
    await sleep(300);

    /* ================= GBK / UTF-16 实际打开 ================= */
    ok('打开 GBK 书籍《旧时光》', (await clickBook('旧时光')) === true);
    await waitFor(`!document.querySelector('#reader').hidden`, 8000, 'gbk book open');
    await sleep(400);
    const gbk = await evalJS(`({ titles: state.chapters.map(c => c.title), text: document.querySelector('#bookContent').textContent, total: state.totalPages })`);
    ok('GBK 正文正确解码、无乱码', gbk.text.includes('这是用 GBK 编码保存的测试正文') && !gbk.text.includes('\uFFFD') && gbk.titles.length === 2 && gbk.titles[1] === '第二章 后来', JSON.stringify(gbk.titles));
    await tap(195, 420);
    await sleep(160);
    await evalJS(`document.querySelector('#backBtn').click()`);
    await waitFor(`document.querySelector('#reader').hidden && !document.querySelector('#shelf').hidden`, 8000, 'back to shelf 4');
    await sleep(300);

    ok('打开 UTF-16 书籍《雪国来信》', (await clickBook('雪国来信')) === true);
    await waitFor(`!document.querySelector('#reader').hidden`, 8000, 'utf16 book open');
    await sleep(400);
    const u16 = await evalJS(`({ titles: state.chapters.map(c => c.title), text: document.querySelector('#bookContent').textContent, total: state.totalPages })`);
    ok('UTF-16 正文正确解码、无乱码', u16.text.includes('雪国的信在冬天抵达') && !u16.text.includes('\uFFFD') && u16.titles.length === 2 && u16.titles[1] === '第二章 回信', JSON.stringify(u16.titles));
    await tap(195, 420);
    await sleep(160);
    await evalJS(`document.querySelector('#backBtn').click()`);
    await waitFor(`document.querySelector('#reader').hidden && !document.querySelector('#shelf').hidden`, 8000, 'back to shelf 5');
    await sleep(300);

    /* ================= 编辑 / 删除 ================= */
    await evalJS(`document.querySelector('#editBtn').click()`);
    await sleep(250);
    ok('进入编辑模式显示删除按钮', (await evalJS(`document.querySelectorAll('#bookList .book-del').length`)) === 3 && (await evalJS(`document.querySelector('#editBtn').textContent`)) === '完成');
    await evalJS(`window.confirm = () => true`);
    await evalJS(`(() => {
      const li = [...document.querySelectorAll('#bookList .book-item')].find(li => li.querySelector('.book-title').textContent === '旧时光');
      li.querySelector('.book-del').click();
      return true;
    })()`);
    await waitFor(`document.querySelectorAll('#bookList .book-item').length === 2`, 6000, 'book deleted');
    const remaining = await evalJS(`[...document.querySelectorAll('.book-title')].map(e => e.textContent).sort()`);
    ok('删除《旧时光》后剩 2 本', JSON.stringify(remaining) === JSON.stringify(['星海之上', '雪国来信'].sort()), JSON.stringify(remaining));
    const dbCounts = await evalJS(`(async () => {
      const tx = state.db.transaction(['books', 'contents'], 'readonly');
      const b = await reqAsPromise(tx.objectStore('books').getAll());
      const c = await reqAsPromise(tx.objectStore('contents').getAll());
      return { books: b.length, contents: c.length };
    })()`);
    ok('删除同时清理正文，数据库一致', dbCounts.books === 2 && dbCounts.contents === 2, JSON.stringify(dbCounts));
    await evalJS(`document.querySelector('#editBtn').click()`);
    await sleep(250);
    ok('退出编辑模式隐藏删除按钮', (await evalJS(`document.querySelectorAll('#bookList .book-del').length`)) === 0 && (await evalJS(`document.querySelector('#editBtn').textContent`)) === '编辑');

    /* ================= 离线 ================= */
    await cdp.send('Network.emulateNetworkConditions', {
      offline: true,
      latency: 0,
      downloadThroughput: 0,
      uploadThroughput: 0,
    });
    await cdp.send('Page.reload', { ignoreCache: false });
    await sleep(300);
    await waitFor(`document.readyState === 'complete'`, 10000, 'offline reload complete');
    await waitFor(`typeof state !== 'undefined' && !!state.db && document.querySelectorAll('#bookList .book-item').length === 2`, 10000, 'offline shelf rendered');
    ok('断网后重载仍能打开书架', true, 'Service Worker 缓存 + 本地 IndexedDB');
    ok(
      '离线状态下书籍与进度可读',
      (await evalJS(`(() => {
        const li = [...document.querySelectorAll('#bookList .book-item')].find(li => li.querySelector('.book-title').textContent === '星海之上');
        return !!li && li.querySelector('.book-meta').textContent === '已读 ${expectedPct}%';
      })()`)) === true
    );
    await clickBook('星海之上');
    await waitFor(`!document.querySelector('#reader').hidden`, 8000, 'offline open reader');
    await sleep(500);
    const offSt = await snap();
    ok('离线也能打开书籍并分页阅读', offSt.totalPages >= 20 && (await evalJS(`document.querySelector('#bookContent').textContent.includes('深空港的清晨')`)) === true, `${offSt.totalPages} 页`);
    const offBefore = offSt.page;
    await tap(342, 420);
    await waitSettled(Math.min(offBefore + 1, offSt.totalPages - 1));
    ok('离线状态下翻页正常', (await snap()).page === Math.min(offBefore + 1, offSt.totalPages - 1));
    await shot('12-offline.png');
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: -1,
    });

    /* ================= 控制台检查 ================= */
    ok('运行期间无 JS 异常与控制台错误', problems.length === 0, problems.join(' | '));
  } catch (e) {
    console.error('\n✗ ' + e.message);
    if (problems.length) console.error('页面问题记录:\n  ' + problems.join('\n  '));
    try {
      const log = fs.readFileSync(chromeLog, 'utf8');
      if (log.trim()) console.error('Chrome 日志:\n' + log.slice(0, 1200));
    } catch {
      /* ignore */
    }
    process.exitCode = 1;
  } finally {
    if (cdp) cdp.close();
    try {
      chrome.kill();
    } catch {
      /* ignore */
    }
    server.close();
    await sleep(400);
    try {
      fs.rmSync(userDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
    try {
      fs.closeSync(chromeLogFd);
    } catch {
      /* ignore */
    }
  }

  console.log(`\n===== 结果：${passes.length} 项通过${process.exitCode ? '，存在失败项' : '，全部通过'} =====`);
  console.log('截图目录: ' + SHOTS);
}

main();
