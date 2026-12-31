/* =========================================================
   极简阅读器 · app.js（v2）
   本地 TXT 阅读器（PWA）。所有数据只保存在浏览器本机。

   v2 相比 v1：
   - 阅读页改为真正的横向分页排版（CSS 多列 + 横向滚动）
   - 左右点按 / 左右滑动 / 键盘 / 滚轮 翻页
   - 目录与书签双面板、全文搜索并定位到页
   - 主题（白/黄/绿/夜）、字体（宋/黑/楷）、字号、行距
   - 底部状态栏显示当前章节、页码与百分比
   ========================================================= */
'use strict';

/* ---------- 基础工具 ---------- */

const $ = (sel, root = document) => root.querySelector(sel);

const THEME_COLORS = { day: '#f8f6f1', sepia: '#f2e8d5', green: '#e6efe2', night: '#101215' };
const FONT_MIN = 15;
const FONT_MAX = 30;
const LINE_HEIGHTS = { compact: 1.6, normal: 1.85, loose: 2.15 };
const FONT_STACKS = {
  song: '"Songti SC", "STSong", "Noto Serif SC", "Source Han Serif SC", "SimSun", "Times New Roman", serif',
  hei: '-apple-system, "PingFang SC", "Heiti SC", "Microsoft YaHei", "Noto Sans SC", "Helvetica Neue", Arial, sans-serif',
  kai: '"Kaiti SC", "STKaiti", "KaiTi", "BiauKai", "Songti SC", "SimSun", serif',
};
const STORAGE_KEY = 'mini-reader-settings-v1';
const HINT_KEY = 'mini-reader-hinted-v1';
const MAX_FILE_BYTES = 20 * 1024 * 1024; // 单本上限 20MB（分页排版的安全上限）
const MAX_SEARCH_RESULTS = 200;
const MAX_SEARCH_SCAN = 800;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const clamp01 = (v) => clamp(Number(v) || 0, 0, 1);

const settings = (() => {
  const defaults = { fontSize: 19, theme: 'day', font: 'song', lineHeight: 'normal' };
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    const merged = Object.assign(defaults, raw);
    merged.fontSize = Math.round(clamp(Number(merged.fontSize) || defaults.fontSize, FONT_MIN, FONT_MAX));
    if (!THEME_COLORS[merged.theme]) merged.theme = 'day';
    if (!FONT_STACKS[merged.font]) merged.font = 'song';
    if (!LINE_HEIGHTS[merged.lineHeight]) merged.lineHeight = 'normal';
    return merged;
  } catch (e) {
    return defaults;
  }
})();

const state = {
  db: null,
  books: [],
  editing: false,

  // 当前书籍
  currentBook: null,
  chapters: [],
  chapterEls: [],
  chapterStartPages: [],
  lowerBodies: null,

  // 分页
  pageW: 0,
  padX: 24,
  totalPages: 1,
  page: 0,

  // 交互状态
  chromeVisible: false,
  tocOpen: false,
  tocTab: 'toc',
  searchOpen: false,
  settingsOpen: false,
  searchResults: [],
  searchTimer: null,

  // 滚动 / 拖拽
  scrollTick: false,
  scrollIdleTimer: null,
  resizeTimer: null,
  suppressClick: false,
  dragging: false,
  drag: null,
  seeking: false,
  lastWheelAt: 0,

  saveTimer: null,
};

let toastTimer = null;
function toast(msg, ms = 2200) {
  const el = $('#toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), ms);
}

function saveSettings() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch (e) {
    /* 隐私模式等场景忽略 */
  }
}

function applyTheme() {
  document.documentElement.dataset.theme = settings.theme;
  const meta = $('#metaTheme');
  if (meta) meta.setAttribute('content', THEME_COLORS[settings.theme] || THEME_COLORS.day);
  document.querySelectorAll('[data-theme-btn]').forEach((btn) => {
    const on = btn.dataset.themeBtn === settings.theme;
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
}

function applyFontSize(persist = true) {
  document.documentElement.style.setProperty('--fs', settings.fontSize + 'px');
  const label = $('#fontSizeLabel');
  if (label) label.textContent = String(settings.fontSize);
  if (persist) saveSettings();
}

function applyTypography() {
  const root = document.documentElement;
  root.style.setProperty('--read-font', FONT_STACKS[settings.font] || FONT_STACKS.song);
  root.style.setProperty('--lh', String(LINE_HEIGHTS[settings.lineHeight] || LINE_HEIGHTS.normal));
  document.querySelectorAll('[data-font-btn]').forEach((btn) => {
    const on = btn.dataset.fontBtn === settings.font;
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
  document.querySelectorAll('[data-lh-btn]').forEach((btn) => {
    const on = btn.dataset.lhBtn === settings.lineHeight;
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
}

function makeId() {
  if (window.crypto && typeof window.crypto.randomUUID === 'function') {
    return window.crypto.randomUUID();
  }
  return 'b' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
}

/* =========================================================
   IndexedDB：books（元数据）+ contents（正文）
   ========================================================= */

function openDB() {
  return new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open('mini-reader', 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('books')) db.createObjectStore('books', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('contents')) db.createObjectStore('contents', { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('db open failed'));
    req.onblocked = () => reject(new Error('db blocked'));
  });
}

function reqAsPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('tx error'));
    tx.onabort = () => reject(tx.error || new Error('tx aborted'));
  });
}

async function getAllBooks() {
  const tx = state.db.transaction('books', 'readonly');
  return reqAsPromise(tx.objectStore('books').getAll());
}

async function getBookWithContent(id) {
  const tx = state.db.transaction(['books', 'contents'], 'readonly');
  const metaP = reqAsPromise(tx.objectStore('books').get(id));
  const textP = reqAsPromise(tx.objectStore('contents').get(id));
  const [meta, content] = await Promise.all([metaP, textP]);
  if (!meta || !content || typeof content.text !== 'string') return null;
  return { meta, text: content.text };
}

async function addBookToDB(meta, text) {
  const tx = state.db.transaction(['books', 'contents'], 'readwrite');
  tx.objectStore('books').put(meta);
  tx.objectStore('contents').put({ id: meta.id, text });
  await txDone(tx);
}

async function saveMeta(meta) {
  if (!state.db) return;
  try {
    const tx = state.db.transaction('books', 'readwrite');
    tx.objectStore('books').put(meta);
    await txDone(tx);
  } catch (e) {
    /* 保存失败不打断阅读 */
  }
}

async function deleteBookFromDB(id) {
  const tx = state.db.transaction(['books', 'contents'], 'readwrite');
  tx.objectStore('books').delete(id);
  tx.objectStore('contents').delete(id);
  await txDone(tx);
}

/* =========================================================
   文本解码：UTF-8 / UTF-16（BOM）/ GB18030（兼容 GBK、GB2312）
   ========================================================= */

function decodeBuffer(buffer) {
  const bytes = new Uint8Array(buffer);
  if (bytes.length === 0) return '';

  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(bytes.subarray(3));
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  }

  // 无 BOM：先严格按 UTF-8 解码，失败则按 GB18030（GBK 超集）
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch (e) {
    /* fall through */
  }
  try {
    return new TextDecoder('gb18030').decode(bytes);
  } catch (e) {
    /* fall through */
  }
  return new TextDecoder('utf-8').decode(bytes);
}

