// file: js/ui/dialog.js
// 页面内模态框：基于原生 <dialog> + showModal()，背景由 ::backdrop 压暗。
// 不支持 HTMLDialogElement 的老浏览器回落到原生 confirm/alert。
//
// 用法：
//   const ok = await showDialog({ title, content, actions: [{ label: '取消', value: null }, { label: '确定', value: 'ok', primary: true }] });
//   await notify({ title: '导出失败', content: e.message });
//
// 关闭途径：点按钮 → 返回该按钮的 value；Esc / 点遮罩 / 右上角关闭 → 返回 null。

export const dialogSupported = () =>
  typeof window !== 'undefined' && typeof window.HTMLDialogElement !== 'undefined';

/** 打开模态框；content 可以是字符串或已构建好的元素 */
export function showDialog({ title, content, actions }) {
  if (!dialogSupported()) return Promise.resolve(fallback({ title, content, actions }));

  return new Promise((resolve) => {
    const dlg = document.createElement('dialog');
    dlg.className = 'np-dialog';

    const h = document.createElement('h2');
    h.className = 'np-dialog-title';
    h.textContent = title || '';

    const body = document.createElement('div');
    body.className = 'np-dialog-body';
    if (content != null) body.append(content);

    const row = document.createElement('div');
    row.className = 'np-dialog-actions';

    let done = false;
    const close = (value) => {
      if (done) return;
      done = true;
      dlg.close();
      dlg.remove();
      resolve(value);
    };

    for (const a of actions) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `btn${a.primary ? ' btn-primary' : ' btn-ghost'}`;
      b.textContent = a.label;
      b.addEventListener('click', () => close(a.value));
      row.append(b);
    }

    dlg.append(h, body, row);
    document.body.append(dlg);

    // 点遮罩关闭：只用坐标判断，避免点在对话框内边距上被误当成“点外面”
    dlg.addEventListener('click', (e) => {
      if (e.target !== dlg) return;
      const r = dlg.getBoundingClientRect();
      const inside = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
      if (!inside) close(null);
    });
    // Esc：拦下默认关闭，走统一的 close
    dlg.addEventListener('cancel', (e) => { e.preventDefault(); close(null); });

    dlg.showModal();
    const primary = row.querySelector('.btn-primary') || row.querySelector('.btn');
    primary?.focus();
  });
}

/** 老浏览器兜底：只能退化成原生 confirm/alert */
function fallback({ title, content, actions }) {
  const body = typeof content === 'string' ? content : (content && content.textContent) || '';
  const text = [title, body].filter(Boolean).join('\n\n');
  const primary = actions.find((a) => a.primary);
  if (!primary) { alert(text); return null; }
  return confirm(text) ? primary.value : null;
}

/** 提示框：只有一个按钮 */
export async function notify({ title, content, okText = '知道了' }) {
  await showDialog({ title, content, actions: [{ label: okText, value: true, primary: true }] });
}
