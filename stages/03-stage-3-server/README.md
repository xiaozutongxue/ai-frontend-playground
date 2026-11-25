# 阶段 3 后端 · RAG + 引用溯源

> 目录：`stages/03-stage-3-server`
> 端口：**8789**
> 自检：`node src/selftest.js` → **130 条断言全绿**（不需要 API key）
> 评估：`node eval/run-eval.js --compare`

---

## 一、这一阶段在解决什么

阶段 2 的回答是「模型说的」。**阶段 3 的回答是「凭什么这么说」。**

RAG = Retrieval-Augmented Generation：先从知识库检索资料，把资料塞进 prompt，再让模型基于资料回答。

**三段式**：
```
切分（chunk）→ 检索（retrieve）→ 生成（generate）
```
排查任何 RAG 问题，都先判断**哪一段坏了**：
- 检索段坏 → 调 chunk / topK / 权重 / 换 embedding
- 生成段坏 → 调 prompt / 换模型 / 加约束

---

## 二、目录结构

```
src/
├── index.js                 Express 入口（8789）
├── chat.js                  ★ SSE 接口：检索 → 生成 → 引用映射
├── llm.js                   createOpenAI + openai.chat(model)
├── selftest.js              130 条断言（不需要 key）
├── rag/
│   ├── chunker.js           ★ 手写递归字符切分（200 字 / 重叠 50）
│   ├── similarity.js        ★ 手写余弦相似度 + min-max 归一化
│   ├── bm25.js              ★ 手写 BM25（中文 Intl.Segmenter + bigram 降级）
│   ├── retriever.js         ★ 混合检索（向量 0.7 + BM25 0.3）
│   ├── rerank.js            轻量重排（语义 + 词覆盖 + 长度惩罚）
│   ├── embeddings.js        Mock / OpenAI 兼容 / 缓存三种 embedding provider
│   ├── answer.js            ★ 引用注入 + 白名单 + 诚实降级
│   └── knowledge.js         markdown 章节切分 + 知识库装载
├── knowledge/
│   ├── orders.md            结构化数据（订单号/错误码）→ 测精确匹配
│   └── policy.md            自然语言政策 → 测语义召回
├── eval/
│   ├── qa.json              20 条问答集
│   └── run-eval.js          ★ 三指标 + 5 个调参变体
└── docs/
    ├── RAG-决策笔记.md       3.0 产出：选型与决策
    └── RAG-调参对比.md       ★ 3.5 产出：调参对比表 + 结论
```

---

## 三、★ 六个核心实现

### 1. 手写 chunker（`rag/chunker.js`）

**三级递归切分**：`\n\n` 段落边界 → 句末标点 `。！？；.!?;` → 硬切。

**两个关键细节**：
- `splitByDelimiter` **保留分隔符** —— 否则 `start/end` 偏移全错，引用定位会指错地方
- `applyOverlap` 用「起点回退 overlap 字符 + 取连续原文」，**不是**「拼接前块尾部」
  - 后者会产生「半个句子 + 半个句子」，语义上不连贯，embedding 质量差

**防死循环**：`overlap >= size` 直接抛错。

### 2. 手写相似度（`rag/similarity.js`）

`cosineSimilarity` + `normalizeScores`（min-max）。

**为什么用余弦不用欧氏**：余弦衡量**方向**不衡量**长度**。而 embedding 的模长与文本长度正相关，用欧氏会系统性地惩罚长文档。

**维度不一致抛错** —— 因为「换 embedding 模型后必须重建索引」是硬约束。

### 3. 手写 BM25（`rag/bm25.js`）

公式：
```
score(D,Q) = Σ IDF(qi) × (f(qi,D) × (k1+1)) / (f(qi,D) + k1 × (1 - b + b × |D|/avgdl))
```
- `k1 = 1.5`（词频饱和速度）、`b = 0.75`（长度归一化强度）
- IDF 用 Lucene 变体 `log(1 + (N - df + 0.5)/(df + 0.5))` 保证非负