/* =========================================================
   章节解析
   ========================================================= */

const NUM_CHARS = '0-9０-９零〇○一二三四五六七八九十百千万两壹贰叁肆伍陆柒捌玖拾佰仟';
const UNIT_CHARS = '章回节卷集部篇话幕折册辑';
const HEADING_SOURCE =
  '^[ \\t\\u3000#※★☆◆◇■□▶►●·•▌]{0,8}' +
  '(?:正文[ \\t\\u3000]+)?' +
  '((?:' +
  '第[ \\t\\u3000]{0,2}[' + NUM_CHARS + ']{1,14}[ \\t\\u3000]{0,2}[' + UNIT_CHARS + '][^\\n]{0,36}' +
  '|卷[ \\t\\u3000]{0,2}[' + NUM_CHARS + ']{1,6}(?:[ \\t\\u3000:：·、.．\\-—]+[^\\n]{0,36})?' +
  '|(?:序章|序言|序幕|楔子|引子|前言|后记|尾声|终章|结语|完本感言)(?:[ \\t\\u3000:：·、.．\\-—]+[^\\n]{0,36})?' +
  '|番外(?:篇)?(?:[ \\t\\u3000:：·、.．\\-—]*[' + NUM_CHARS + ']{0,4})?(?:[ \\t\\u3000:：·、.．\\-—]+[^\\n]{0,36})?' +
  '|(?:Chapter|CHAPTER|Part|PART)[ \\t]+\\d{1,4}(?:[ \\t:：.．\\-—]+[^\\n]{0,36})?' +
  '|(?:Prologue|Epilogue|Preface|Afterword)(?:[ \\t:：.．\\-—]+[^\\n]{0,36})?' +
  '))[ \\t\\u3000]*$';

const VOLUME_RE = new RegExp(
  '^(?:第[ \\t\\u3000]{0,2}[' + NUM_CHARS + ']{1,14}[ \\t\\u3000]{0,2}[卷部集季册辑]|卷[ \\t\\u3000]{0,2}[' + NUM_CHARS + ']{1,6})'
);

function chapterLevel(title) {
  return title && VOLUME_RE.test(title) ? 1 : 2;
}

function parseChapters(raw) {
  const text = String(raw).replace(/\r\n?/g, '\n').replace(/^\uFEFF/, '');
  const re = new RegExp(HEADING_SOURCE, 'gim');
  const marks = [];
  let m;
  while ((m = re.exec(text))) {
    const title = String(m[1] || '').replace(/[ \t\u3000]+/g, ' ').trim();
    if (!title || title.length > 48) continue;
    if (/[。！？；，、,.!?;：:]$/.test(title)) continue;
    if (/[。；;]/.test(title)) continue;
    marks.push({ start: m.index, end: m.index + m[0].length, title });
    if (marks.length >= 4000) break;
  }

  if (marks.length === 0) {
    return [{ title: '', body: text.trim() }];
  }

  const chapters = [];
  if (marks[0].start > 0) {
    const pre = text.slice(0, marks[0].start).trim();
    if (pre) chapters.push({ title: '', body: pre, level: 2 });
  }
  for (let i = 0; i < marks.length; i++) {
    const cur = marks[i];
    const next = marks[i + 1];
    const body = text
      .slice(cur.end, next ? next.start : text.length)
      .replace(/^\n+/, '')
      .trimEnd();
    chapters.push({ title: cur.title, body, level: chapterLevel(cur.title) });
  }
  return chapters;
}

/* =========================================================
   书架
   ========================================================= */

async function renderShelf() {
  let books = [];
  try {
    if (state.db) books = await getAllBooks();
  } catch (e) {
    toast('无法读取本地书架');
  }
  books.sort((a, b) => (b.lastReadAt || b.addedAt || 0) - (a.lastReadAt || a.addedAt || 0));
  state.books = books;

  const list = $('#bookList');
  const empty = $('#emptyState');
  const editBtn = $('#editBtn');
  list.innerHTML = '';
  empty.hidden = books.length > 0;
  editBtn.hidden = books.length === 0;
  editBtn.textContent = state.editing ? '完成' : '编辑';
  $('#shelf').classList.toggle('editing', state.editing);

  for (const b of books) {
    const li = document.createElement('li');
    li.className = 'book-item';
    li.dataset.id = b.id;

    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'book-open';

    const title = document.createElement('span');
    title.className = 'book-title';
    title.textContent = b.title || '未命名';

    const meta = document.createElement('span');
    meta.className = 'book-meta';
    const p = clamp01(Number(b.progress) || 0);
    const pct = Math.round(p * 100);
    meta.textContent = p >= 0.999 ? '已读完' : p > 0 ? `已读 ${Math.max(1, pct)}%` : '未读';

    open.append(title, meta);
    li.append(open);

    if (state.editing) {
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'book-del';
      del.dataset.del = b.id;
      del.textContent = '删除';
      li.append(del);
    }
    list.append(li);
  }
}

async function handleFiles(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return;

  if (!state.db) {
    toast('本地存储不可用，无法导入');
    return;
  }

  let ok = 0;
  let failed = 0;
  for (const file of files) {
    try {
      if (file.size > MAX_FILE_BYTES) throw new Error('too large');
      const buf = await file.arrayBuffer();
      const text = decodeBuffer(buf).trim();
      if (!text) throw new Error('empty');
      const title = String(file.name || '未命名').replace(/\.[^.]+$/, '').trim() || '未命名';
      const now = Date.now();
      const meta = {
        id: makeId(),
        title,
        chars: text.length,
        addedAt: now,
        lastReadAt: 0,
        progress: 0,
        bookmarks: [],
      };
      await addBookToDB(meta, text);
      ok += 1;
    } catch (e) {
      failed += 1;
    }
  }

  if (ok > 0) {
    state.editing = false;
    toast(failed > 0 ? `已导入 ${ok} 本，${failed} 本失败` : `已导入 ${ok} 本`);
    requestPersistence();
  } else {
    toast('导入失败：文件无法读取、为空或超过 20MB');
  }
  await renderShelf();
}

