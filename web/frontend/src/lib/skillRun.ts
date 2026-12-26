/**
 * 技能的三个步骤：构造指令 → 解析结果 → 决定应用到哪一版。
 *
 * 之所以拆出来，是因为「技能」在界面上有三段独立的交互，每段都可能单独出错：
 *   1. 使用前确认（给用户看要做什么、会发出什么指令）
 *   2. 使用后确认（文案类看 diff、图片类看图）
 *   3. 应用 / 取消（决定结果是否进入这一版）
 *
 * 旧实现把 1 和 2 混在一次调用里：点了就跑、跑完才弹窗，用户既没机会反悔，
 * 弹窗里也看不到图片。这里把能纯化的部分全纯化，方便单测。
 */

export type SkillZone = 'copy' | 'visual' | 'quality';

export interface SkillActionLike {
  key: string;
  label: string;
  skill: string;
  summary: string;
  zone: SkillZone;
  touches: string[];
}

export interface SkillPromptInput {
  action: SkillActionLike;
  platform: string;
  titleLimit: number | null;
  bodyLimit: number;
  before: { title: string; body: string; tags: string };
  /** 本篇内容 id；视觉类产物必须落到它的 assets/ 下 */
  contentId: string;
}

export interface SkillPrompt {
  /** 给用户看的一句话目标 */
  goal: string;
  /** 完整指令，供「使用前确认」展开查看 */
  prompt: string;
  /** 产物会落到哪里（给人看的相对路径） */
  targetDir: string | null;
  /** 这次会改动什么，用于弹窗上的标签 */
  touches: string[];
}

/**
 * 构造发给 Agent 的指令。不发送——调用方可先展示给用户确认。
 */
export function buildSkillPrompt(input: SkillPromptInput): SkillPrompt {
  const { action, platform, titleLimit, bodyLimit, before, contentId } = input;
  const limit = `平台限制：标题不超过 ${titleLimit ?? '不限'} 字，正文不超过 ${bodyLimit} 字。`;
  const goal = `${action.label} · ${action.summary}`;

  if (action.zone === 'visual') {
    const targetDir = `${contentId}/assets/`;
    const prompt = `你正在为${platform}执行技能 ${action.skill}。${action.summary}\n`
      + `${limit}\n`
      + `请把生成的文件写到 outputs/${targetDir} 目录下（这是本篇内容专用的素材目录），不要写到其他目录。\n`
      + '只返回 JSON，不要代码块、不要解释。media 数组里请写「相对 outputs 的路径」，'
      + `也就是 ${contentId}/assets/xxx.png 这种形式，不要带 outputs/ 前缀。\n`
      + 'media 只放最终成品（.png/.jpg/.jpeg/.webp/.gif/.mp4/.mov/.webm），'
      + 'HTML、Markdown 这类源文件可以留在 assets/ 里，但不要写进 media。\n'
      + '{"title":"不变则留空","body":"不变则留空","tags":"不变则留空","media":["相对路径"],"notes":["做了什么"]}\n\n'
      + `当前标题：${before.title}\n当前正文：${before.body}\n当前标签：${before.tags}`;
    return { goal, prompt, targetDir, touches: action.touches };
  }

  const prompt = `你正在为${platform}执行技能 ${action.skill}。${action.summary}\n`
    + `${limit}\n`
    + (action.zone === 'quality'
      ? '只做检查，不要改写稿件。只返回一个 JSON 对象，不要代码块，不要解释：\n'
        + '{"notes":["发现的问题"],"title":"不变则留空","body":"不变则留空","tags":"不变则留空"}\n\n'
      : '只返回一个 JSON 对象，不要代码块，不要解释：\n'
        + '{"title":"新标题","body":"新正文","tags":"逗号分隔","notes":["改动理由"]}\n\n')
    + `当前标题：${before.title}\n当前正文：${before.body}\n当前标签：${before.tags}`;
  return { goal, prompt, targetDir: null, touches: action.touches };
}

export interface SkillAfter {
  title: string;
  body: string;
  tags: string;
}

export interface SkillOutcome {
  /** 解析出来的新文案（视觉类技能会原样返回旧值） */
  after: SkillAfter;
  notes: string[];
  /** 已归一化、且落在本篇目录下的媒体（相对 outputs） */
  media: string[];
  /** 被忽略的越界路径 */
  outside: string[];
  /** 被忽略的源文件（html/md 等） */
  unsupported: string[];
}

/**
 * 把解析出的 JSON 收敛成结果对象。
 *
 * 规则：字段缺失或空串一律回退到旧值——技能只改标题时不该把正文清空。
 */
export function normalizeSkillResult(
  parsed: Record<string, unknown>,
  before: SkillAfter,
  media: { media: string[]; outside: string[]; unsupported: string[] },
): SkillOutcome {
  const pick = (value: unknown, fallback: string) =>
    (typeof value === 'string' && value.trim() ? value : fallback);
  const notes = Array.isArray(parsed.notes)
    ? parsed.notes.map((item) => String(item)).filter((item) => item.trim())
    : ['技能已返回结果'];
  return {
    after: {
      title: pick(parsed.title, before.title),
      body: pick(parsed.body, before.body),
      tags: typeof parsed.tags === 'string' ? parsed.tags : before.tags,
    },
    notes: notes.length ? notes : ['技能已返回结果'],
    media: media.media,
    outside: media.outside,
    unsupported: media.unsupported,
  };
}

/** 文案有没有真的改掉什么（用来决定要不要展示 diff） */
export function copyChanged(before: SkillAfter, after: SkillAfter): boolean {
  return before.title !== after.title || before.body !== after.body || before.tags !== after.tags;
}

export interface ApplyPlan {
  /** 要写进平台稿的字段；null 表示这次不动文案 */
  copy: SkillAfter | null;
  /** 要追加进这一版发布集合的媒体 */
  mediaToSelect: string[];
}

/**
 * 「应用」与「取消」到底改变什么。
 *
 * 关键约定（用户明确要求）：
 *   - 图片无论应用与否都留在素材池，因为文件在生成时已经落盘了；
 *   - 「应用」只是把它勾进这一版的发布集合；
 *   - 「取消」不写入文案、不勾选图片，但结果仍可回看、可恢复。
 */
export function planSkillApply(outcome: SkillOutcome, action: SkillActionLike): ApplyPlan {
  return {
    copy: action.zone === 'copy' ? outcome.after : null,
    mediaToSelect: outcome.media,
  };
}