**中文分词**：`Intl.Segmenter('zh-Hans', {granularity:'word'})` 取 `isWordLike` 段；异常或为空时降级到 **bigram**（中文单字 + 二元组）。

### 4. 混合检索（`rag/retriever.js`）

```
score = normalize(余弦) × 0.7 + normalize(BM25) × 0.3
```

**★ 为什么 BM25 分必须归一化**：BM25 原始分是无界正数，向量分是 [-1,1]。不归一化直接加权 = BM25 完全主导，混合检索退化成纯 BM25。

**为什么归一化用 min-max**：本次检索结果内部的相对排名最重要（min-max 把最高分映射到 1）。

### 5. 引用注入 + 白名单（`rag/answer.js`）★ 阶段 3 核心

**数据流**：
```
1. 后端分配编号（citationId 从 1 开始）→ 拼成 context
2. 连同 context 发给模型
3. 模型输出里带 [1][2]
4. 后端解析编号 → 白名单过滤 → 映射回真实 chunk 元数据
5. 前端拿到 {编号 → 来源} 的映射
```

**★ 关键原则：模型负责「引用哪个」，后端负责「编号是什么」**

如果让模型自己编号，它会造出 `[99]`。所以：
- 编号由**后端**分配（模型看到的编号是后端给的）
- 模型输出后，后端用**白名单**过滤
- 伪造的编号 → `droppedCitationIds` → 前端显式提示「已忽略」

**诚实降级**（4 种情况）：
| 情况 | 处理 |
|---|---|
| 检索为空 | 不调模型，直接说「知识库里没有相关内容」 |
| 最高分低于阈值 | 同上，说明「没找到足够相关的内容」 |
| 模型输出全是白名单外编号 | 视为无依据 |
| 模型明说「资料不足」 | 前端展示「基于 N 条资料生成」而不是伪装有依据 |

**★ RAG 最大的风险不是答错，而是「一本正经地编」。**

### 6. 三种 embedding provider（`rag/embeddings.js`）

| Provider | 说明 |
|---|---|
| `MockEmbedding` | 确定性哈希伪向量，dim=64，**无语义能力**，只能验证链路通不通 |
| `OpenAIEmbedding` | 走 OpenAI 兼容协议，支持 DashScope `text-embedding-v3` / 智谱 `embedding-3` / Ollama `bge-m3`、`nomic-embed-text` / OpenAI `text-embedding-3-small` |
| `CachedEmbedding` | key = `model + '::' + sha1(text)` |

**★ model 必须在缓存 key 里** —— 换模型 = 缓存全失效。

**★ 不要用对话模型做 embedding**（qwen2.5:7b 这类），质量差且慢。

---

## 四、SSE 协议

阶段 3 用**自定义 NDJSON/SSE 协议**（`data: {...}\n\n`），不用 AI SDK 的 UI Message Stream —— 因为要塞 `sources` 和 `retrieval status`，UI Message Stream 没有自定义载荷的通用位置。

| 事件 | 载荷 |
|---|---|
| `retrieval` | `stage: retrieving\|retrieved\|degraded`、`query`、`foundCount`、`keptCount`、`reason` |
| `delta` | `content`（正文增量） |
| `sources` | `sources[]`（含 `index`/`chunkId`/`source`/`section`/`text`/`score`/`vectorScore`/`bm25Score`） |
| `citations` | `used[]`、`dropped[]`、`citations[]` |
| `usage` | `inputTokens`/`outputTokens`/`totalTokens` |
| `degraded` | `message`、`reason` |
| `error` | `message` |
| `done` | — |

**端点**：
- `POST /api/chat`
- `GET /api/rag/config` —— 前端拉当前配置（调参实验用）
- `GET /api/health`

---

## 五、跑起来