function requestPersistence() {
  try {
    if (navigator.storage && typeof navigator.storage.persist === 'function') {
      navigator.storage.persist().catch(() => {});
    }
  } catch (e) {
    /* ignore */
  }
}

/* =========================================================
   阅读页：元素引用与开关
   ========================================================= */

const readerEl = () => $('#reader');
const shelfEl = () => $('#shelf');
const scrollEl = () => $('#readerScroll');
const contentEl = () => $('#bookContent');

function isReaderOpen() {
  return !readerEl().hidden;
}

function setChrome(on) {
  state.chromeVisible = !!on;
  readerEl().classList.toggle('chrome-on', !!on);
}

/* ---------- 阅读时保持屏幕常亮（支持的浏览器上生效，不支持则自动忽略） ---------- */

let wakeLock = null;

async function acquireWakeLock() {
  try {
    if (!('wakeLock' in navigator) || !isReaderOpen() || wakeLock) return;
    wakeLock = await navigator.wakeLock.request('screen');
    wakeLock.addEventListener('release', () => {
      wakeLock = null;
    });
  } catch (e) {
    wakeLock = null;
  }
}

function releaseWakeLock() {
  try {
    if (wakeLock) {
      wakeLock.release();
      wakeLock = null;
    }
  } catch (e) {
    /* ignore */
  }
}

/* ---------- 分页几何与测量 ---------- */

function applyGeometry() {
  const s = scrollEl();
  const W = Math.max(200, s.clientWidth || window.innerWidth);
  const colW = Math.min(680, Math.max(180, W - 48));
  const padX = (W - colW) / 2;
  s.style.setProperty('--page-w', gPx(W));
  s.style.setProperty('--col-w', gPx(colW));
  s.style.setProperty('--col-gap', gPx(padX * 2));
  s.style.setProperty('--page-pad-x', gPx(padX));
  state.pageW = W;
  state.padX = padX;
}
function gPx(n) {
  return (Math.round(n * 100) / 100) + 'px';
}

function measurePages() {
  const s = scrollEl();
  const W = state.pageW;
  const sl = s.scrollLeft;
  let maxRight = 0;
  for (let i = state.chapterEls.length - 1; i >= 0; i--) {
    const sec = state.chapterEls[i];
    const bodyEl = sec.querySelector('.chapter-body');
    if (bodyEl && bodyEl.textContent) {
      const r = document.createRange();
      r.selectNodeContents(bodyEl);
      const rects = r.getClientRects();
      for (let k = rects.length - 1; k >= 0; k--) {
        const rr = rects[k];
        if (rr.width > 0 || rr.height > 0) {
          maxRight = Math.max(maxRight, rr.right + sl);
          break;
        }
      }
    }
    const sr = sec.getBoundingClientRect();
    if (sr.width > 0 || sr.height > 0) maxRight = Math.max(maxRight, sr.right + sl);
    if (maxRight > 0) break;
  }
  if (maxRight <= 0) return 1;
  return Math.max(1, Math.floor((maxRight - 1) / W) + 1);
}

function computeChapterStarts() {
  const s = scrollEl();
  const sl = s.scrollLeft;
  const W = state.pageW;
  const total = state.totalPages;
  return state.chapterEls.map((sec) => {
    const relX = sec.getBoundingClientRect().left + sl;
    return clamp(Math.round((relX - state.padX) / W), 0, total - 1);
  });
}

function chapterIndexForPage(page) {
  const starts = state.chapterStartPages;
  let idx = 0;
  for (let i = 0; i < starts.length; i++) {
    if (starts[i] <= page) idx = i;
    else break;
  }
  return idx;
}

function pageToRatio(page) {
  const max = state.totalPages - 1;
  if (max <= 0) return 1;
  return clamp01(page / max);
}

function ratioToPage(ratio) {
  const max = state.totalPages - 1;
  if (max <= 0) return 0;
  return clamp(Math.round(clamp01(ratio) * max), 0, max);
}

function currentRatio() {
  const max = state.totalPages - 1;
  if (max <= 0) return pageToRatio(0);
  const W = state.pageW || 1;
  return clamp01(scrollEl().scrollLeft / W / max);
}

/* ---------- 保存进度 ---------- */

function scheduleSave() {
  clearTimeout(state.saveTimer);
  state.saveTimer = setTimeout(() => {
    state.saveTimer = null;
    if (state.currentBook) saveMeta(state.currentBook);
  }, 500);
}

function flushSave() {
  clearTimeout(state.saveTimer);
  state.saveTimer = null;
  const cur = state.currentBook;
  if (cur && state.db) return saveMeta(cur);
  return Promise.resolve();
}

/* ---------- 页面 UI 刷新 ---------- */

function updateProgressFill() {
  const fill = $('#progressFill');
  if (!fill) return;
  const W = state.pageW || 1;
  const total = Math.max(1, state.totalPages);
  const pos = clamp(scrollEl().scrollLeft / W, 0, total - 1);
  fill.style.width = (clamp((pos + 1) / total, 0, 1) * 100).toFixed(2) + '%';
}

function updatePageUI(syncSlider = true) {
  const total = state.totalPages;
  const page = clamp(state.page, 0, total - 1);
  const ratio = pageToRatio(page);
  const info = $('#pageInfo');
  if (info) info.textContent = `第 ${page + 1} / ${total} 页 · ${Math.round(ratio * 100)}%`;
  const chIdx = chapterIndexForPage(page);
  const ch = state.chapters[chIdx];
  const chTitle = $('#chapterNow');
  if (chTitle) chTitle.textContent = (ch && ch.title) || '正文';
  const fill = $('#progressFill');
  if (fill) fill.style.width = ((page + 1) / Math.max(1, total) * 100).toFixed(2) + '%';
  const slider = $('#seekSlider');
  if (slider) {
    if (syncSlider) {
      const sv = Math.round(ratio * 1000);
      if (Number(slider.value) !== sv) slider.value = String(sv);
      slider.style.setProperty('--seek-p', (ratio * 100).toFixed(1) + '%');
    }
    slider.disabled = total <= 1;
    slider.setAttribute('aria-valuetext', `第 ${page + 1} 页，共 ${total} 页`);
  }
  updateBookmarkIcon();
}

