// file: js/layout/frontMatter.js
// 前置页生成：书名页（物理第 1 页）→ 空白页（第 2 页）→ 目录页（第 3 页起，可跨多页）→ [目录页数为奇数时补 1 张空白页]
// showToc = false 时跳过目录（含补页），前置页只剩 2 页，正文第一页仍在物理第 3 页（右页）。
// 这些页均无页眉页脚、不占页码（pageNo = null、showHF = false 由 paginator 统一写入）。
// 前置页总数恒为偶数，保证正文第一页（页码 1）落在物理奇数页 = 右页。
// 坐标单位 mm（与页面设置一致），字号单位 pt。
//
// 目录条目按三列排：
//   第 1 列：章号（第三章 / 第二十五章 …），左对齐，列宽取所有条目里最宽的那个章号；
//   第 2 列：章名（去掉章号后的部分），所有条目的章名都从同一个 x 开始，
//            换行后的续行也落在这一列，所以"第三章"和"第二十五章"的章名是对齐的；
//   第 3 列：页码，右对齐，固定在条目的第一行（章名换行时不会掉到末行）。
// 没有章号前缀的条目（序章 / 前言 / Chapter 1 …）整段从第 1 列开始。
// 章号列与章名列之间留 TOC_LABEL_GAP_EM 的空隙，章名与页码之间留 TOC_NUM_GAP_EM。
//
// 两种排版（toc.layout）：
//   'inset'（默认）：左右对称缩进——右页整条右移 INDENT_RATIO，页码靠右不动；
//                    左页整条靠左不动，页码左移 INDENT_RATIO。
//   'full'：三列都贴正文版心（不缩进），"目录"标题在版心内居中。
//
// 目录字体（族 + 字重）由设置单独决定；字号固定跟随正文字号（不单独设）。
// 目录标题文字也由设置决定：中文“目录”（默认）或英文“CONTENTS”（toc.heading）。
// 目录分页：无论一页还是多页，每一页的内容都垂直居中。
import { PT_MM, textWidth, wrapText } from './textMetrics.js';
import { measureWidth } from './measure.js';
import { HEADING_FONT } from '../fonts.js';

export const BOOK_TITLE_SIZE = 24;       // pt，书名
export const TOC_HEADING_SIZE = 16;      // pt，目录标题（“目录”/“CONTENTS”，文字由设置决定）
const HEADING_LH = 1.4;                  // 标题类文字的行高倍数
const TOC_HEADING_GAP_LINES = 2;         // "目录"下方空几行（按条目行高）
const INDENT_RATIO = 0.30;               // 'inset' 模式左右对称缩进的比例（0~1）
const TOC_NUM_GAP_EM = 2.5;              // 章名与页码之间的最小空隙（em）
const TOC_LABEL_GAP_EM = 1.2;            // 章号列与章名列之间的空隙（em）

// 章号前缀：第X章 / 第X回 / 第X节 / 第X卷 …
const TOC_LABEL_RE = /^(第\s*[零〇一二三四五六七八九十百千万两0-9０-９]{1,6}\s*[章回节卷集部篇])\s*(.*)$/;

const PAGE_NO_DIGITS = 3;                // 页码补零位数
const fmtPageNo = (n) => String(n).padStart(PAGE_NO_DIGITS, '0');

/** 物理页序号（从 1 起）→ 是否右页：奇数 = 右页 */
const isRightPhysical = (n) => n % 2 === 1;

/** 把章节标题拆成「章号 + 章名」；没有章号前缀时 label 为空、rest 为整条标题 */
export function splitChapterLabel(title) {
  const m = TOC_LABEL_RE.exec(title || '');
  return m ? { label: m[1], rest: m[2] } : { label: '', rest: title || '' };
}

/** 前置页的版心：页边距围出的整块区域；右页内侧在左，左页外侧在左 */
function frontBox(page, physicalIndex) {
  const right = isRightPhysical(physicalIndex);
  return {
    x: right ? page.marginInside : page.marginOutside,
    y: page.marginTop,
    w: page.width - page.marginInside - page.marginOutside,
    h: page.height - page.marginTop - page.marginBottom,
  };
}

const mkLine = (text, x, y, size, h, type, font, extra = {}) =>
  ({ text, x, y, size, h, type, family: font.family, weight: font.weight, ...extra });

/** 书名页：书名水平、垂直均居中（版心内） */
function titlePage(page, bookTitle) {
  const box = frontBox(page, 1);
  const pg = { type: 'title', lines: [], body: box, chapterId: null, chapterTitle: null };
  const title = (bookTitle || '').trim();
  if (!title) return pg;
  const size = BOOK_TITLE_SIZE;
  const h = size * HEADING_LH * PT_MM;

  const wrapped = wrapText(title, size, box.w);
  const n = wrapped.length;
  const blockH = n * h;

  const cx = box.x + box.w / 2;
  let y = box.y + box.h / 2 - blockH / 2;
  for (const l of wrapped) {
    pg.lines.push(mkLine(l.text, cx - textWidth(l.text, size) / 2, y, size, h, 'bookTitle', HEADING_FONT,
      { align: 'center', ax: cx }));
    y += h;
  }
  return pg;
}

const blankPage = (note) => ({ type: 'blank', note, lines: [], body: null, chapterId: null, chapterTitle: null });

/**
 * 目录单条目预测：拆出章号，章名按第 2 列宽度折行。
 * shift：整条右移量（'inset' 右页用），可用宽度要相应扣掉。
 */