```bash
cd stages/03-stage-3-server
copy .env.example .env      # 填 LLM_API_KEY（以及可选的 EMBEDDING_*）
node src/index.js            # → http://localhost:8789
```

### 没有 key 也能跑

- embedding 自动降级到 `MockEmbedding`
- 检索链路、引用映射、前端交互全部可跑
- 调模型时会 401（前端显示错误横幅）

**★ 但要看到有意义的召回效果，必须配真实 embedding 模型。**

### `.env` 配置项

| 变量 | 默认 | 说明 |
|---|---|---|
| `LLM_API_KEY` / `LLM_BASE_URL` / `LLM_MODEL` | — / — / `deepseek-chat` | 对话模型 |
| `EMBEDDING_API_KEY` / `EMBEDDING_BASE_URL` / `EMBEDDING_MODEL` / `EMBEDDING_DIM` | — / — / — / 1024 | 不填则用 mock |
| `RAG_CHUNK_SIZE` | 200 | chunk 字符数 |
| `RAG_CHUNK_OVERLAP` | 50 | 重叠字符数 |
| `RAG_TOP_K` | 20 | 召回条数 |
| `RAG_FINAL_K` | 3 | 重排后保留条数 |
| `RAG_MIN_SCORE` | 0.25 | 相似度阈值 |
| `RAG_VECTOR_WEIGHT` / `RAG_BM25_WEIGHT` | 0.7 / 0.3 | 混合权重 |
| `RAG_RERANK` | 1 | 是否启用重排 |

---

## 六、评估（3.5）

```bash
node eval/run-eval.js                  # 基线
node eval/run-eval.js --verbose        # 逐条明细
node eval/run-eval.js --compare        # ★ 5 个变体对比表
node eval/run-eval.js --variant=variant-d   # 纯向量（看它怎么崩）
```

**三个指标**：
| 指标 | 算法 | 衡量 |
|---|---|---|
| Recall@K | 命中的期望来源数 / 期望来源总数 | 检索层 |
| 引用准确率 | 合法引用 / 全部引用 | 生成层 |
| 无依据率 | 伪造引用 / 全部引用 | 生成层（幻觉） |

**★ 最重要的发现**：变体 D（纯向量）完全命中从 80% → 25%，全部挂在**订单号 / 错误码**这类精确匹配问题上。
→ 混合检索不是调优项，是**结构性必需**。详见 `docs/RAG-调参对比.md`。

---

## 七、自测题（10 道）

1. 为什么用余弦不用欧氏距离？
2. chunk 为什么要重叠？重叠用「拼接前块尾部」和「回退起点取连续原文」有什么区别？
3. BM25 的 k1 和 b 分别控制什么？
4. 为什么 BM25 分数必须归一化才能和向量分加权？
5. 纯向量检索在什么内容上会系统性失效？为什么？
6. 引用编号为什么必须由后端分配？伪造引用怎么处理？
7. RAG 的四种诚实降级分别是什么？
8. 检索层指标和生成层指标分别是什么？为什么必须分开看？
9. embedding 缓存的 key 为什么必须包含 model？换模型后要重做什么？
10. 什么规模下该从内存数组换成 pgvector？（三个触发条件）

---

## 八、常见问题

**Q：`No output generated. Check the stream for errors.`**
A：没配 `LLM_API_KEY`（DeepSeek 返回 401）。检索链路是通的，只是生成失败。

**Q：中文 BM25 效果不好？**
A：检查 `Intl.Segmenter` 是否可用（Node 18+ 都有）。降级到 bigram 也能用，只是精度差一些。

**Q：换 embedding 模型后报错？**
A：`assertSameDimension` 会提示「换 embedding 模型后必须重建索引」—— 这是设计如此，重新装载知识库即可。

**Q：为什么 PowerShell 控制台里日志是乱码？**
A：stdout 编码问题，不影响功能。用 `chcp 65001` 可以修。
