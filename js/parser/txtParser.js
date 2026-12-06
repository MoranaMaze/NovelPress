// file: js/parser/txtParser.js
// txt 解析 + 章节识别 → [{ title, content }]
//
// 识别分两轮，思路来自 G:\资源任务\book\盾与剑\prep_md.py 里那套"整行标题"判定：
//
//   1) 严格轮：只认整行就是标题的行（第X章 / 第X回 / 序章 / 楔子 / 番外N / Chapter 12 / Prologue …）。
//      因为要求整行匹配、后面不能再有正文，正文里"第三章讲了…""Chapter 1 was about…"这类句子不会被误判。
//   2) 宽松轮：严格轮一章都没认出来（标题写成"第一章 风起"、"Chapter 1: The Beginning"、1. 标题 …）时，
//      才退回允许标题带文字的规则。
//
// 中英各有一套标题规则，判定顺序一致：整行优先，其次才是"标题 + 文字"。
//
// 两轮都会丢掉"内容为空"的段：txt 开头常见一整页目录，每行一个标题、下面没有正文，
// 这些空段会被丢弃，不会在章节列表里排第一。
//
// 书前的书名、作者、简介等非标题文字统一归到"前言"；如果这段只有"目录"两个字，直接忽略。
//
// TODO: 硬换行（每行固定宽度折行）的 txt 需要先做段落合并，目前按"一行一段"处理

/* ---------- 英文 ---------- */

// 数字形式：阿拉伯数字 / 大写的罗马数字 / 英文数词。
// 罗马数字只认大写，否则 "Chapter civil" 这类词也会被当成罗马数字。
const EN_NUM_PARTS = [
  /^(\d{1,4})(.*)$/,
  /^([IVXLCDM]{1,7})(.*)$/,
  /^(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)(.*)$/i,
];

// Prologue / Epilogue / Preface …（可带罗马数字或数字编号）
const EN_SPECIAL = /^(?:prologue|epilogue|preface|foreword|introduction|afterword|appendix|interlude)(?:\s+[IVXLCDM\d]{1,4})?$/i;

/** 匹配 "Chapter X …"，返回编号后面的部分；不是英文 Chapter 行时返回 null */
function enChapterRest(t) {
  const m = /^chapter\s+(.*)$/i.exec(t);
  if (!m) return null;
  for (const re of EN_NUM_PARTS) {
    const hit = re.exec(m[1]);
    if (hit) return hit[2];
  }
  return null;
}

/** 严格轮：整行只有 "Chapter X"（或 Prologue 一类） */
function isEnStrict(t) {
  const rest = enChapterRest(t);
  if (rest !== null) return rest.trim() === '';
  return EN_SPECIAL.test(t);
}

/**
 * 宽松轮：允许 "Chapter 1: Title" / "Chapter 1 - Title" / "Chapter 1 Title"。
 * 尾段要么以标点开头，要么以大写字母开头——"Chapter 1 was about him." 这种正文句子
 * 尾段是小写，会被排除（这里不能整体加 i 标志，否则 [A-Z] 会匹配小写）。
 */
function isEnLoose(t) {
  const rest = enChapterRest(t);
  if (rest === null) return EN_SPECIAL.test(t);
  if (!rest.trim()) return true;
  if (rest.length > 70) return false;
  if (/^\s*[:.·\-—]\s*\S/.test(rest)) return true;
  return /^\s+[A-Z]/.test(rest);
}

/* ---------- 中文 ---------- */

// 严格轮：整行标题（不含标题文字）
const STRICT_CN = [
  /^第\s*[零〇一二三四五六七八九十百千万两0-9０-９]{1,6}\s*[章回节卷集部篇]$/,
  /^(?:序章|序言|楔子|引子|序|前言|后记|尾声|终章)$/,
  /^番外(?:[零〇一二三四五六七八九十百千万两0-9０-９]{1,4})?$/,
];

// 宽松轮：标题可以带文字（最多 30 字），也认 1. 标题、纯数字编号
const LOOSE_CN = [
  /^第\s*[零〇一二三四五六七八九十百千万两\d]+\s*[章节回卷集部篇].{0,30}$/,          // 第X章 / 第X章 标题
  /^\d{1,4}\s*[.、．]\s*\S.{0,30}$/,                                                   // 1.标题 / 1、标题
  /^\d{1,4}$/,                                                                         // 纯数字编号
  /^(?:序章|序言|序|楔子|引子|前言|后记|尾声|终章|番外.{0,20})$/,
];

const cleanLines = (lines) => lines.map((l) => l.trim()).filter(Boolean).join('\n');

const isStrictHeading = (line) => {
  const t = line.trim();
  if (!t) return false;
  return STRICT_CN.some((re) => re.test(t)) || isEnStrict(t);
};

/** 宽松轮判定：中文保留原有的长度与句末标点约束，避免把整句正文当标题 */
export function isHeading(line) {
  const t = line.trim();
  if (!t) return false;
  if (isEnLoose(t)) return true;
  if (t.length > 50 || /[。！？”"]$/.test(t)) return false;
  return LOOSE_CN.some((re) => re.test(t));
}

/**
 * 按 test() 切段：每个标题开启一段，标题前的行进 preface。
 * 内容为空的段（连续两个标题、目录页）直接丢掉。
 */
function collect(lines, test) {
  const segs = [];
  const pre = [];
  let cur = null;
  for (const line of lines) {
    if (test(line)) {
      cur = { title: line.trim(), lines: [] };
      segs.push(cur);
    } else if (cur) {
      cur.lines.push(line);
    } else {
      pre.push(line);
    }
  }
  return { kept: segs.filter((s) => cleanLines(s.lines)), pre };
}

const looksLikeTocHeading = (s) => /^目\s*录$/.test(s);

function finalize({ kept, pre }) {
  const result = kept.map((s) => ({ title: s.title, content: cleanLines(s.lines) }));
  const preface = cleanLines(pre);
  if (preface && !looksLikeTocHeading(preface)) result.unshift({ title: '前言', content: preface });
  return result;
}

export function parseTxt(text) {
  const lines = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');

  // 1) 严格轮：至少认出 2 章才算数，避免单章书被误判
  const strict = collect(lines, isStrictHeading);
  if (strict.kept.length >= 2) return finalize(strict);

  // 2) 宽松轮
  const loose = collect(lines, isHeading);
  if (loose.kept.length) return finalize(loose);

  // 3) 兜底：没有标题 → 按连续空行分段 → 全当一章
  const sections = text.replace(/\r\n?/g, '\n').split(/\n\s*\n\s*\n+/).map((s) => cleanLines(s.split('\n'))).filter(Boolean);
  if (sections.length > 1) return sections.map((c, i) => ({ title: `第 ${i + 1} 节`, content: c }));
  return [{ title: '正文', content: cleanLines(lines) }];
}
