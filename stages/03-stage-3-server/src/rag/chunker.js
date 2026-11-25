/**
 * ============================================================
 * rag/chunker.js —— 手写递归字符切分器
 * ============================================================
 *
 * 【为什么手写而不直接用现成的】
 * 现成的当然能用，但手写一遍你才知道「chunk 大小 / 重叠 / 切分策略」这三个参数
 * 到底意味着什么。3.5 调参实验时你会真的去改这些数字 —— 没手写过你根本不敢改。
 *
 * 【切分的三个层级（递归的由来）】
 *   1. 优先按段落边界切（\n\n）—— 段落是最强的语义边界
 *   2. 段落太长 → 按句子边界切（。！？）—— 句子是次强的语义边界
 *   3. 还是太长 → 硬切（按字符数）—— 兜底，保证永远能切完
 *
 *   「递归」= 上一层切不动就下沉到下一层，直到能切。
 *
 * 【为什么必须有重叠 overlap】
 * 不重叠会把句子切断。检索时召回的是半句话 → 模型看到残缺上下文 → 生成质量崩。
 * 重叠的作用：让被切开的那句话，在相邻两块里都完整出现一次。
 *
 * 【一个必须知道的边界情况】
 * 如果 size <= overlap，会死循环（每切一刀，剩余长度不减）。
 * 所以下面有硬校验：size 必须 > overlap，否则直接抛错。
 */

/** 默认参数：200 字符一块，重叠 50 */
export const DEFAULT_CHUNK_SIZE = 200
export const DEFAULT_CHUNK_OVERLAP = 50

/** 句子边界字符（中英文） */
const SENTENCE_ENDINGS = ['。', '！', '？', '；', '.', '!', '?', ';']

/**
 * 切分一段文本。
 *
 * @param {string} text            原始文本
 * @param {object} [options]
 * @param {number} [options.size=200]        目标块大小（字符）
 * @param {number} [options.overlap=50]      相邻块重叠字符数
 * @param {string} [options.source='']       来源标识（文件名）
 * @param {string} [options.section='']      章节标识
 * @param {string} [options.chunkIdPrefix=''] chunkId 前缀
 * @returns {Array<{chunkId:string, source:string, section:string, text:string, index:number, start:number, end:number}>}
 */
export function chunkText(text, options = {}) {
  const {
    size = DEFAULT_CHUNK_SIZE,
    overlap = DEFAULT_CHUNK_OVERLAP,
    source = '',
    section = '',
    chunkIdPrefix = 'c',
  } = options

  // ---- 参数校验（防止死循环，也防止无意义配置）----
  if (typeof text !== 'string') {
    throw new TypeError('chunkText: text 必须是字符串')
  }
  if (!Number.isFinite(size) || size <= 0) {
    throw new RangeError(`chunkText: size 必须是正数，收到 ${size}`)
  }
  if (!Number.isFinite(overlap) || overlap < 0) {
    throw new RangeError(`chunkText: overlap 必须是非负数，收到 ${overlap}`)
  }
  if (overlap >= size) {
    // ★ 关键校验：overlap >= size 会导致步进量 size - overlap <= 0，
    //   切分位置永远不前进 → 死循环。
    throw new RangeError(
      `chunkText: overlap (${overlap}) 必须小于 size (${size})，否则会死循环`,
    )
  }

  // ---- 空文档：直接返回空数组，不产出空块 ----
  if (text.trim() === '') {
    return []
  }

  const pieces = splitRecursive(text, size)

  // ---- 相邻块之间加重叠 ----
  // 关键点：重叠是在「已经切好」的块之间做的，起点用回退量计算，
  // 而不是简单地把前一块的尾巴字符串拼上去 —— 因为前一块的尾部
  // 可能正好切在句子中间，拼接会产生半个句子。
  // 用「按字符回退 overlap 个字符」的方式，保证重叠区域是连续的原文。
  const merged = applyOverlap(pieces, overlap, size)

  // ---- 组装元信息 ----
  return merged.map((piece, index) => ({
    chunkId: `${chunkIdPrefix}${index + 1}`,
    source,
    section,
    text: piece.text,
    index,
    // start/end 是这段文字在**原文**中的字符偏移（近似：重叠会让偏移重叠）
    start: piece.start,
    end: piece.end,
  }))
}

/**
 * 把多篇文档一起切分（知识库入口用）。
 *
 * @param {Array<{source:string, section?:string, text:string}>} documents
 * @param {object} [options] 同 chunkText
 */
export function chunkDocuments(documents, options = {}) {
  const out = []
  for (const doc of documents) {
    const chunks = chunkText(doc.text, {
      ...options,
      source: doc.source,
      section: doc.section ?? '',
      // ★ chunkId 必须全局唯一：多篇文档 / 同一篇文档的多个章节拼在一起时，
      //   如果每段都从 c1 开始，引用编号映射就会张冠李戴。
      //   所以前缀里带上 source + section（section 里的斜杠等字符要替换掉）。
      chunkIdPrefix: `${options.chunkIdPrefix ?? 'c'}_${sanitizeId(doc.source)}_${sanitizeId(doc.section ?? '')}_`,
    })
    // 重新编号 index，让它反映「在整批里的位置」
    for (const c of chunks) {
      c.index = out.length
      out.push(c)
    }
  }
  return out
}

