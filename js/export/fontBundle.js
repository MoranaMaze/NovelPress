// file: js/export/fontBundle.js
// 导出后的第二个选项：把 PDF 和本次实际用到的字体打成一个 zip，直接发给印厂。
// 字体字节复用 buildPdf 已经加载好的 fontBytes，不会再下载一次。
//
// 包里结构：
//   书名.pdf
//   fonts/<字体键>.ttf     —— 只放这次排版真正用到的字重
//   交付说明.txt            —— 给印厂的说明
import { fontKeyLabel } from '../fonts.js';

const README_NAME = '交付说明.txt';

function buildReadme({ pdfName, keys, title }) {
  return [
    `书名：${title || '未命名'}`,
    '',
    '压缩包内容：',
    `  ${pdfName}    成品 PDF（已嵌入字体，未转曲）`,
    '  fonts/        本次排版实际用到的字体（TTF，按字重分开）',
    '',
    '送印前二选一：',
    '  1. 把 fonts/ 里的字体安装到出片电脑，再打开 PDF 输出；',
    '  2. 用 Adobe Acrobat 打开 PDF：文件 → 另存为其他 → 优化 PDF →',
    '     勾选“将文字转换为轮廓”（转曲），保存后输出。',
    '',
    '本次打包的字体：',
    ...keys.map((k) => `  ${k}.ttf    ${fontKeyLabel(k)}`),
    '',
    '字体为思源宋体 / 思源黑体，遵循 SIL Open Font License 1.1。',
    '',
  ].join('\n');
}

/** 打包 → Uint8Array（zip） */
export async function buildFontBundle({ pdfBytes, pdfName, fontBytes, title }) {
  const Zip = globalThis.JSZip;
  if (!Zip) throw new Error('JSZip 没有加载，无法打包字体（检查网络或 CDN）');

  const keys = Object.keys(fontBytes);
  const zip = new Zip();
  zip.file(pdfName, pdfBytes);
  for (const key of keys) zip.file(`fonts/${key}.ttf`, fontBytes[key]);
  zip.file(README_NAME, buildReadme({ pdfName, keys, title }));

  // PDF 和 TTF 本身已经压缩过，再走 DEFLATE 只是白耗 CPU，直接 STORE
  return zip.generateAsync({ type: 'uint8array', compression: 'STORE' });
}

/** 压缩包文件名：书名.pdf → 书名-含字体.zip */
export const bundleName = (pdfName) => `${pdfName.replace(/\.pdf$/i, '')}-含字体.zip`;