function updateBookmarkIcon() {
  const btn = $('#bookmarkBtn');
  if (!btn) return;
  const cur = state.currentBook;
  const marks = (cur && Array.isArray(cur.bookmarks)) ? cur.bookmarks : [];
  const has = marks.some((b) => bookmarkPage(b) === state.page);
  btn.classList.toggle('active', has);
  btn.setAttribute('aria-pressed', has ? 'true' : 'false');
  btn.setAttribute('aria-label', has ? '取消当前页书签' : '添加当前页书签');
}

function onPageSettled(save = true) {
  const s = scrollEl();
  const W = state.pageW || 1;
  state.page = clamp(Math.round(s.scrollLeft / W), 0, Math.max(0, state.totalPages - 1));
  updatePageUI();
  const cur = state.currentBook;
  if (!cur) return;
  cur.progress = pageToRatio(state.page);
  cur.lastReadAt = Date.now();
  if (save) scheduleSave();
}

/* ---------- 布局（打开、换字号、旋转屏幕时调用） ---------- */

function layoutBook(opts = {}) {
  if (!state.currentBook) return;
  const s = scrollEl();
  clearTimeout(state.scrollIdleTimer);
  const keep = opts.ratio !== undefined ? clamp01(opts.ratio) : currentRatio();

  applyGeometry();
  const pages = measurePages();
  state.totalPages = Math.max(1, pages);
  state.chapterStartPages = computeChapterStarts();

  let page;
  if (opts.page !== undefined) page = opts.page;
  else page = state.totalPages <= 1 ? 0 : Math.round(keep * (state.totalPages - 1));
  page = clamp(page, 0, state.totalPages - 1);

  s.scrollLeft = page * state.pageW;
  state.page = page;
  onPageSettled(false);
  flushSave();
}

/* ---------- 打开 / 关闭书籍 ---------- */

async function openBook(id) {
  if (!state.db) {
    toast('本地存储不可用');
    return;
  }
  let data = null;
  try {
    data = await getBookWithContent(id);
  } catch (e) {
    toast('打开失败');
    return;
  }
  if (!data) {
    toast('这本书的内容丢失了');
    await renderShelf();
    return;
  }

  const meta = data.meta;
  meta.bookmarks = Array.isArray(meta.bookmarks) ? meta.bookmarks.filter((b) => b && typeof b === 'object') : [];

  state.currentBook = meta;
  state.chapters = parseChapters(data.text);
  state.lowerBodies = null;
  state.searchResults = [];

  const frag = document.createDocumentFragment();
  state.chapterEls = [];
  state.chapters.forEach((ch, i) => {
    const sec = document.createElement('section');
    sec.className = 'chapter';
    sec.dataset.chapter = String(i);
    if (ch.title) {
      const h = document.createElement('h2');
      h.className = 'chapter-title';
      h.textContent = ch.title;
      sec.append(h);
    }
    const body = document.createElement('div');
    body.className = 'chapter-body';
    body.textContent = ch.body;
    sec.append(body);
    frag.append(sec);
    state.chapterEls.push(sec);
  });

  const c = contentEl();
  c.innerHTML = '';
  c.append(frag);

  $('#readerTitle').textContent = meta.title || '未命名';

  // 复位所有浮层
  hideToc();
  hideSearch();
  hideSettings();
  setChrome(false);
  state.seeking = false;

  shelfEl().hidden = true;
  readerEl().hidden = false;

  applyTypography();
  applyFontSize(false);

  // 先滚到 0，避免沿用上一本书的偏移
  scrollEl().scrollLeft = 0;
  layoutBook({ ratio: clamp01(Number(meta.progress) || 0) });
  acquireWakeLock();

  let hinted = false;
  try {
    hinted = localStorage.getItem(HINT_KEY) === '1';
  } catch (e) {
    /* ignore */
  }
  if (!hinted) {
    toast('轻点中间显示菜单，左右两侧或滑动翻页', 3200);
    try {
      localStorage.setItem(HINT_KEY, '1');
    } catch (e) {
      /* ignore */
    }
  }
}

async function closeBook() {
  if (!state.currentBook) return;
  const cur = state.currentBook;
  cur.progress = pageToRatio(state.page);
  cur.lastReadAt = Date.now();

  clearTimeout(state.scrollIdleTimer);
  state.drag = null;
  state.dragging = false;
  state.seeking = false;
  releaseWakeLock();
  hideToc();
  hideSearch();
  hideSettings();
  await flushSave();

  state.currentBook = null;
  state.chapters = [];
  state.chapterEls = [];
  state.chapterStartPages = [];
  state.lowerBodies = null;
  state.searchResults = [];
  state.totalPages = 1;
  state.page = 0;
  contentEl().innerHTML = '';
  scrollEl().scrollLeft = 0;
  readerEl().hidden = true;
  shelfEl().hidden = false;
  await renderShelf();
}

/* ---------- 翻页 ---------- */

function goToPage(n, animate = false) {
  if (!state.currentBook) return;
  n = clamp(n, 0, state.totalPages - 1);
  const s = scrollEl();
  const target = n * state.pageW;
  const targetChanged = n !== state.page;
  state.page = n;

  if (Math.abs(s.scrollLeft - target) < 1) {
    if (targetChanged) onPageSettled();
    return;
  }
  if (animate) {
    try {
      s.scrollTo({ left: target, behavior: 'smooth' });
    } catch (e) {
      s.scrollLeft = target;
    }
  } else {
    s.scrollLeft = target;
    onPageSettled();
  }
}

function turnPage(dir) {
  if (!state.currentBook || state.tocOpen || state.searchOpen || state.settingsOpen) return;
  const target = state.page + dir;
  if (target < 0) {
    toast('已经是第一页');
    return;
  }
  if (target > state.totalPages - 1) {
    toast('已经是最后一页');
    return;
  }
  goToPage(target, true);
}

function onScrollIdle() {
  if (!isReaderOpen() || state.dragging || state.seeking || !state.currentBook) return;
  const s = scrollEl();
  const W = state.pageW || 1;
  const near = clamp(Math.round(s.scrollLeft / W), 0, state.totalPages - 1) * W;
  if (Math.abs(s.scrollLeft - near) > 1.5) {
    try {
      s.scrollTo({ left: near, behavior: 'smooth' });
    } catch (e) {
      s.scrollLeft = near;
    }
  }
  onPageSettled();
}

