// ★ 注意：这里必须是「值导入」而不是 `import type`。
//   markdown-it 是 `export = MarkdownIt`（CommonJS 风格），
//   类型和构造函数是同一个名字 —— 用 import type 的话
//   TS 会报 TS1361「cannot be used as a value」。
//   Token 同理：`markdown-it/lib/token.mjs` 的 .d.mts 里
//   `export default class Token`，运行时是真有构造函数的。
import MarkdownIt from 'markdown-it'
import Token from 'markdown-it/lib/token.mjs'

/**
 * ============================================================
 * 手写 markdown-it 插件：把 [1] [2] 渲染成可点击的引用角标
 * ============================================================
 *
 * 【要解决什么问题】
 *   模型输出的正文里有 "[1]" "[2]" 这种引用标记。
 *   我们要把它变成 <sup class="cite" data-cite="1">[1]</sup>，
 *   用户点一下就能跳到右侧的来源列表并高亮对应条目。
 *
 * 【为什么手写插件，而不是用现成的】
 *   现成的插件（比如 markdown-it-citation）大多是给学术引用设计���，
 *   要么要求固定格式，要么不支持「白名单过滤」。
 *   我们的核心需求是白名单 —— 模型造了 [99]，不能渲染成角标。
 *   自己写 60 行，比配一个不懂的插件更可控。
 *
 * 【markdown-it 插件的机制（必须理解）】
 *   插件通过 `md.core.ruler.push('rule_name', fn)` 注册一个「核心规则」。
 *   核心规则拿到的是已经解析好的 token 流（core block/inline 阶段），
 *   我们只改 token 的内容，最后再由 renderer 渲染。
 *
 *   三种典型做法：
 *     1. 改 inline token 的 content，在 content 里塞 HTML   ← 最危险（要自己转义）
 *     2. 用 renderer.rules 覆盖某个 token 的渲染             ← 最安全
 *     3. 在文本里插入 html_inline token                    ← 中等
 *
 *   ★ 我们用第 2 种：只改 token 的 meta / 加自定义渲染规则，
 *     绝不直接把用户文本拼成 HTML 字符串 —— 那样就是 XSS。
 *
 * 【处理流程】
 *   1. 遍历 inline token
 *   2. 对 text 类型 token，用正则把 [1] 拆出来
 *   3. 拆成 多个 token：普通文字 token + 角标 token
 *   4. 角标 token 打上 meta.citationId，并记录到 meta.citationIds
 *   5. renderer.rules.cite_citation 负责把它渲染成 <sup>
 *
 * 【白名单怎么起作用】
 *   插件不直接决定「这个编号合不合法」—— 因为渲染时才知道 sources 有哪些。
 *   所以插件只负责「把 [n] 标记出来」，合法性判断交给 renderer：
 *   renderer 收到 token 时，从 md 的全局状态（citationWhitelist）里查。
 *   查不到 → 渲染成普通文字 [99]（用户看到的是模型编的号，但不是死链接）。
 *
 * 【怎么传白名单进来】
 *   markdown-it 实例是全局单例，白名单会随每条消息变化。
 *   两种方案：
 *     A. 每条消息创建一个 markdown-it 实例（实例化成本低，几十微秒）
 *     B. 用 md.set() 存动态状态
 *   我们选 A —— 因为「一个 markdown-it 实例 = 一个确定的渲染上下文」，
 *   不会出现消息之间互相污染。这在面试里是加分点（讲清楚取舍）。
 */

/** 引用角标 token 的类型 */
export const CITATION_TOKEN_TYPE = 'cite_citation'

/** 从正文里拆出引用编号：支持 [1] [1,2] [1-3] 里的单个数字形态 */
const CITATION_RE = /\[(\d{1,3})\]/g

export interface CitationPluginOptions {
  /** 白名单：只有这些编号才渲染成角标。不传则不过滤（不推荐） */
  allowedIds?: number[]
  /** 点击回调（透传给 DOM 事件，前端自己监听 delegation） */
  onCiteClick?: (id: number) => void
}

/** 渲染上下文（每个 markdown-it 实例一份） */
interface CitationState {
  allowed: Set<number>
  onCiteClick?: (id: number) => void
}

const STATE_KEY = '__citationState'

/**
 * 创建带引用功能的 markdown-it 实例（同步版）。
 *
 * 【为什么同步而不是动态 import】
 *   markdown-it 14 是 ESM+CJS 双格式，Vite 下静态 import 拿到的就是构造函数本身，
 *   不需要动态 import。阶段 2 的 MessageBubble.vue 已经是这么用的。
 *
 * 【★ 每个消息一个实例】
 *   白名单随每条消息变化，所以「一个实例 = 一个确定的渲染上下文」，
 *   不会出现消息之间互相污染。这是刻意选的取舍（见文件头注释）。
 */
export function createMarkdownWithCitations(options: CitationPluginOptions = {}): MarkdownIt {
  const md = new MarkdownIt({
    html: false, // ★ 关键：禁用 HTML，模型输出的任何标签都当纯文本 —— 防 XSS
    linkify: true,
    breaks: true,
  })
  applyCitationPlugin(md, options)
  return md
}

/**
 * 只把插件装到一个已有的 markdown-it 实例上。
 * 单独抽出来是为了让插件逻辑可以被独立测试（不用建整个渲染管线）。
 */
