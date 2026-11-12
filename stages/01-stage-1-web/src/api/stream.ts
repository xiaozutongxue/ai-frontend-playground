/**
 * ============================================================
 * 阶段 1 核心：手写 SSE 流式消费
 * ============================================================
 *
 * 这是整个学习计划里最该手写的一段代码（只写这一次，之后切 AI SDK）。
 *
 * 重点理解 4 件事：
 *   1. 半包问题：网络分片可能把一个 JSON 切断 -> buffer 拼接
 *   2. 解码问题：TextDecoder 必须用 { stream: true }，否则多字节字符会乱码
 *   3. 分包问题：SSE 以 \n\n 分包，最后一段可能不完整
 *   4. 中断问题：AbortController，用户点「停止」要真的停掉网络请求
 */

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

export interface StreamHandlers {
  /** 正常内容增量 */
  onDelta?: (content: string) => void;
  /** 思考链增量（部分模型支持） */
  onReasoning?: (content: string) => void;
  /** token 用量 */
  onUsage?: (usage: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  }) => void;
  /** 错误 */
  onError?: (message: string) => void;
  /** 流结束（正常结束或出错后都会调用一次） */
  onDone?: () => void;
}

export interface StreamOptions {
  /** 上传给服务端的历史消息（只传 role/content，不要传本地状态字段） */
  messages: ChatMessage[];
  /** 用户点「停止生成」时调用这个 controller 的 abort() */
  signal?: AbortSignal;
  temperature?: number;
}

/**
 * 发一条消息并消费流式响应。
 *
 * 与手写版配套的后端接口：
 *   POST /api/chat  ->  Content-Type: text/event-stream
 *   data: {"type":"delta","content":"..."}\n\n
 *   data: [DONE]\n\n
 */
export async function streamChat(
  options: StreamOptions,
  handlers: StreamHandlers,
): Promise<void> {
  const { messages, signal, temperature = 0.7 } = options;
  const { onDelta, onReasoning, onUsage, onError, onDone } = handlers;

  try {
    const resp = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages, temperature }),
      signal, // 把 signal 交给 fetch，abort 时会真的断开 TCP 连接
    });
    if (!resp.ok) {
      // HTTP 层错误（401/429/500 等），此时还没进入流
      const text = await resp.text().catch(() => "");
      onError?.(
        `请求失败 HTTP ${resp.status}${text ? `：${text.slice(0, 200)}` : ""}`,
      );
      return;
    }
    if (!resp.body) {
      onError?.("当前浏览器不支持流式响应（Response.body 为空）");
      return;
    }

    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    while (true) {
      const { done, value } = await reader.read();
      console.log("[分片]", done, value);
      if (done) break;

      // 【坑点 2】decoder.decode(value, { stream: true })
      // 不加 stream:true，多字节字符（中文/emoji）跨分片时会被截断成乱码。
      // stream:true 表示「后面还有数据」，让解码器自己处理尾部不完整字节。
      buffer += decoder.decode(value, { stream: true });
      console.log("[原始字节]", value); // Uint8Array

      // 【坑点 3】SSE 以空行 \n\n 分包。
      // split 之后最后一段可能是不完整的（包还没收全），必须留到下一轮。
      const chunks = buffer.split("\n\n");
      buffer = chunks.pop() ?? "";
      for (const chunk of chunks) {
        for (const line of chunk.split("\n")) {
          if (!line.startsWith("data:")) continue;
          const payload = line.slice(5).trim();

          if (!payload) continue;
          if (payload === "[DONE]") {
            onDone?.();
            return;
          }

          let obj: any;
          try {
            obj = JSON.parse(payload);
          } catch {
            // 【坑点 1】理论上不该走到这里：分包已经处理干净了。
            // 留着是为了兜住「服务端发了非 JSON 的裸 data 行」这种情况。
            continue;
          }

          switch (obj.type) {
            case "delta":
              if (obj.content) onDelta?.(obj.content);
              break;
            case "reasoning":
              if (obj.content) onReasoning?.(obj.content);
              break;
            case "usage":
              if (obj.usage) onUsage?.(obj.usage);
              break;
            case "error":
              onError?.(obj.message ?? "服务端错误");
              break;
          }
        }
      }
    }

    // 正常读到流结束（服务端没发 [DONE] 也会走到这）
    onDone?.();
  } catch (err: any) {
    // abort 属于「用户主动取消」，不算错误，不弹提示
    if (err?.name === "AbortError") {
      onDone?.();
      return;
    }
    onError?.(err?.message ?? "网络异常");
    onDone?.();
  }
}