/* ---------- 字号 / 字体 / 行距 ---------- */

function changeFontSize(delta) {
  if (!isReaderOpen()) return;
  const next = clamp(settings.fontSize + delta, FONT_MIN, FONT_MAX);
  if (next === settings.fontSize) return;
  const ratio = currentRatio();
  settings.fontSize = next;
  applyFontSize(true);
  layoutBook({ ratio });
}

function setFont(key) {
  if (!isReaderOpen() || !FONT_STACKS[key] || settings.font === key) return;
  const ratio = currentRatio();
  settings.font = key;
  saveSettings();
  applyTypography();
  layoutBook({ ratio });
}

function setLineHeight(key) {
  if (!isReaderOpen() || !LINE_HEIGHTS[key] || settings.lineHeight === key) return;
  const ratio = currentRatio();
  settings.lineHeight = key;
  saveSettings();
  applyTypography();
  layoutBook({ ratio });
}

/* =========================================================
   浮层：目录 / 书签 / 搜索 / 设置
   ========================================================= */

function hideToc() {
  const mask = $('#tocMask');
  const panel = $('#tocPanel');
  if (mask) mask.hidden = true;
  if (panel) panel.hidden = true;
  state.tocOpen = false;
}

function hideSearch() {
  const panel = $('#searchPanel');
  if (panel) panel.hidden = true;
  state.searchOpen = false;
  state.searchResults = [];
  clearTimeout(state.searchTimer);
  const input = $('#searchInput');
  if (input) {
    try {
      input.blur();
    } catch (e) {
      /* ignore */
    }
  }
}

function hideSettings() {
  const mask = $('#settingsMask');
  const sheet = $('#settingsSheet');
  if (mask) mask.hidden = true;
  if (sheet) sheet.hidden = true;
  state.settingsOpen = false;
}

/* ---------- 目录 / 书签 ---------- */

function openToc(tab) {
  if (!isReaderOpen()) return;
  hideSearch();
  hideSettings();
  setChrome(true);
  $('#tocMask').hidden = false;
  $('#tocPanel').hidden = false;
  state.tocOpen = true;
  showTocTab(tab || 'toc');
}

function closeToc(showChrome) {
  hideToc();
  if (showChrome !== undefined && isReaderOpen()) setChrome(showChrome);
}