export function applyCitationPlugin(md: MarkdownIt, options: CitationPluginOptions = {}) {
  const state: CitationState = {
    allowed: new Set(options.allowedIds ?? []),
    onCiteClick: options.onCiteClick,
  }
  ;(md as unknown as Record<string, unknown>)[STATE_KEY] = state

  /**
   * 核心规则：扫描 inline token，把 [n] 从正文里拆出来。
   */
  md.core.ruler.push('citation_inline', (state2) => {
    // 每次渲染前刷新白名单（因为白名单随消息变化）
    const s = (state2.md as unknown as Record<string, CitationState>)[STATE_KEY]
    if (s) {
      s.allowed = new Set(options.allowedIds ?? [])
      s.onCiteClick = options.onCiteClick
    }

    const tokens = state2.tokens
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i]
      if (token.type !== 'inline') continue

      const children = token.children
      if (!children) continue

      const newChildren: Token[] = []
      let changed = false

      for (const child of children) {
        if (child.type !== 'text' || !child.content.includes('[')) {
          newChildren.push(child)
          continue
        }

        // 把文本按 [n] 切段
        const text = child.content
        let lastIndex = 0
        CITATION_RE.lastIndex = 0
        let m: RegExpExecArray | null

        while ((m = CITATION_RE.exec(text)) !== null) {
          changed = true
          const num = Number(m[1])
          const before = text.slice(lastIndex, m.index)
          if (before) {
            const t = new Token('text', '', 0)
            t.content = before
            newChildren.push(t)
          }

          // 角标 token：type 是自定义的，交给 renderer.rules 处理
          const citeToken = new Token(CITATION_TOKEN_TYPE, '', 0)
          citeToken.content = String(num)
          citeToken.meta = { citationId: num }
          newChildren.push(citeToken)

          lastIndex = m.index + m[0].length
        }

        if (lastIndex < text.length) {
          const t = new Token('text', '', 0)
          t.content = text.slice(lastIndex)
          newChildren.push(t)
        }
      }

      if (changed) {
        token.children = newChildren
      }
    }
  })

  /**
   * 渲染规则：把角标 token 渲染成 <sup class="cite" data-cite="n">[n]</sup>
   *
   * ★ 白名单判断在这里做：不在白名单 → 渲染成普通文本（模型编的编号）。
   */
  md.renderer.rules[CITATION_TOKEN_TYPE] = (tokens, idx) => {
    const token = tokens[idx]
    const id = Number(token.content)
    const s = (md as unknown as Record<string, CitationState>)[STATE_KEY]
    const allowed = s?.allowed ?? new Set<number>()

    if (!allowed.has(id)) {
      // ★ 伪造引用：原样显示成文字，不给死链接
      return `[${id}]`
    }

    // ★ 内容里只有数字（我们从正则里取的），转义依然要做 —— 防御性习惯
    const safe = String(id).replace(/[<>&"']/g, '')
    return `<sup class="cite" data-cite="${safe}" title="来源 ${safe}">[${safe}]</sup>`
  }
}

/**
 * 提取文本里出现的所有引用编号（用于「模型有没有引用任何来源」的判断）。
 *
 * ★ 注意：这里**不做白名单过滤**，因为调用方要区分
 *   「引用了合法来源」和「引用了不存在的来源」两种情况。
 */
export function extractCitationIds(text: string): number[] {
  const ids = new Set<number>()
  const re = /\[(\d{1,3})\]/g
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    ids.add(Number(m[1]))
  }
  return [...ids].sort((a, b) => a - b)
}

/**
 * 把 chunk 原文里与 query 重叠度最高的句子标出来。
 *
 * 【为什么需要】
 *   来源面板里显示 chunk 原文可能有好几行，用户点角标后
 *   想快速看到「到底是哪一句支持了这个结论」。
 *   做法：按句号/换行切句 → 统计每句包含多少 query 词 → 取最高分句。
 *
 * @param chunkText chunk 原文
 * @param query 用户问题
 * @returns 需要高亮的句子（找不到返回 null）
 */
export function findHighlightSentence(chunkText: string, query: string): string | null {
  if (!chunkText || !query) return null

  // 把 query 按词切开（中文按 2 字滑窗 + 英文按空格）
  const queryTerms = extractTerms(query)
  if (queryTerms.length === 0) return null

  const sentences = chunkText
    .split(/(?<=[。！？；\n.!?;])/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0)

  if (sentences.length === 0) return null

  let best: string | null = null
  let bestScore = 0

  for (const sentence of sentences) {
    let score = 0
    for (const term of queryTerms) {
      if (sentence.includes(term)) score += term.length
    }
    if (score > bestScore) {
      bestScore = score
      best = sentence
    }
  }

  return bestScore > 0 ? best : null
}

/**
 * 从 query 里提取用于匹配的词。
 * 中文没有空格，用「连续 2 字滑窗」近似 bigram；英文/数字按空白切。
 */
export function extractTerms(query: string): string[] {
  const terms: string[] = []
  const cleaned = query.toLowerCase()

  // 英文与数字词
  for (const w of cleaned.match(/[a-z0-9_]+/g) ?? []) {
    if (w.length >= 2) terms.push(w)
  }

  // 中文连续片段 → bigram
  for (const seg of cleaned.match(/[\u4e00-\u9fa5]+/g) ?? []) {
    if (seg.length === 1) {
      terms.push(seg)
    } else {
      for (let i = 0; i < seg.length - 1; i++) {
        terms.push(seg.slice(i, i + 2))
      }
    }
  }

  return [...new Set(terms)]
}