function measureEntry(e, { size, bodyW, shift, labelW, font }) {
  const em = size * PT_MM;
  const { label, rest } = splitChapterLabel(e.title);
  const hasLabel = !!label;
  const colInset = hasLabel ? labelW + TOC_LABEL_GAP_EM * em : 0;

  const num = fmtPageNo(e.pageNo);
  const numW = textWidth(num, size);
  const titleMax = Math.max(em, bodyW - colInset - numW - TOC_NUM_GAP_EM * em - shift);
  const titleText = rest || (hasLabel ? '' : '（无标题）');
  const titleLines = titleText ? wrapText(titleText, size, titleMax) : [];
  const rows = Math.max(1, titleLines.length);
  return { label, titleLines, num, numW, rows, colInset };
}

function tocPages(page, entries, { font, size, lineHeight, layout, heading }) {
  const lh = size * lineHeight * PT_MM;
  const hSize = TOC_HEADING_SIZE;
  const hH = hSize * HEADING_LH * PT_MM;
  const headingBlock = hH + TOC_HEADING_GAP_LINES * lh;
  const full = layout === 'full';
  // 目录标题文字：设置里选中文“目录”或英文“CONTENTS”；空值回落到“目录”
  const headingText = (heading || '').trim() || '目录';
  const shiftOf = (bodyW) => (full ? 0 : bodyW * INDENT_RATIO);

  // 章号列宽 = 所有条目里最宽的章号（用实测字宽，回落到估算也能对齐）
  const labelW = entries.reduce((w, e) => {
    const { label } = splitChapterLabel(e.title);
    if (!label) return w;
    return Math.max(w, measureWidth(label, size, font.family, font.weight));
  }, 0);

  // 每一页的内容在版心内垂直居中：
  //   先按页码能装下多少条分页，算出每页的实际内容高度，再把该页内容中心对齐到版心中心。
  const pageStartIndices = [0];
  const pageContentHeights = [];

  {
    const b1 = frontBox(page, 3);
    let capacity = b1.h - headingBlock;                     // 第 1 页扣掉"目录"标题占位
    let used = 0;
    let i = 0;
    while (i < entries.length) {
      const { rows } = measureEntry(entries[i], { size, bodyW: b1.w, shift: shiftOf(b1.w), labelW, font });
      const need = rows * lh;
      if (used + need > capacity + 1e-6 && used > 1e-6) {
        pageContentHeights.push(used + (pageStartIndices.length === 1 ? headingBlock : 0));
        pageStartIndices.push(i);
        used = 0;
        capacity = b1.h;
        continue;
      }
      used += need;
      i++;
    }
    pageContentHeights.push(used + (pageStartIndices.length === 1 ? headingBlock : 0));
  }

  const out = [];
  for (let pi = 0; pi < pageStartIndices.length; pi++) {
    const physical = 3 + pi;
    const box = frontBox(page, physical);
    const rightPage = isRightPhysical(physical);
    const cur = { type: 'toc', tocIndex: pi, lines: [], body: box, chapterId: null, chapterTitle: null, rightPage };
    out.push(cur);

    // 垂直居中：内容块中心 = 版心中心
    const contentH = pageContentHeights[pi];
    let y = box.y + box.h / 2 - contentH / 2;
    if (y < box.y) y = box.y;

    // 目录标题：只在第 1 页；'full' 居中，'inset' 右页右移、左页不动
    if (pi === 0) {
      if (full) {
        const cx = box.x + box.w / 2;
        cur.lines.push(mkLine(headingText, cx, y, hSize, hH, 'tocHeading', HEADING_FONT, { align: 'center', ax: cx }));
      } else {
        const headingShift = rightPage ? box.w * INDENT_RATIO : 0;
        cur.lines.push(mkLine(headingText, box.x + headingShift, y, hSize, hH, 'tocHeading', HEADING_FONT));
      }
      y += headingBlock;
    }

    const shift = shiftOf(box.w);
    const entryX = rightPage ? box.x + shift : box.x;
    const numAnchorX = rightPage ? box.x + box.w : box.x + box.w - shift;

    const from = pageStartIndices[pi];
    const to = (pi + 1 < pageStartIndices.length) ? pageStartIndices[pi + 1] : entries.length;
    for (let i = from; i < to; i++) {
      const { label, titleLines, num, numW, rows, colInset } = measureEntry(entries[i], {
        size, bodyW: box.w, shift, labelW, font,
      });
      const titleX = entryX + colInset;
      const numX = numAnchorX - numW;

      if (label) cur.lines.push(mkLine(label, entryX, y, size, lh, 'toc', font));
      titleLines.forEach((l, li) => {
        cur.lines.push(mkLine(l.text, titleX, y + li * lh, size, lh, 'toc', font));
      });
      // 页码固定跟第一行对齐
      cur.lines.push(mkLine(num, numX, y, size, lh, 'tocNum', font, { align: 'right', ax: numAnchorX }));

      y += rows * lh;
    }
  }

  return out;
}

export function buildFrontMatter({ entries, bookTitle, page, showToc = true, toc }) {
  const pages = [titlePage(page, bookTitle), blankPage('书名页背面')];
  if (showToc) {
    const tocPagesList = tocPages(page, entries, toc);
    pages.push(...tocPagesList);
    if (tocPagesList.length % 2 === 1) pages.push(blankPage('目录补页'));
  }
  pages.forEach((p, i) => { if (!p.body) p.body = frontBox(page, i + 1); });
  return pages;
}
