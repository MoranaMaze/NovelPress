// file: js/layout/paginator.js
// 分页引擎：章节 + 页面设置 + 排版参数 → pages（全书物理页顺序）
//
// 页眉页脚合并规则：
//   开 / 开 → 页眉只放文字（左页：页眉文字，可含 {bookTitle}；右页：章节名），页脚只放页码
//   开 / 关 → 页码并入页眉：
//              左页 "001 · 页眉文字"（页码在外左）
//              右页 "章节名 · 002"（页码在外右）
//   关 / 开 → 页码并入页脚，格式同上
//   关 / 关 → 都不画
//   footerText 一律忽略（页脚关闭即失效）
//
// 页眉页脚的字号（hf.fontSize，pt）与字体族（hf.fontFamily）可调，字重固定 Heavy。
//
// 章节：连续排版，不强制每章另起右页、不插章节补白页；
//   书名页背面、目录补页这些前置空白页保留（见 frontMatter）。
//
// 关键：页眉页脚里的"文字段 / 分隔符段 / 页码段"拆成独立 line 分别绘制。
//       原因：pdf-lib + fontkit 在"英文 + 数字"混排时会把数字画成全角字形；
//       数字单独一段就可以避免这个替换，保持半角宽度。
//
// 右对齐侧必须严丝合缝贴住正文右边界（x + w = 版心右边界）：
//   单段（只有页眉文字，或只有页码）→ 写成 align:'right' + ax=edge：
//     预览用 transform: translateX(-100%) 按真实渲染宽度回移，PDF 用 fontkit 的
//     widthOfTextAtSize 回移，两边都不依赖字宽估算。
//   多段（文字 · 页码）→ 用 measureWidth 实测每段宽度反推起点，逐段 drawText。
//   既不用"全角 1em / 半角 0.5em"估算，也不额外内缩。
//
// 页码：补零到 PAGE_NO_DIGITS 位，保持半角数字。
//
// 两端对齐：正文行由 wrapText 算出 gap（mm/字间隙），带在 line.gap 上；
//   typo.justify（默认 true）开关，typo.justifyMaxGap（默认 0.5，单位 em）为拉伸上限。
//   章标题、前置页、页眉页脚不参与。?justify_debug=1 时在控制台输出统计。
import { PT_MM, wrapText, createJustifyStats } from './textMetrics.js';
import { measureWidth } from './measure.js';
import { getFamily, hasWeight, HEADER_FOOTER_FONT as HF_DEFAULT_FONT, HEADING_FONT } from '../fonts.js';
import { buildFrontMatter } from './frontMatter.js';

export const CHAPTER_TITLE_SIZE = 16;    // pt，章标题
const CHAPTER_TITLE_LH = 1.4;            // 章标题行高倍数
const CHAPTER_TITLE_TOP = 0.4;           // 章标题上方留白 = 正文区高度 × 40%
const CHAPTER_TITLE_GAP_LINES = 2;       // 章标题下方空 2 行（正文行高）再接正文
const CHAPTER_TITLE_GAP_SCALE = 2;       // 章号与章名之间的空白加宽倍数（原稿 1 个空格 → 2 个）

/** 章标题拆成「章号 + 空白 + 章名」，空白原样捕获（与 frontMatter 的目录拆分逻辑一致） */
const TITLE_LABEL_GAP_RE = /^(第\s*[零〇一二三四五六七八九十百千万两0-9０-９]{1,6}\s*[章回节卷集部篇])([ \t\u3000]+)([\s\S]+)$/;

/**
 * 加宽章号与章名之间的空白：把原稿里的那段空白重复 CHAPTER_TITLE_GAP_SCALE 次。
 * 只改排版用的这一行文字（line.text），不改 ch.title——章节列表、页眉、双击编辑仍用原稿。
 * 预览（white-space: pre）与 PDF（同一份字体的同一个字符）都画这行文字，所以两边加宽量一致。
 */
function widenTitleGap(title) {
  const m = TITLE_LABEL_GAP_RE.exec(title || '');
  return m ? m[1] + m[2].repeat(CHAPTER_TITLE_GAP_SCALE) + m[3] : title;
}

