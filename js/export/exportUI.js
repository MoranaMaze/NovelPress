// file: js/export/exportUI.js
// 导出按钮：校验 → 弹窗选下载方式（只 PDF / PDF + 字体包）→ 加载字体 → 生成 → 下载
import { getState, set, resolveBookTitle } from '../state.js';
import { paginate } from '../layout/paginator.js';
import { ensureFontsReady } from '../layout/measure.js';
import { HEADING_FONT, HEADER_FOOTER_FONT, fontLoadSpec, fontKeyLabel } from '../fonts.js';
import { buildPdf, usedFontKeys } from './pdfBuilder.js';
import { loadFont } from './fontLoader.js';
import { buildFontBundle, bundleName } from './fontBundle.js';
import { showDialog, notify } from '../ui/dialog.js';

function download(bytes, name, type = 'application/pdf') {
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

/** 文件名：书名（或导入文件名）去掉系统不允许的字符；都没有时用 novelpress */
function pdfFileName(title) {
  const clean = (title || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 80);
  return `${clean || 'novelpress'}.pdf`;
}

/**
 * 导出方式：两个互斥的方框勾选（勾一个自动取消另一个），样式与面板里的勾选框一致。
 * 返回 { wrap, get() }，get() 在用户点“开始导出”时取当前选择。
 */
function buildModeOptions(defaultZip) {
  const wrap = document.createElement('div');
  wrap.className = 'np-opts';

  const mk = (title, desc) => {
    const row = document.createElement('label');
    row.className = 'np-opt';
    const box = document.createElement('input');
    box.type = 'checkbox';
    const text = document.createElement('span');
    text.className = 'np-opt-text';
    const b = document.createElement('b');
    b.textContent = title;
    const small = document.createElement('small');
    small.textContent = desc;
    text.append(b, small);
    row.append(box, text);
    wrap.append(row);
    return { row, box };
  };

  const pdf = mk('只下载 PDF', '文件里已嵌入字体，但没有转曲。');
  const zip = mk('PDF + 字体包（zip）', '连同本次实际用到的字体一起打包，直接发给印厂。');

  let choice = defaultZip ? 'zip' : 'pdf';
  const sync = () => {
    pdf.box.checked = choice === 'pdf';
    zip.box.checked = choice === 'zip';
    pdf.row.classList.toggle('selected', choice === 'pdf');
    zip.row.classList.toggle('selected', choice === 'zip');
  };
  // 不允许两个都不勾：再点一次已选中的那个，把它勾回去
  pdf.box.addEventListener('change', () => { if (!pdf.box.checked) { pdf.box.checked = true; return; } choice = 'pdf'; sync(); });
  zip.box.addEventListener('change', () => { if (!zip.box.checked) { zip.box.checked = true; return; } choice = 'zip'; sync(); });
  sync();

  return { wrap, get: () => choice };
}

async function askExportOptions({ page, pages, keys, defaultZip }) {
  const opts = buildModeOptions(defaultZip);

  const body = document.createElement('div');
  const line = (text, cls) => {
    const p = document.createElement('p');
    if (cls) p.className = cls;
    p.textContent = text;
    return p;
  };
  body.append(
    line(`即将导出 ${pages.length} 页 PDF（含 ${page.bleed}mm 出血）。`),
    line(`本次使用并将嵌入的字体：${keys.map(fontKeyLabel).join('、')}`),
    opts.wrap,
    line('文件只嵌入字体、未转曲。送印前二选一：自己用 Acrobat 转曲，或选「PDF + 字体包」把字体一起发给印厂。', 'np-hint'),
  );

  const ok = await showDialog({
    title: '导出 PDF',
    content: body,
    actions: [
      { label: '取消', value: null },
      { label: '开始导出', value: 'ok', primary: true },
    ],
  });
  return ok === 'ok' ? opts.get() : null;
}

export function mountExport(btn) {
  btn.addEventListener('click', async () => {
    const s = getState();
    if (!s.chapters.length || s.chapters.every((c) => !c.content.trim())) {
      await notify({ title: '没有可导出的内容', content: '请先导入文本并识别章节。' });
      return;
    }
    const bookTitle = resolveBookTitle(s);
    // 先等字体就绪：页眉页脚右对齐按实测字宽定位，字体没加载会退化成估算
    await ensureFontsReady([
      fontLoadSpec(s.typography.fontFamily, s.typography.fontWeight),
      fontLoadSpec(HEADING_FONT.family, HEADING_FONT.weight),
      fontLoadSpec(s.headerFooter.fontFamily || HEADER_FOOTER_FONT.family, s.headerFooter.fontWeight || HEADER_FOOTER_FONT.weight),
      fontLoadSpec(s.toc.fontFamily, s.toc.fontWeight),
    ]);
    const pages = paginate(s.chapters, s.page, s.typography, s.headerFooter, { bookTitle, showToc: s.showToc, toc: s.toc });
    if (!pages.length) {
      await notify({ title: '页面参数无效', content: '正文区放不下一行文字，请检查页边距、字号。' });
      return;
    }

    const keys = usedFontKeys(pages);
    const mode = await askExportOptions({ page: s.page, pages, keys, defaultZip: !!s.exportBundle });
    if (!mode) return;
    const withFonts = mode === 'zip';
    set('exportBundle', withFonts);                            // 记住这次的选择，下次弹窗默认它

    const label = btn.textContent;
    btn.disabled = true;
    try {
      const fontBytes = {};
      for (const k of keys) { btn.textContent = `加载字体 ${fontKeyLabel(k)}…`; fontBytes[k] = await loadFont(k); }
      btn.textContent = '生成中…';
      const bytes = await buildPdf({
        pages, page: s.page, fontBytes, title: bookTitle || 'NovelPress',
        onProgress: (i, n) => { btn.textContent = `生成中 ${i}/${n}`; },
      });
      const pdfName = pdfFileName(bookTitle);
      if (withFonts) {
        btn.textContent = '打包字体…';
        const zip = await buildFontBundle({ pdfBytes: bytes, pdfName, fontBytes, title: bookTitle });
        download(zip, bundleName(pdfName), 'application/zip');
      } else {
        download(bytes, pdfName);
      }
    } catch (e) {
      console.error(e);
      await notify({ title: '导出失败', content: e.message });
    } finally {
      btn.disabled = false;
      btn.textContent = label;
    }
  });
}
