/**
 * ============================================================
 * rag/similarity.js —— 手写余弦相似度 + 向量工具
 * ============================================================
 *
 * 【为什么用余弦而不是欧氏距离】
 * 余弦衡量的是**方向**（语义），不关心**长度**（向量模长）。
 * embedding 向量的模长通常和「文本有多长/信息量有多大」正相关，
 * 用欧氏距离的话，长文档会天然离得远 —— 那是长度差，不是语义差。
 * 所以文本相似度一律用余弦。
 *
 * 【余弦值能直接当相似度阈值用吗】
 * 能，但**必须跟着 embedding 模型走**：
 *   - 理论范围 [-1, 1]，越接近 1 越像
 *   - 但不同模型训练出来的分布差异极大：
 *     有的模型把「相关」压缩在 0.7~0.9，有的关系好的也只有 0.5
 *   - 所以阈值不能抄别人的数字，必须用自己的评估集实测
 *
 * 【几个必须处理的边界情况】
 *   - 零向量：模长为 0 → 分母为 0 → 返回 NaN。会污染排序（NaN 比较永远是 false）
 *   - 长度不一致：必须显式报错，不能让它算出一个诡异的数字
 *   - 含 NaN/Infinity：污染后续所有计算
 */

/**
 * 余弦相似度。
 *
 * @param {number[]} a
 * @param {number[]} b
 * @returns {number} [-1, 1]；零向量返回 0
 * @throws {TypeError} 长度不一致
 */
export function cosineSimilarity(a, b) {
  assertVector(a, 'a')
  assertVector(b, 'b')

  if (a.length !== b.length) {
    throw new TypeError(
      `cosineSimilarity: 向量维度不一致（a=${a.length}, b=${b.length}）。` +
        `换 embedding 模型后必须重建索引，否则会算错分。`,
    )
  }

  let dot = 0
  let na = 0
  let nb = 0
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i]
    na += a[i] * a[i]
    nb += b[i] * b[i]
  }

  const denom = Math.sqrt(na) * Math.sqrt(nb)
  // 零向量：模长为 0，无法定义方向。返回 0（视为「完全不相似」）而不是 NaN。
  if (denom === 0) return 0

  const score = dot / denom
  // 浮点误差可能让结果超出 [-1, 1]，夹一下
  return Math.max(-1, Math.min(1, score))
}

/**
 * 批量计算：query 对每个向量算余弦。
 *
 * @param {number[]} query
 * @param {number[][]} vectors
 * @returns {number[]}
 */
export function cosineSimilarityBatch(query, vectors) {
  return vectors.map((v) => cosineSimilarity(query, v))
}

/**
 * 欧氏距离（辅助理解用，本阶段检索不采用）。
 * 附带返回相似度（1 归一化后），方便和余弦对比。
 */
export function euclideanDistance(a, b) {
  assertVector(a, 'a')
  assertVector(b, 'b')
  if (a.length !== b.length) {
    throw new TypeError(`euclideanDistance: 向量维度不一致（a=${a.length}, b=${b.length}）`)
  }
  let sum = 0
  for (let i = 0; i < a.length; i++) {
    const d = a[i] - b[i]
    sum += d * d
  }
  return Math.sqrt(sum)
}

/**
 * 归一化（把向量缩放到单位长度）。
 * 用途：有些 embedding 模型返回的向量没归一化，
 * 直接算余弦虽然对，但先归一化能让点积直接等于余弦，检索更快。
 */
export function normalizeVector(v) {
  assertVector(v, 'v')
  let sum = 0
  for (let i = 0; i < v.length; i++) sum += v[i] * v[i]
  const norm = Math.sqrt(sum)
  if (norm === 0) return v.slice()
  return v.map((x) => x / norm)
}

/**
 * dot product（点积）。
 * 如果两边都归一化过，dot === cosine，可以省掉 sqrt。
 */
export function dotProduct(a, b) {
  assertVector(a, 'a')
  assertVector(b, 'b')
  if (a.length !== b.length) {
    throw new TypeError(`dotProduct: 向量维度不一致（a=${a.length}, b=${b.length}）`)
  }
  let dot = 0
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i]
  return dot
}

/**
 * 校验：是不是一个合法的「向量」。
 *
 * 为什么要单独校验（而不是让计算自然出错）：
 *   - 维度不一致时，长度不匹配的 for 循环会静默截断，算出一个看起来正常但完全错误的分数
 *   - 含 NaN 时，NaN 会一路传染到排序里，最后「最高分」也变 NaN
 *   显式报错，才能在问题扩散之前抓住。
 */
export function assertVector(v, label = 'vector') {
  if (!Array.isArray(v)) {
    throw new TypeError(`${label} 必须是数组`)
  }
  if (v.length === 0) {
    throw new TypeError(`${label} 不能是空数组`)
  }
  for (let i = 0; i < v.length; i++) {
    const x = v[i]
    if (typeof x !== 'number' || !Number.isFinite(x)) {
      throw new TypeError(`${label}[${i}] 必须是有限数字，收到 ${x}`)
    }
  }
}

/**
 * min-max 归一化：把一组分数映射到 [0, 1]。
 *
 * 为什么混合检索需要它：
 *   向量相似度天然在 [-1, 1]，BM25 分数无上界（可能是几十）。
 *   不归一化直接加权 = BM25 直接淹没向量分。
 *
 * 边界情况：
 *   - max == min（所有分数一样）→ 除以 0 → 返回全 0（不制造 NaN）
 *   - 空数组 → 返回空数组
 *
 * @param {number[]} scores
 * @returns {number[]}
 */
export function normalizeScores(scores) {
  if (!Array.isArray(scores) || scores.length === 0) return []
  let min = Infinity
  let max = -Infinity
  for (const s of scores) {
    if (!Number.isFinite(s)) continue
    if (s < min) min = s
    if (s > max) max = s
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) {
    return scores.map(() => 0)
  }
  const span = max - min
  if (span === 0) return scores.map(() => 0)
  return scores.map((s) => (s - min) / span)
}