export const HF_SIZE_RATIO = 0.6;        // 页眉页脚字号兜底：正文字号 × 0.6（设置里没有 hf.fontSize 时）
export const HF_SIZE_MIN = 5;            // 页眉页脚字号可调范围（pt），与 formatSchema 保持一致
export const HF_SIZE_MAX = 10;
const HF_LH_RATIO = 1.5;                 // 页眉页脚行高倍数

/** 页眉页脚字号：优先用设置里的绝对值，缺失/非法时按正文字号 × 0.6 兜底 */
const hfSizeOf = (hf, bodySize) => {
  const v = Number(hf.fontSize);
  return Number.isFinite(v) && v > 0 ? v : bodySize * HF_SIZE_RATIO;
};

export const PAGE_NO_DIGITS = 3;         // 页码补零到几位（1 → 001）
const SEP = '·';                         // 分隔符（中点）
const SEP_GAP_EM = 0.5;                  // 分隔符左右各留 0.5 字宽的空白

// 右对齐侧的定位不再内缩：页眉页脚右端与正文右边界严格对齐（见文件头说明）。

/** 物理页序号 → 左右页。奇数 = 右页（与书名页同侧） */
export const sideOf = (physicalIndex) => (physicalIndex % 2 === 1 ? 'right' : 'left');
/** 是否右页：参数为物理页序号（不是页码） */
export const isRightPage = (physicalIndex) => sideOf(physicalIndex) === 'right';

/** 页码格式化：补零到 PAGE_NO_DIGITS 位，保持半角 */
export const formatPageNo = (n) => String(n).padStart(PAGE_NO_DIGITS, '0');

/** 字重兜底 */
const normWeight = (family, w) => (hasWeight(family, w) ? w : 'Regular');

/** 版面几何 */
export function computeGeometry(page, typo, hf) {
  const size = typo.fontSize;
  const lh = size * typo.lineHeight * PT_MM;
  const contentW = page.width - page.marginInside - page.marginOutside;
  const hfSize = hfSizeOf(hf, size);
  const hfH = hfSize * HF_LH_RATIO * PT_MM;
  const band = hfH + 3;
  const headerOn = hf.showHeader !== false && (!!hf.headerText || !!hf.oddEvenDifferent);
  const footerOn = hf.showFooter !== false && !!hf.showPageNumber;
  const hasHeader = headerOn;
  const hasFooter = footerOn;
  const bodyTop = page.marginTop + (hasHeader ? band : 0);
  const bodyH = page.height - page.marginBottom - (hasFooter ? band : 0) - bodyTop;
  return { size, lh, contentW, hfSize, hfH, bodyTop, bodyH, hasHeader, hasFooter, headerOn, footerOn };
}

