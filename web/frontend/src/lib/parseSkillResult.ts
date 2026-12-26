/**
 * 从 Agent 回复里取出结构化结果。
 *
 * 模型不总是乖乖只给一个裸 JSON：可能包在 ```json 围栏里、前面有一段解释、
 * 或者一次给了多个对象。这里按「够用就好」的策略解析，并把失败原因说清楚，
 * 免得用户看到「没有返回可解析的 JSON」却不知道到底收到了什么。
 */

export type ParsedSkillResult = Record<string, unknown>;

export interface ParseOutcome {
  value: ParsedSkillResult | null;
  /** 解析失败时的可读原因，成功时为 undefined */
  reason?: string;
}

/** 去掉 ``` 或 ```json 围栏，只留内容。 */
function stripFences(text: string): string {
  return text.replace(/^\s*```(?:json|JSON)?\s*/m, '').replace(/```\s*$/m, '');
}

/** 从 from 位置起找一个括号配对的 JSON 片段（跳过字符串里的括号）。 */
function sliceBalanced(text: string, start: number): string | null {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') { inString = true; continue; }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null;
}

/**
 * 解析 Agent 回复。
 *
 * 顺序：直接整体解析 → 去掉围栏 → 找第一个配对的 {…} 片段。
 * 之所以不简单地取「第一个 { 到最后一个 }」，是因为回复里出现两段 JSON 或
 * 正文含花括号时那样切出来的字符串不合法，反而会失败。
 */
export function parseSkillResult(raw: string): ParseOutcome {
  const text = (raw ?? '').trim();
  if (!text) {
    return { value: null, reason: 'Agent 返回了空内容' };
  }

  // 1) 整体就是 JSON
  try {
    const direct = JSON.parse(text);
    if (direct && typeof direct === 'object' && !Array.isArray(direct)) {
      return { value: direct as ParsedSkillResult };
    }
  } catch { /* 继续尝试其它形态 */ }

  // 2) 去掉 markdown 围栏
  const unfenced = stripFences(text).trim();
  if (unfenced !== text) {
    try {
      const parsed = JSON.parse(unfenced);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return { value: parsed as ParsedSkillResult };
      }
    } catch { /* 继续 */ }
  }

  // 3) 在文本里找第一段括号配对的 JSON 对象
  const searchIn = unfenced || text;
  for (let i = 0; i < searchIn.length; i += 1) {
    if (searchIn[i] !== '{') continue;
    const slice = sliceBalanced(searchIn, i);
    if (!slice) continue;
    try {
      const parsed = JSON.parse(slice);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return { value: parsed as ParsedSkillResult };
      }
    } catch { /* 这段不是合法 JSON，从下一个 { 再试 */ }
  }

  // 失败时给出可核对的信息：拿到了多长的文本、开头是什么
  const head = searchIn.slice(0, 60).replace(/\s+/g, ' ');
  return {
    value: null,
    reason: `技能回复里没有找到 JSON 对象（收到 ${searchIn.length} 字，开头是「${head}${searchIn.length > 60 ? '…' : ''}」）`,
  };
}