/**
 * 把标识里的特殊字符换成下划线，保证 chunkId 可读且安全。
 */
function sanitizeId(s) {
  return String(s).replace(/[^a-zA-Z0-9\u4e00-\u9fa5]+/g, '_')
}

/* ------------------------------------------------------------------ *
 * 内部实现
 * ------------------------------------------------------------------ */

/**
 * 递归切分：返回 [{ text, start, end }]
 */
function splitRecursive(text, size) {
  const pieces = []

  // 第一层：按段落边界切
  const paragraphs = splitByDelimiter(text, /\n\n+/)
  for (const para of paragraphs) {
    if (para.text.length <= size) {
      pieces.push(para)
      continue
    }
    // 第二层：段落太长 → 按句子边界切
    const sentences = splitBySentence(para.text, para.start)
    let buffer = ''
    let bufferStart = para.start

    for (const sent of sentences) {
      // 单句就超长 → 第三层：硬切
      if (sent.text.length > size) {
        // 先把缓冲区里的内容吐出去
        if (buffer) {
          pieces.push({ text: buffer, start: bufferStart, end: bufferStart + buffer.length })
          buffer = ''
        }
        // 硬切这个超长句
        for (const hard of hardSplit(sent.text, size, sent.start)) {
          pieces.push(hard)
        }
        bufferStart = sent.start + sent.text.length
        continue
      }

      if (buffer.length + sent.text.length > size && buffer.length > 0) {
        pieces.push({ text: buffer, start: bufferStart, end: bufferStart + buffer.length })
        bufferStart = bufferStart + buffer.length
        buffer = sent.text
      } else {
        buffer += sent.text
      }
    }
    if (buffer) {
      pieces.push({ text: buffer, start: bufferStart, end: bufferStart + buffer.length })
    }
  }

  return pieces.filter((p) => p.text.length > 0)
}

/**
 * 按分隔符切分，保留分隔符（分隔符属于前一段）。
 * 这样拼回去时内容和原文一致，start/end 偏移才准确。
 */
function splitByDelimiter(text, delimiterRe) {
  const out = []
  let cursor = 0
  const re = new RegExp(delimiterRe.source, 'g')

  let m
  while ((m = re.exec(text)) !== null) {
    const end = m.index + m[0].length
    out.push({ text: text.slice(cursor, end), start: cursor, end })
    cursor = end
    if (re.lastIndex === m.index) re.lastIndex++ // 防空匹配死循环
  }
  if (cursor < text.length) {
    out.push({ text: text.slice(cursor), start: cursor, end: text.length })
  }
  return out.filter((p) => p.text.length > 0)
}

/**
 * 按句子边界切分。句末标点跟着前一句走。
 * 找不到句末标点的超长文本会被整段交给上层硬切。
 */
function splitBySentence(text, offset = 0) {
  const out = []
  let start = 0

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (!SENTENCE_ENDINGS.includes(ch)) continue

    let end = i + 1
    // 吃掉紧跟的引号/括号等收尾符号
    while (end < text.length && '”"\'）)》」』'.includes(text[end])) end++

    out.push({ text: text.slice(start, end), start: offset + start, end: offset + end })
    start = end
    i = end - 1
  }

  if (start < text.length) {
    out.push({ text: text.slice(start), start: offset + start, end: offset + text.length })
  }
  return out.filter((s) => s.text.length > 0)
}

/**
 * 硬切：纯粹按字符数切，没有语义保证。兜底用。
 */
function hardSplit(text, size, offset = 0) {
  const out = []
  for (let i = 0; i < text.length; i += size) {
    const end = Math.min(i + size, text.length)
    out.push({ text: text.slice(i, end), start: offset + i, end: offset + end })
  }
  return out
}

/**
 * 给相邻块加重叠。
 *
 * 实现方式：对第 i 块（i>0），把它的起点**回退** overlap 个字符，
 * 并把回退到的那段原文接到块尾。
 *
 * 为什么不用「把前一块的尾部拼上来」：
 *   前一块的尾部可能正好切在句子中间，拼接会产生半个句子 + 半个句子。
 *   回退方式保证重叠区域是**连续的原文**，语义完整。
 */
function applyOverlap(pieces, overlap, size) {
  if (overlap <= 0 || pieces.length <= 1) return pieces

  const out = []
  for (let i = 0; i < pieces.length; i++) {
    const cur = pieces[i]
    if (i === 0) {
      out.push({ ...cur })
      continue
    }
    const prev = pieces[i - 1]
    // 回退起点 = 当前块起点 - overlap，但不能越过文档开头
    const back = Math.min(overlap, cur.start)
    const newStart = cur.start - back
    const overlapText = prev.end > newStart ? textBetween(pieces, newStart, cur.start) : ''
    out.push({
      text: overlapText + cur.text,
      start: newStart,
      end: cur.end,
    })
  }
  return out
}

/**
 * 从 pieces 里取 [from, to) 区间的原文。
 * 因为 pieces 是按顺序切分的，区间可能横跨多块。
 */
function textBetween(pieces, from, to) {
  let result = ''
  for (const p of pieces) {
    const s = Math.max(p.start, from)
    const e = Math.min(p.end, to)
    if (e > s) {
      result += p.text.slice(s - p.start, e - p.start)
    }
  }
  return result
}