export function paginate(chapters, page, typo, hf, { bookTitle = '', showToc = true, toc = null } = {}) {
  const geom = computeGeometry(page, typo, hf);
  const { size, lh, contentW, hfSize, hfH, bodyTop, bodyH, headerOn, footerOn } = geom;
  if (contentW < size * PT_MM || bodyH < lh) return [];

  const bodyFamily = getFamily(typo.fontFamily).cssFamily;
  const bodyWeight = normWeight(bodyFamily, typo.fontWeight);
  const bodyFont = { family: bodyFamily, weight: bodyWeight };
  const applyTitle = (s) => (s || '').split('{bookTitle}').join(bookTitle);
  const push = (pg, text, x, y, type, sz, h, font, extra) =>
    pg.lines.push({ text, x, y, type, size: sz, h, family: font.family, weight: font.weight, ...extra });

  /* ---------- 1. 正文 ---------- */
  const justifyOpts = {
    justify: typo.justify ?? true,
    maxGapEm: typo.justifyMaxGap ?? 0.5,
    stats: createJustifyStats(),
  };
  const body = [];
  const starts = new Map();
  const bodyBox = (right) => ({ x: right ? page.marginInside : page.marginOutside, y: bodyTop, w: contentW, h: bodyH });
  let cur = null;
  let y = 0;
  const newPage = (ch, type) => {
    const right = body.length % 2 === 0;
    cur = { type, chapterId: ch.id, chapterTitle: ch.title, lines: [], body: bodyBox(right) };
    body.push(cur);
    y = bodyTop;
  };

  const indent = typo.indent * size * PT_MM;
  const tSize = CHAPTER_TITLE_SIZE;
  const tH = tSize * CHAPTER_TITLE_LH * PT_MM;
  for (const ch of chapters) {
    // 章节连续排版：不再强制每章另起右页，也不插章节补白页
    newPage(ch, 'chapterStart');
    starts.set(ch.id, body.length - 1);

    // 章标题：宋体 Heavy 16pt，左对齐；上方留白 40% 正文区高度，下方空 2 行
    y = bodyTop + bodyH * CHAPTER_TITLE_TOP;
    if (ch.title) {
      for (const l of wrapText(widenTitleGap(ch.title), tSize, contentW)) {
        push(cur, l.text, cur.body.x, y, 'chapterTitle', tSize, tH, HEADING_FONT);
        y += tH;
      }
      y += CHAPTER_TITLE_GAP_LINES * lh;
    }

    for (const para of ch.content.split('\n')) {
      if (!para) continue;
      for (const l of wrapText(para, size, contentW, indent, justifyOpts)) {
        if (y + lh > bodyTop + bodyH + 1e-6) newPage(ch, 'body');
        push(cur, l.text, cur.body.x + l.indent, y, 'body', size, lh, bodyFont,
          l.gap > 0 ? { gap: l.gap } : undefined);
        y += lh;
      }
      y += typo.paraSpacing * PT_MM;
    }
  }

  if (globalThis.location?.search?.includes('justify_debug=1')) {
    console.log('[NovelPress] 两端对齐统计', { ...justifyOpts.stats, maxGapEm_limit: justifyOpts.maxGapEm });
  }

  const start = Number.isFinite(hf.pageNumberStart) ? hf.pageNumberStart : 1;
  body.forEach((p, k) => {
    p.pageNo = start + k;
    p.showHF = true;    // 正文页一律显示页眉页脚（章节补白页已取消）
  });

  /* ---------- 2. 前置页 ---------- */
  // 目录：字体族/字重来自设置（缺省沿用正文），字号跟随正文，排版二选一
  const tocCfg = toc || {};
  const tocFamily = getFamily(tocCfg.fontFamily || typo.fontFamily).cssFamily;
  const tocWeight = normWeight(tocFamily, tocCfg.fontWeight || typo.fontWeight);
  const front = buildFrontMatter({
    entries: chapters.map((ch) => ({ title: ch.title, pageNo: body[starts.get(ch.id)].pageNo })),
    bookTitle, page, showToc,
    toc: {
      font: { family: tocFamily, weight: tocWeight },
      size: typo.fontSize,
      lineHeight: typo.lineHeight,
      layout: tocCfg.layout === 'full' ? 'full' : 'inset',
      heading: tocCfg.heading,        // 目录标题文字（“目录”/“CONTENTS”），缺省由 frontMatter 回落到“目录”
    },
  });
  front.forEach((p) => { p.pageNo = null; p.showHF = false; });
  if (front.length % 2 !== 0) console.warn('[NovelPress] 前置页数应为偶数，当前为', front.length);

  /* ---------- 3. 合并 ---------- */
  const pages = [...front, ...body];
  pages.forEach((p, i) => {
    p.physicalIndex = i + 1;
    p.side = sideOf(p.physicalIndex);
  });

  /* ---------- 4. 页眉页脚 ---------- */
  // 页眉页脚字体：族与字重都由设置决定，缺省回到 HEADER_FOOTER_FONT（思源黑体 Heavy）
  const HF_FAMILY = getFamily(hf.fontFamily || HF_DEFAULT_FONT.family).cssFamily;
  const HF_WEIGHT = normWeight(HF_FAMILY, hf.fontWeight || HF_DEFAULT_FONT.weight);
  const HF_FONT = { family: HF_FAMILY, weight: HF_WEIGHT };
  const hfWidth = (s) => measureWidth(s, hfSize, HF_FAMILY, HF_WEIGHT);
  const sepW = hfWidth(SEP);
  const gapW = hfSize * PT_MM * SEP_GAP_EM;   // 单侧半字宽

  /**
   * 画复合内容：text · num，用 3 个独立 line 分别绘制。
   * 右对齐侧按 measureWidth 实测的段宽反推起点，右端落在 edge 上；
   * 文字超出版心宽度时从正文左边界起排（至少不越出版心左侧）。
   */
  const putTriple = (pg, text, num, yy, type, outerEdge, edge, xStart) => {
    const t = (text || '').trim();
    const n = (num || '').trim();
    if (!t && !n) return;

    const tW = t ? hfWidth(t) : 0;
    const nW = n ? hfWidth(n) : 0;
    const bothPresent = t && n;

    if (outerEdge === 'right') {
      const total = bothPresent ? tW + gapW + sepW + gapW + nW : (tW + nW);
      let x = Math.max(xStart, edge - total);

      if (bothPresent) {
        push(pg, t, x, yy, type, hfSize, hfH, HF_FONT); x += tW + gapW;
        push(pg, SEP, x, yy, type, hfSize, hfH, HF_FONT); x += sepW + gapW;
        push(pg, n, x, yy, type, hfSize, hfH, HF_FONT);
      } else if (t) {
        push(pg, t, x, yy, type, hfSize, hfH, HF_FONT);
      } else {
        push(pg, n, x, yy, type, hfSize, hfH, HF_FONT);
      }
    } else {
      let x = xStart;
      if (bothPresent) {
        push(pg, n, x, yy, type, hfSize, hfH, HF_FONT); x += nW + gapW;
        push(pg, SEP, x, yy, type, hfSize, hfH, HF_FONT); x += sepW + gapW;
        push(pg, t, x, yy, type, hfSize, hfH, HF_FONT);
      } else if (n) {
        push(pg, n, x, yy, type, hfSize, hfH, HF_FONT);
      } else {
        push(pg, t, x, yy, type, hfSize, hfH, HF_FONT);
      }
    }
  };

  for (const p of pages) {
    if (!p.showHF) continue;
    const right = p.side === 'right';
    const { x, w } = p.body;
    const edge = x + w;

    const textRaw = hf.oddEvenDifferent ? (right ? p.chapterTitle : hf.headerText) : hf.headerText;
    const pageText = applyTitle(textRaw) || '';
    const pageNum = hf.showPageNumber ? formatPageNo(p.pageNo) : '';

    if (headerOn && footerOn) {
      // 页眉只放文字，页脚只放页码；右页两段都右对齐到版心右边界（align + ax，不做字宽估算）
      if (pageText) {
        if (right) push(p, pageText, edge, page.marginTop, 'header', hfSize, hfH, HF_FONT, { align: 'right', ax: edge });
        else push(p, pageText, x, page.marginTop, 'header', hfSize, hfH, HF_FONT);
      }
      if (pageNum) {
        const fy = page.height - page.marginBottom - hfH;
        if (right) push(p, pageNum, edge, fy, 'footer', hfSize, hfH, HF_FONT, { align: 'right', ax: edge });
        else push(p, pageNum, x, fy, 'footer', hfSize, hfH, HF_FONT);
      }
    } else if (headerOn && !footerOn) {
      if (right) putTriple(p, pageText, pageNum, page.marginTop, 'header', 'right', edge, x);
      else       putTriple(p, pageText, pageNum, page.marginTop, 'header', 'left', edge, x);
    } else if (!headerOn && footerOn) {
      const fy = page.height - page.marginBottom - hfH;
      if (right) putTriple(p, pageText, pageNum, fy, 'footer', 'right', edge, x);
      else       putTriple(p, pageText, pageNum, fy, 'footer', 'left', edge, x);
    }
  }
  return pages;
}