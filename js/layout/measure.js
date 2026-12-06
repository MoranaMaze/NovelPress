// file: js/layout/measure.js
// 真实字宽测量：用 canvas 按 @font-face 的同一份 TTF 量 advance，换算成 mm。
//
// 为什么要它：textMetrics 的 charWidth 是估算（全角 1em / 半角 0.5em），
// 但思源字体里数字是比例宽（黑体 0.6089em、宋体 0 约 0.5571em），`·` 在宋体里只有 0.3271em。
// 页眉页脚这类"右端必须跟正文右边界严丝合缝"的排版，用估算反推 x 会差出零点几毫米。
//
// 字体没加载完、或没有 DOM（Node 里跑排版自检）时，回落到 textMetrics 的估算，行为与旧版一致。
// 调用方（预览重建、导出）应在 paginate 之前 await ensureFontsReady(...)，否则会走回落分支。
import { fontLoadSpec } from '../fonts.js';
import { textWidth, PT_MM } from './textMetrics.js';

const SIZE_PX = 100;          // 用大字号量再按比例换算，减少亚像素误差
let ctx = null;
const cache = new Map();      // `${字体描述}|${文字}` → 宽度（em）

function canvasCtx() {
  if (ctx) return ctx;
  if (typeof document === 'undefined' || !document.createElement) return null;
  ctx = document.createElement('canvas').getContext('2d');
  return ctx;
}

/** 该字体描述是否已经就绪（未就绪时 measureText 会量到别的字体上） */
const fontReady = (spec) =>
  typeof document !== 'undefined' && !!document.fonts && document.fonts.check(spec);

/** 等待字体就绪；specs 为 fontLoadSpec() 产出的描述串数组 */
export async function ensureFontsReady(specs) {
  if (typeof document === 'undefined' || !document.fonts || !document.fonts.load) return;
  const list = [...new Set(specs.filter(Boolean))];
  try {
    await Promise.all(list.map((sp) => document.fonts.load(sp, '中文Ab1·001 ')));
  } catch { /* 加载失败就留给 measureWidth 回落估算 */ }
}

/**
 * 一行文字的真实宽度（mm）。
 * family / weight 与分页结果里的字体一致，所以预览（CSS 渲染）与 PDF（嵌入同一份 TTF）宽度相同。
 */
export function measureWidth(text, sizePt, family, weight) {
  const s = String(text ?? '');
  if (!s) return 0;
  const spec = fontLoadSpec(family, weight, SIZE_PX);
  const c = canvasCtx();
  if (!c || !fontReady(spec)) return textWidth(s, sizePt);   // 回落：估算
  const key = `${spec}|${s}`;
  let em = cache.get(key);
  if (em == null) {
    c.font = spec;
    em = c.measureText(s).width / SIZE_PX;
    cache.set(key, em);
  }
  return em * sizePt * PT_MM;
}
