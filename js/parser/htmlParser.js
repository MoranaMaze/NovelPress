// file: js/parser/htmlParser.js
// html 解析 + 章节识别 → { title, chapters: [{ title, content }] }
//
// 结构识别按优先级：
//   1) AO3 导出页（本仓库 Yu_Yue_Ao_Ji.html 就是这种）：
//      #chapters 下交替出现 <div class="meta group"><h2 class="heading">Chapter N</h2>…</div>
//      和 <div class="userstuff">正文…</div>，按这个配对切章；
//      #preface 里的 <blockquote class="userstuff"> 摘要收作“前言”。
//   2) 通用结构：h1–h6 当章节标题（class 含 toc-heading 的隐藏标题跳过）。
//   3) 都没有标题：把全文摊平成段落，交给 txtParser 的标题规则兜底。
//
// 分段算法（两种结构共用）：
//   · 块级边界断开：<p>、<div>、<blockquote>、<li>、<h1-6> … 开始/结束都算一段结束
//   · <br> 也当段落分隔——AO3 这本书正文每段都用 <br> 断行，行首是全角缩进
//   · 行内标签（b/i/em/strong/a/span/sup/sub…）只取文字，不保留样式
//   · script/style/title/textarea 的内容整段跳过；注释直接丢弃
//   · 每段去掉首尾空白（含行首全角空格，缩进交给排版工具），半角空白压成一个空格，全角空格原样保留
//   · 丢弃空段
//
// 不依赖 DOMParser，自带一个能容错的小解析器，Node 里也能跑（方便回归测试）。

import { parseTxt } from './txtParser.js';

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const RAW_SKIP = new Set(['script', 'style', 'textarea', 'noscript']);
const SKIP = new Set(['script', 'style', 'noscript', 'template', 'head', 'title', 'textarea']);
const BLOCKS = new Set([
  'address', 'article', 'aside', 'blockquote', 'body', 'dd', 'div', 'dl', 'dt', 'fieldset', 'figcaption', 'figure',
  'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr', 'html', 'li', 'main', 'nav', 'ol', 'p',
  'pre', 'section', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'ul', '#root',
]);

const NAMED = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00A0',
  mdash: '—', ndash: '–', hellip: '…', middot: '·', bull: '•',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»',
  copy: '©', reg: '®', times: '×', divide: '÷', deg: '°', ellipsis: '…',
};

function decodeEntities(s) {
  if (s.indexOf('&') < 0) return s;
  return s.replace(/&(#x?[0-9a-f]+|[a-z][a-z0-9]*);/gi, (m, body) => {
    if (body[0] === '#') {
      const hex = body[1] === 'x' || body[1] === 'X';
      const code = parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10FFFF ? String.fromCodePoint(code) : m;
    }
    const hit = NAMED[body.toLowerCase()];
    return hit === undefined ? m : hit;
  });
}

function parseAttrs(s) {
  const out = {};
  const re = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  let m;
  while ((m = re.exec(s))) {
    const v = m[2] !== undefined ? m[2] : m[3] !== undefined ? m[3] : m[4] !== undefined ? m[4] : '';
    out[m[1].toLowerCase()] = decodeEntities(v);
  }
  return out;
}

/** 把 HTML 解析成一棵最小的元素树：{ type:'element', tag, attrs, children } / { type:'text', text } */
export function parseTree(src) {
  const root = { type: 'element', tag: '#root', attrs: {}, children: [] };
  const stack = [root];
  const top = () => stack[stack.length - 1];
  const pushText = (t) => { if (t) top().children.push({ type: 'text', text: decodeEntities(t) }); };
  const lower = src.toLowerCase();

  let i = 0;
  while (i < src.length) {
    const lt = src.indexOf('<', i);
    if (lt < 0) { pushText(src.slice(i)); break; }
    if (lt > i) pushText(src.slice(i, lt));

    if (src.startsWith('<!--', lt)) { const e = src.indexOf('-->', lt + 4); i = e < 0 ? src.length : e + 3; continue; }
    if (src.startsWith('<!', lt) || src.startsWith('<?', lt)) { const e = src.indexOf('>', lt); i = e < 0 ? src.length : e + 1; continue; }

    const gt = src.indexOf('>', lt);
    if (gt < 0) { pushText(src.slice(lt)); break; }
    let body = src.slice(lt + 1, gt);

    if (body[0] === '/') {                                   // 闭合标签：弹到同名元素
      const name = body.slice(1).trim().toLowerCase();
      for (let k = stack.length - 1; k > 0; k--) if (stack[k].tag === name) { stack.length = k; break; }
      i = gt + 1; continue;
    }

    const selfClose = /\/\s*$/.test(body);
    body = body.replace(/\/\s*$/, '');
    const m = /^([^\s/>]+)/.exec(body);
    if (!m) { i = gt + 1; continue; }
    const tag = m[1].toLowerCase();
    const el = { type: 'element', tag, attrs: parseAttrs(body.slice(m[1].length)), children: [] };
    top().children.push(el);
    i = gt + 1;

    if (!selfClose && RAW_SKIP.has(tag)) {                   // 原始文本元素：整段跳过
      const close = lower.indexOf('</' + tag, i);
      i = close < 0 ? src.length : (src.indexOf('>', close) + 1 || src.length);
      continue;
    }
    if (!selfClose && !VOID.has(tag)) stack.push(el);
  }
  return root;
}

const hasClass = (el, cls) => el.type === 'element' && (el.attrs.class || '').split(/\s+/).includes(cls);
const isElement = (n) => n.type === 'element';
const elementChildren = (el) => el.children.filter(isElement);