function showTocTab(tab) {
  state.tocTab = tab === 'marks' ? 'marks' : 'toc';
  document.querySelectorAll('[data-panel-tab]').forEach((btn) => {
    const on = btn.dataset.panelTab === state.tocTab;
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  const tocList = $('#tocList');
  const markList = $('#markList');
  if (state.tocTab === 'toc') {
    tocList.hidden = false;
    markList.hidden = true;
    renderTocList();
    highlightCurrentChapter(true);
  } else {
    tocList.hidden = true;
    markList.hidden = false;
    renderMarkList();
  }
}

function renderTocList() {
  const list = $('#tocList');
  list.innerHTML = '';
  const idx = chapterIndexForPage(state.page);
  const countEl = $('#tocCount');
  if (countEl) {
    countEl.textContent = String(state.chapters.length);
    countEl.hidden = state.chapters.length === 0;
  }
  state.chapters.forEach((ch, i) => {
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'toc-item level-' + (ch.level === 1 ? 1 : 2) + (i === idx ? ' active' : '');
    btn.dataset.chapter = String(i);
    const t = document.createElement('span');
    t.className = 'toc-title';
    t.textContent = ch.title || '正文';
    const p = document.createElement('span');
    p.className = 'toc-page';
    const start = state.chapterStartPages[i] !== undefined ? state.chapterStartPages[i] : 0;
    p.textContent = 'P.' + (start + 1);
    btn.append(t, p);
    li.append(btn);
    list.append(li);
  });
}

function highlightCurrentChapter(scrollIntoView = false) {
  if (state.tocTab !== 'toc') return;
  const idx = chapterIndexForPage(state.page);
  const items = document.querySelectorAll('#tocList .toc-item');
  let active = null;
  items.forEach((el) => {
    const on = Number(el.dataset.chapter) === idx;
    el.classList.toggle('active', on);
    if (on) active = el;
  });
  if (scrollIntoView && active) {
    try {
      active.scrollIntoView({ block: 'center' });
    } catch (e) {
      /* ignore */
    }
  }
}

function bookmarkPage(b) {
  const total = state.totalPages;
  if (total <= 1) return 0;
  return clamp(Math.round(clamp01(Number(b.progress) || 0) * (total - 1)), 0, total - 1);
}

function renderMarkList() {
  const list = $('#markList');
  const countEl = $('#markCount');
  const marks = (state.currentBook && Array.isArray(state.currentBook.bookmarks)) ? state.currentBook.bookmarks : [];
  if (countEl) {
    countEl.textContent = String(marks.length);
    countEl.hidden = marks.length === 0;
  }
  list.innerHTML = '';
  if (marks.length === 0) {
    const li = document.createElement('li');
    li.className = 'mark-empty';
    li.textContent = '还没有书签。\n阅读时点击顶部的书签图标，即可收藏当前页。';
    list.append(li);
    return;
  }
  const sorted = marks.slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  sorted.forEach((b) => {
    const li = document.createElement('li');
    li.className = 'mark-item';

    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'mark-open';
    open.dataset.markOpen = b.id;

    const title = document.createElement('span');
    title.className = 'mark-title';
    title.textContent = b.title || '正文';

    const snippet = document.createElement('span');
    snippet.className = 'mark-snippet';
    snippet.textContent = b.snippet || '';

    const meta = document.createElement('span');
    meta.className = 'mark-meta';
    meta.textContent = `已读 ${Math.round(clamp01(Number(b.progress) || 0) * 100)}%`;

    open.append(title, snippet, meta);

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'mark-del';
    del.dataset.markDel = b.id;
    del.textContent = '删除';

    li.append(open, del);
    list.append(li);
  });
}

function bookmarkAtPage(page) {
  const cur = state.currentBook;
  if (!cur || !Array.isArray(cur.bookmarks)) return null;
  return cur.bookmarks.find((b) => bookmarkPage(b) === page) || null;
}

function toggleBookmark() {
  const cur = state.currentBook;
  if (!cur) return;
  if (!Array.isArray(cur.bookmarks)) cur.bookmarks = [];

  const existing = bookmarkAtPage(state.page);
  if (existing) {
    cur.bookmarks = cur.bookmarks.filter((b) => b.id !== existing.id);
    saveMeta(cur);
    updateBookmarkIcon();
    if (state.tocOpen && state.tocTab === 'marks') renderMarkList();
    toast('已取消书签');
    return;
  }

  const chIdx = chapterIndexForPage(state.page);
  const ch = state.chapters[chIdx] || { title: '', body: '' };
  const startPage = state.chapterStartPages[chIdx] !== undefined ? state.chapterStartPages[chIdx] : 0;
  const endPage = chIdx + 1 < state.chapterStartPages.length ? state.chapterStartPages[chIdx + 1] : state.totalPages;
  const span = Math.max(1, endPage - startPage);
  const frac = clamp01((state.page - startPage + 0.35) / span);
  const body = String(ch.body || '');
  let off = Math.floor(frac * body.length);
  off = clamp(off, 0, Math.max(0, body.length - 1));
  const snippet = body.slice(off, off + 46).replace(/\s+/g, ' ').trim();

  const bm = {
    id: makeId(),
    progress: pageToRatio(state.page),
    chapter: chIdx,
    title: ch.title || '正文',
    snippet,
    createdAt: Date.now(),
  };
  cur.bookmarks.push(bm);
  saveMeta(cur);
  updateBookmarkIcon();
  if (state.tocOpen && state.tocTab === 'marks') renderMarkList();
  toast('已添加书签');
}

function removeBookmark(id) {
  const cur = state.currentBook;
  if (!cur || !Array.isArray(cur.bookmarks)) return;
  cur.bookmarks = cur.bookmarks.filter((b) => b.id !== id);
  saveMeta(cur);
  updateBookmarkIcon();
  renderMarkList();
  toast('书签已删除');
}

/* ---------- 搜索 ---------- */

function openSearch() {
  if (!isReaderOpen()) return;
  hideToc();
  hideSettings();
  setChrome(false);
  state.searchOpen = true;
  state.searchResults = [];
  const panel = $('#searchPanel');
  panel.hidden = false;
  const input = $('#searchInput');
  input.value = '';
  $('#searchList').innerHTML = '';
  $('#searchStatus').textContent = '输入关键词搜索正文';
  setTimeout(() => {
    try {
      input.focus();
    } catch (e) {
      /* ignore */
    }
  }, 60);
}

function cancelSearch() {
  hideSearch();
  if (isReaderOpen()) setChrome(true);
}

function scheduleSearch() {
  clearTimeout(state.searchTimer);
  state.searchTimer = setTimeout(() => runSearch($('#searchInput').value), 200);
}

function runSearch(rawQuery) {
  const q = String(rawQuery || '').trim();
  const status = $('#searchStatus');
  const list = $('#searchList');
  list.innerHTML = '';
  state.searchResults = [];
  if (!q) {
    status.textContent = '输入关键词搜索正文';
    return;
  }
  const needle = q.toLowerCase();
  if (!state.lowerBodies) {
    state.lowerBodies = state.chapters.map((ch) => String(ch.body || '').toLowerCase());
  }

  const results = [];
  let total = 0;
  let capped = false;
  outer: for (let ci = 0; ci < state.chapters.length; ci++) {
    const body = String(state.chapters[ci].body || '');
    const lower = state.lowerBodies[ci] || '';
    if (!lower) continue;
    let from = 0;
    let idx;
    while ((idx = lower.indexOf(needle, from)) !== -1) {
      total += 1;
      if (results.length < MAX_SEARCH_RESULTS) {
        const s = Math.max(0, idx - 14);
        const e = Math.min(body.length, idx + needle.length + 28);
        results.push({ chapter: ci, offset: idx, length: needle.length, snippetStart: s, snippet: body.slice(s, e) });
      }
      if (total >= MAX_SEARCH_SCAN) {
        capped = true;
        break outer;
      }
      from = idx + Math.max(1, needle.length);
    }
  }

  state.searchResults = results;
  if (total === 0) {
    status.textContent = `没有找到「${q}」`;
    return;
  }
  status.textContent = capped ? `找到 ${total}+ 处，显示前 ${results.length} 处` : `找到 ${total} 处`;
  renderSearchResults();
}

function renderSearchResults() {
  const list = $('#searchList');
  list.innerHTML = '';
  state.searchResults.forEach((res, ri) => {
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'search-item';
    btn.dataset.result = String(ri);

    const cap = document.createElement('span');
    cap.className = 'search-cap';
    const ch = state.chapters[res.chapter];
    cap.textContent = (ch && ch.title) || '正文';

    const snip = document.createElement('span');
    snip.className = 'search-snip';
    const localStart = res.offset - res.snippetStart;
    const before = res.snippet.slice(0, localStart);
    const matched = res.snippet.slice(localStart, localStart + res.length);
    const after = res.snippet.slice(localStart + res.length);
    if (before) snip.append(document.createTextNode(before));
    const mark = document.createElement('mark');
    mark.textContent = matched;
    snip.append(mark);
    if (after) snip.append(document.createTextNode(after));

    btn.append(cap, snip);
    li.append(btn);
    list.append(li);
  });
}

function locateResultPage(res) {
  const sec = state.chapterEls[res.chapter];
  const fallback = state.chapterStartPages[res.chapter] || 0;
  if (!sec) return fallback;
  const bodyEl = sec.querySelector('.chapter-body');
  const node = bodyEl && bodyEl.firstChild;
  if (!node || node.nodeType !== 3) return fallback;
  const len = node.length;
  if (len <= 0) return fallback;
  const off = clamp(res.offset, 0, len - 1);
  try {
    const r = document.createRange();
    r.setStart(node, off);
    r.setEnd(node, Math.min(len, off + 1));
    const rect = r.getBoundingClientRect();
    const relX = rect.left + scrollEl().scrollLeft;
    return clamp(Math.floor(relX / state.pageW), 0, state.totalPages - 1);
  } catch (e) {
    return fallback;
  }
}

/* ---------- 设置面板 ---------- */

function openSettings() {
  if (!isReaderOpen()) return;
  hideToc();
  hideSearch();
  setChrome(true);
  state.settingsOpen = true;
  $('#settingsMask').hidden = false;
  $('#settingsSheet').hidden = false;
}

function closeSettings() {
  hideSettings();
}

/* ---------- 目录跳转 ---------- */

function goToChapter(i) {
  const page = state.chapterStartPages[i];
  if (page === undefined) return;
  hideToc();
  setChrome(false);
  goToPage(page, false);
}

/* =========================================================
   事件绑定
   ========================================================= */

function bindEvents() {
  /* ---------- 书架 ---------- */
  const fileInput = $('#fileInput');
  const pickFile = () => {
    if (state.editing) return;
    fileInput.click();
  };
  $('#importBtn').addEventListener('click', pickFile);
  $('#importBtn2').addEventListener('click', pickFile);
  fileInput.addEventListener('change', async (e) => {
    const files = e.target.files;
    await handleFiles(files);
    e.target.value = '';
  });

  $('#editBtn').addEventListener('click', () => {
    state.editing = !state.editing;
    renderShelf();
  });

  $('#bookList').addEventListener('click', async (e) => {
    const delBtn = e.target.closest('.book-del');
    if (delBtn) {
      const id = delBtn.dataset.del;
      const b = state.books.find((x) => x.id === id);
      if (!b) return;
      if (!window.confirm(`删除《${b.title}》？阅读进度与书签也会一并清除。`)) return;
      try {
        await deleteBookFromDB(id);
        toast('已删除');
      } catch (err) {
        toast('删除失败');
      }
      await renderShelf();
      return;
    }
    const openBtn = e.target.closest('.book-open');
    if (!openBtn) return;
    if (state.editing) return;
    const li = openBtn.closest('.book-item');
    if (li) openBook(li.dataset.id);
  });

  /* ---------- 阅读页：滚动 ---------- */
  const s = scrollEl();

  s.addEventListener(
    'scroll',
    () => {
      if (state.scrollTick) return;
      state.scrollTick = true;
      requestAnimationFrame(() => {
        state.scrollTick = false;
        if (!isReaderOpen()) return;
        updateProgressFill();
        if (!state.dragging && !state.seeking) {
          clearTimeout(state.scrollIdleTimer);
          state.scrollIdleTimer = setTimeout(onScrollIdle, 150);
        }
      });
    },
    { passive: true }
  );

  /* ---------- 阅读页：点击翻页 / 呼出菜单 ---------- */
  s.addEventListener('click', (e) => {
    if (!isReaderOpen()) return;
    if (state.suppressClick) {
      state.suppressClick = false;
      return;
    }
    if (state.tocOpen || state.searchOpen || state.settingsOpen) return;
    if (e.target.closest('button, a, input, textarea, select')) return;
    const sel = window.getSelection ? window.getSelection() : null;
    if (sel && String(sel).length > 0) return;
    if (state.chromeVisible) {
      setChrome(false);
      return;
    }
    const x = e.clientX;
    const w = window.innerWidth;
    if (x < w * 0.3) turnPage(-1);
    else if (x > w * 0.7) turnPage(1);
    else setChrome(true);
  });

  /* ---------- 阅读页：左右滑动翻页（Pointer Events） ---------- */
  s.addEventListener('pointerdown', (e) => {
    if (!isReaderOpen() || state.tocOpen || state.searchOpen || state.settingsOpen) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    state.suppressClick = false;
    state.drag = {
      id: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      startScroll: s.scrollLeft,
      startTime: performance.now(),
      locked: null,
    };
    try {
      s.setPointerCapture(e.pointerId);
    } catch (err) {
      /* ignore */
    }
  });

  s.addEventListener('pointermove', (e) => {
    const d = state.drag;
    if (!d || d.id !== e.pointerId) return;
    if (d.locked === 'v') return;
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;
    if (!d.locked) {
      if (Math.abs(dx) < 7 && Math.abs(dy) < 7) return;
      if (Math.abs(dx) > Math.abs(dy) * 1.15) {
        d.locked = 'h';
        state.dragging = true;
        clearTimeout(state.scrollIdleTimer);
        try {
          const sel = window.getSelection();
          if (sel && sel.removeAllRanges) sel.removeAllRanges();
        } catch (err) {
          /* ignore */
        }
      } else {
        d.locked = 'v';
        return;
      }
    }
    if (d.locked === 'h') {
      if (e.cancelable) e.preventDefault();
      const max = (state.totalPages - 1) * state.pageW;
      s.scrollLeft = clamp(d.startScroll - dx, 0, max);
    }
  });

  const endDrag = (e, cancelled) => {
    const d = state.drag;
    if (!d || d.id !== e.pointerId) return;
    state.drag = null;
    state.dragging = false;
    try {
      s.releasePointerCapture(e.pointerId);
    } catch (err) {
      /* ignore */
    }
    if (!d) return;
    if (d.locked !== 'h') return;

    state.suppressClick = true;
    setTimeout(() => {
      state.suppressClick = false;
    }, 350);

    const W = state.pageW || 1;
    const dx = e.clientX - d.startX;
    const dt = Math.max(1, performance.now() - d.startTime);
    const v = dx / dt;
    const startPage = clamp(Math.round(d.startScroll / W), 0, state.totalPages - 1);
    let target = startPage;
    if (!cancelled) {
      if (dx < 0 && (-dx > W * 0.16 || v < -0.35)) target = startPage + 1;
      else if (dx > 0 && (dx > W * 0.16 || v > 0.35)) target = startPage - 1;
    }
    target = clamp(target, 0, state.totalPages - 1);
    const targetLeft = target * W;
    state.page = target;
    if (Math.abs(s.scrollLeft - targetLeft) < 0.5) {
      onPageSettled();
    } else {
      try {
        s.scrollTo({ left: targetLeft, behavior: 'smooth' });
      } catch (err) {
        s.scrollLeft = targetLeft;
      }
    }
  };

  s.addEventListener('pointerup', (e) => endDrag(e, false));
  s.addEventListener('pointercancel', (e) => endDrag(e, true));

  /* ---------- 阅读页：滚轮 / 触控板（桌面端） ---------- */
  s.addEventListener(
    'wheel',
    (e) => {
      if (!isReaderOpen() || state.tocOpen || state.searchOpen || state.settingsOpen) return;
      if (e.ctrlKey) return;
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        e.preventDefault();
        const now = performance.now();
        if (now - state.lastWheelAt < 420) return;
        state.lastWheelAt = now;
        turnPage(e.deltaY > 0 ? 1 : -1);
      }
    },
    { passive: false }
  );

  /* ---------- 顶栏 / 底栏 ---------- */
  $('#backBtn').addEventListener('click', closeBook);
  $('#tocBtn').addEventListener('click', () => openToc('toc'));
  $('#searchBtn').addEventListener('click', openSearch);
  $('#bookmarkBtn').addEventListener('click', toggleBookmark);
  $('#settingsBtn').addEventListener('click', openSettings);

  $('#tocClose').addEventListener('click', () => {
    closeToc(true);
  });
  $('#tocMask').addEventListener('click', () => {
    closeToc(false);
  });

  document.querySelectorAll('[data-panel-tab]').forEach((btn) => {
    btn.addEventListener('click', () => showTocTab(btn.dataset.panelTab));
  });

  $('#tocList').addEventListener('click', (e) => {
    const btn = e.target.closest('.toc-item');
    if (!btn) return;
    goToChapter(Number(btn.dataset.chapter));
  });

  $('#markList').addEventListener('click', (e) => {
    const delBtn = e.target.closest('.mark-del');
    if (delBtn) {
      removeBookmark(delBtn.dataset.markDel);
      return;
    }
    const openBtn = e.target.closest('.mark-open');
    if (!openBtn) return;
    const cur = state.currentBook;
    if (!cur || !Array.isArray(cur.bookmarks)) return;
    const bm = cur.bookmarks.find((b) => b.id === openBtn.dataset.markOpen);
    if (!bm) return;
    hideToc();
    setChrome(false);
    goToPage(bookmarkPage(bm), false);
  });

  /* ---------- 搜索 ---------- */
  const searchInput = $('#searchInput');
  searchInput.addEventListener('input', scheduleSearch);
  searchInput.addEventListener('search', () => {
    clearTimeout(state.searchTimer);
    runSearch(searchInput.value);
  });
  searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      clearTimeout(state.searchTimer);
      runSearch(searchInput.value);
    }
  });
  $('#searchCancel').addEventListener('click', cancelSearch);
  $('#searchList').addEventListener('click', (e) => {
    const btn = e.target.closest('.search-item');
    if (!btn) return;
    const res = state.searchResults[Number(btn.dataset.result)];
    if (!res) return;
    const page = locateResultPage(res);
    hideSearch();
    setChrome(false);
    goToPage(page, false);
  });

  /* ---------- 设置 ---------- */
  $('#settingsMask').addEventListener('click', closeSettings);
  $('#fontDown').addEventListener('click', () => changeFontSize(-1));
  $('#fontUp').addEventListener('click', () => changeFontSize(1));
  document.querySelectorAll('[data-theme-btn]').forEach((btn) => {
    btn.addEventListener('click', () => {
      settings.theme = btn.dataset.themeBtn;
      applyTheme();
      saveSettings();
    });
  });
  document.querySelectorAll('[data-font-btn]').forEach((btn) => {
    btn.addEventListener('click', () => setFont(btn.dataset.fontBtn));
  });
  document.querySelectorAll('[data-lh-btn]').forEach((btn) => {
    btn.addEventListener('click', () => setLineHeight(btn.dataset.lhBtn));
  });

  /* ---------- 底栏进度条（可拖动定位） ---------- */
  const seek = $('#seekSlider');
  let seekFrame = 0;
  const seekValue = () => clamp(Number(seek.value) || 0, 0, 1000);
  const seekTargetPage = () => Math.round((seekValue() / 1000) * (Math.max(1, state.totalPages) - 1));

  seek.addEventListener('input', () => {
    if (!state.currentBook || !isReaderOpen()) return;
    state.seeking = true;
    clearTimeout(state.scrollIdleTimer);
    const val = seekValue();
    const target = seekTargetPage();
    state.page = target;
    seek.style.setProperty('--seek-p', ((val / 1000) * 100).toFixed(1) + '%');
    scrollEl().scrollLeft = target * state.pageW;
    if (!seekFrame) {
      seekFrame = requestAnimationFrame(() => {
        seekFrame = 0;
        if (state.currentBook) updatePageUI(false);
      });
    }
  });

  const commitSeek = () => {
    if (!state.currentBook || !isReaderOpen()) return;
    clearTimeout(state.scrollIdleTimer);
    const target = seekTargetPage();
    state.seeking = false;
    state.page = target;
    scrollEl().scrollLeft = target * state.pageW;
    onPageSettled(true);
    updatePageUI(true);
  };
  seek.addEventListener('change', commitSeek);

  // 触摸被系统中断时也确保提交，避免停留在预览状态
  const finishSeekIfNeeded = () => {
    if (state.seeking) commitSeek();
  };
  seek.addEventListener('pointerup', finishSeekIfNeeded);
  seek.addEventListener('pointercancel', finishSeekIfNeeded);

  /* ---------- 键盘（桌面端） ---------- */
  window.addEventListener('keydown', (e) => {
    if (!isReaderOpen()) return;
    if (e.key === 'Escape') {
      if (state.settingsOpen) {
        closeSettings();
        return;
      }
      if (state.searchOpen) {
        cancelSearch();
        return;
      }
      if (state.tocOpen) {
        closeToc(true);
        return;
      }
      closeBook();
      return;
    }
    if (state.tocOpen || state.searchOpen || state.settingsOpen) return;
    const tag = e.target && e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    const onButton = e.target && e.target.closest && e.target.closest('button');
    if (onButton && (e.key === ' ' || e.key === 'Enter')) return;
    if (e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === ' ') {
      e.preventDefault();
      turnPage(1);
    } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
      e.preventDefault();
      turnPage(-1);
    }
  });

  /* ---------- 窗口尺寸 / 切后台 ---------- */
  window.addEventListener('resize', () => {
    if (!isReaderOpen()) return;
    clearTimeout(state.resizeTimer);
    state.resizeTimer = setTimeout(() => {
      if (!isReaderOpen() || !state.currentBook) return;
      layoutBook({ ratio: currentRatio() });
    }, 160);
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushSave();
    else if (isReaderOpen()) acquireWakeLock();
  });
  window.addEventListener('pagehide', () => {
    flushSave();
  });
}

/* =========================================================
   启动
   ========================================================= */

async function init() {
  applyTheme();
  applyTypography();
  applyFontSize(false);
  bindEvents();

  try {
    state.db = await openDB();
  } catch (e) {
    state.db = null;
    toast('本地存储不可用，换用普通浏览窗口试试');
  }

  await renderShelf();

  // iOS Safari 中（非独立窗口）提示可添加到主屏幕
  const standalone =
    window.navigator.standalone === true ||
    (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
  const isIOS =
    /iphone|ipad|ipod/i.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const hint = $('#installHint');
  if (hint) hint.hidden = !(isIOS && !standalone);

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
}

init();