function findById(el, id) {
  if (el.type === 'element' && el.attrs.id === id) return el;
  for (const c of el.children) {
    if (!isElement(c)) continue;
    const hit = findById(c, id);
    if (hit) return hit;
  }
  return null;
}

function findByTag(el, tag) {
  if (el.type === 'element' && el.tag === tag) return el;
  for (const c of el.children) {
    if (!isElement(c)) continue;
    const hit = findByTag(c, tag);
    if (hit) return hit;
  }
  return null;
}

/** 元素里的纯文字（不管块级边界），用于标题 */
function inlineText(el) {
  if (el.type === 'text') return el.text;
  let s = '';
  for (const c of el.children) s += inlineText(c);
  return s;
}

/** 一行文字规范化：保留全角空格，半角空白压成一个，去首尾空白和零宽字符 */
function norm(s) {
  return s
    .replace(/\u00A0/g, ' ')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/[ \t\n\r\f\v]+/g, ' ')
    .replace(/^[ \u3000]+/, '')
    .replace(/[ \u3000]+$/, '');
}

/**
 * 摊平成段落序列：[{ kind:'p'|'h', text, level }]
 * 块级元素开始/结束、<br>、标题元素都会断开当前段。
 */
export function flatten(root) {
  const out = [];
  let buf = '';
  const flush = () => { const t = norm(buf); if (t) out.push({ kind: 'p', text: t }); buf = ''; };

  const walk = (node) => {
    if (node.type === 'text') { buf += node.text; return; }
    const tag = node.tag;
    if (SKIP.has(tag)) return;
    if (tag === 'br') { flush(); return; }
    if (/^h[1-6]$/.test(tag)) {
      flush();
      if (!hasClass(node, 'toc-heading')) {
        const t = norm(inlineText(node));
        if (t) out.push({ kind: 'h', text: t, level: Number(tag[1]) });
      }
      return;
    }
    if (BLOCKS.has(tag)) {
      flush();
      for (const c of node.children) walk(c);
      flush();
      return;
    }
    for (const c of node.children) walk(c);
  };

  walk(root);
  flush();
  return out;
}

/** 把若干容器摊平后接成一段一段的文字，段间用 \n 连接 */
function paragraphsOf(nodes) {
  const out = [];
  for (const n of nodes) for (const it of flatten(n)) if (it.kind === 'p') out.push(it.text);
  return out;
}

function headingOf(el) {
  const stack = [el];
  while (stack.length) {
    const cur = stack.shift();
    if (!isElement(cur)) continue;
    if (/^h[1-6]$/.test(cur.tag)) {
      const t = norm(inlineText(cur));
      if (t) return t;
    }
    stack.push(...cur.children.filter(isElement));
  }
  return '';
}

/** AO3：meta 组 + userstuff 正文交替出现 */
function collectAo3(chDiv) {
  const groups = [];
  let cur = null;
  for (const el of elementChildren(chDiv)) {
    if (hasClass(el, 'meta')) {
      cur = { title: headingOf(el), els: [] };
      groups.push(cur);
    } else if (hasClass(el, 'userstuff')) {
      if (!cur) { cur = { title: '', els: [] }; groups.push(cur); }
      cur.els.push(el);
    }
  }
  return groups
    .map((g) => ({ title: g.title, content: paragraphsOf(g.els).join('\n') }))
    .filter((c) => c.content);
}

function detectTitle(root, body) {
  const pref = findById(body, 'preface');
  if (pref) {
    const h1 = findByTag(pref, 'h1');
    if (h1) {
      const t = norm(inlineText(h1));
      if (t) return t;
    }
  }
  const firstH1 = findByTag(body, 'h1');
  const titleEl = findByTag(root, 'title');
  if (titleEl) {
    const t = norm(inlineText(titleEl)).split(/\s+[-|–—]\s+/)[0];
    if (t) return t;
  }
  if (firstH1) {
    const t = norm(inlineText(firstH1));
    if (t) return t;
  }
  return '';
}

const withPreface = (chapters, prefaceText) => {
  if (!prefaceText) return chapters;
  return [{ title: '前言', content: prefaceText }, ...chapters];
};

function prefaceTextOf(body) {
  const pref = findById(body, 'preface');
  if (!pref) return '';
  const quotes = [];
  const walk = (el) => {
    for (const c of el.children) {
      if (!isElement(c)) continue;
      if (c.tag === 'blockquote' && hasClass(c, 'userstuff')) quotes.push(c);
      else walk(c);
    }
  };
  walk(pref);
  return paragraphsOf(quotes).join('\n');
}

export function parseHtml(html) {
  const root = parseTree(html);
  const body = findByTag(root, 'body') || root;
  const title = detectTitle(root, body);

  // 1) AO3 结构
  const chDiv = findById(body, 'chapters');
  if (chDiv) {
    const list = collectAo3(chDiv);
    if (list.length) return { title, chapters: withPreface(list, prefaceTextOf(body)) };
  }

  // 2) 通用标题结构
  const items = flatten(body);
  const groups = [];
  const pre = [];
  let cur = null;
  for (const it of items) {
    if (it.kind === 'h') {
      cur = { title: it.text, paras: [] };
      groups.push(cur);
    } else if (cur) {
      cur.paras.push(it.text);
    } else {
      pre.push(it.text);
    }
  }
  if (groups.length >= 2) {
    const chapters = groups.filter((g) => g.paras.length).map((g) => ({ title: g.title, content: g.paras.join('\n') }));
    if (chapters.length) {
      const preface = norm(pre.join('\n'));
      return { title, chapters: withPreface(chapters, preface) };
    }
  }

  // 3) 兜底：交给 txt 的标题规则
  const chapters = parseTxt(items.map((it) => it.text).join('\n'));
  return { title, chapters };
}
