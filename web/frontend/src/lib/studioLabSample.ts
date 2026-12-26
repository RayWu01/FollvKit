/**
 * 作品工作台（实验版）的样稿、演示技能与模板。
 *
 * 这里的每个文件都随仓库提供、可预览，用来跑通「真实文件 → 引用 → 定稿 → 回执」；
 * 演示技能是本地确定性函数，不调用模型、不产生费用，界面必须标注「演示」。
 */

import {
  defaultModeForSpec, makeId, patchVariant, receivePlan,
  type LabAssetRef, type LabMode, type LabPlanInput, type LabProject, type LabSkillCandidate,
  type LabSkillRun, type LabSkillTier, type LabSkillTarget, type LabState, type LabVariant,
  type SampleAsset,
} from './studioLab';
import { SPEC_BY_ID } from '../types/platform-spec';

const SAMPLE_BASE = '/static/studio-lab';

function sampleAsset(
  id: string,
  file: string,
  name: string,
  mediaKind: 'image' | 'video',
  aspect: string,
  bytes: number,
): SampleAsset {
  return {
    id,
    kind: 'sample',
    url: `${SAMPLE_BASE}/${file}`,
    name,
    mediaKind,
    aspect,
    sourceLabel: '内置示例素材 · 有使用权',
    bytes,
  };
}

export const SAMPLE_ASSETS = {
  windowOpen: sampleAsset('sample_window_open', 'window-open.svg', '开窗环境声.svg', 'image', '3:4', 899),
  windowClosed: sampleAsset('sample_window_closed', 'window-closed.svg', '关窗余音.svg', 'image', '3:4', 926),
  corridor: sampleAsset('sample_corridor', 'corridor.svg', '走廊听声.svg', 'image', '3:4', 942),
  corridor2: sampleAsset('sample_corridor_2', 'corridor-2.svg', '电梯低频.svg', 'image', '3:4', 923),
  posterA: sampleAsset('sample_poster_a', 'poster-a.svg', '海报候选 A.svg', 'image', '3:4', 921),
  posterB: sampleAsset('sample_poster_b', 'poster-b.svg', '海报候选 B.svg', 'image', '3:4', 1081),
  coverA: sampleAsset('sample_cover_a', 'cover-a.svg', '竖版封面候选 A.svg', 'image', '9:16', 950),
  coverB: sampleAsset('sample_cover_b', 'cover-b.svg', '竖版封面候选 B.svg', 'image', '9:16', 1080),
  finalCut: sampleAsset('sample_final_cut', 'corridor-cut.mp4', '走廊成片示例.mp4', 'video', '9:16', 46033),
} as const;

export const SAMPLE_ASSET_LIST: LabAssetRef[] = Object.values(SAMPLE_ASSETS);

export const SAMPLE_PLAN: LabPlanInput = {
  topicId: 'sample-room-noise-v1',
  name: '看房时怎么判断房间吵不吵',
  title: '看房时怎么判断房间吵不吵',
  summary: '第一次看房的人常在采光上花太多时间，却忽略噪声。用一次现场录音，教三个动作：开窗听环境声、关窗听余音、去走廊听电梯和关门声。',
  audience: '第一次租房、准备签约的年轻人',
  angle: '不看参数，用 1 分钟现场听声；把抽象的「吵不吵」变成三个可执行动作',
  materials: [
    { label: '三项噪声检查清单（项目内置样例）', source: '示例策划附件 · 不联网' },
    { label: '租房噪声自测笔记（示例资料）', source: '示例策划附件 · 非真实链接' },
  ],
  targetSpecs: ['xiaohongshu/image', 'douyin/video'],
  dueDate: '2026-12-18',
  origin: 'sample',
  upstream: 'sample',
  note: '主样例：先做小红书图文并交付，再继续抖音视频。',
};

export const SAMPLE_POSTER_PLAN: LabPlanInput = {
  topicId: 'sample-room-noise-poster-v1',
  name: '单图海报 · 看房先听一分钟',
  title: '看房先听一分钟',
  summary: '把三项检查压成一张 3:4 海报：开窗、关窗、走廊。用于验证单图从候选到定稿再到交付的完整路径。',
  audience: '第一次租房的年轻人',
  angle: '一张图讲清三个动作',
  materials: [{ label: '主样例母稿（同题材）', source: '项目内样例' }],
  targetSpecs: ['xiaohongshu/image'],
  dueDate: '2026-12-20',
  origin: 'sample',
  upstream: 'sample',
  note: '单图样例：两张候选里选一张，交付只含这张成图和配文。',
};

const SAMPLE_MASTER_BODY = `先听一分钟，再做决定。

① 开窗 10 秒：听临街车流、工地和高架，留意有没有持续的低频嗡声。
② 关上窗再听 10 秒：重点不是「安静了」，而是余音多久消失、窗框漏不漏风。
③ 走到走廊：电梯启停、邻居关门、楼道回声，都是入住后每天会遇到的。

最后记下时间点：白天、晚高峰、夜里各听一次。签约前把这三段录音存好，也问清哪一扇窗朝街。`;

const SAMPLE_POSTER_CAPTION = `看房别只看采光。站到窗边听 10 秒，关上窗再听 10 秒，最后去走廊听电梯——三个动作，1 分钟就能判断这间房吵不吵。\n\n#租房 #看房 #噪声`;

/** 主样例：有母稿草稿、有计划版本，但没有替用户点「确认母稿」。 */
export function seedMainSample(state: LabState, now = new Date().toISOString()): { state: LabState; projectId: string } {
  const existing = state.projects.find((project) => project.source.topicId === SAMPLE_PLAN.topicId);
  if (existing) return { state, projectId: existing.id };
  const received = receivePlan(state, SAMPLE_PLAN, now);
  const projects = received.state.projects.map((project) => {
    if (project.id !== received.projectId) return project;
    return {
      ...project,
      master: {
        ...project.master,
        draft: {
          title: SAMPLE_PLAN.name,
          body: SAMPLE_MASTER_BODY,
          tags: '租房,看房,噪声,租房避坑',
          references: [SAMPLE_ASSETS.windowOpen, SAMPLE_ASSETS.corridor],
          visualNotes: [],
        },
        updatedAt: now,
      },
      location: { tab: 'master' as const },
      updatedAt: now,
    };
  });
  return { state: { ...received.state, projects, updatedAt: now }, projectId: received.projectId };
}

/** 单图样例：直接生成一个单图版本，但不替用户选图。 */
export function seedPosterSample(state: LabState, now = new Date().toISOString()): { state: LabState; projectId: string } {
  const existing = state.projects.find((project) => project.source.topicId === SAMPLE_POSTER_PLAN.topicId);
  if (existing) return { state, projectId: existing.id };
  const received = receivePlan(state, SAMPLE_POSTER_PLAN, now);
  const spec = SPEC_BY_ID['xiaohongshu/image'];
  const projects = received.state.projects.map((project) => {
    if (project.id !== received.projectId) return project;
    const base: LabVariant = {
      id: makeId('var'),
      specId: spec.id,
      platform: spec.key,
      format: spec.format,
      mode: 'single',
      title: '看房先听一分钟',
      body: SAMPLE_POSTER_CAPTION,
      tags: '租房,看房,噪声',
      media: [],
      cover: null,
      shots: [],
      finalCut: null,
      posterText: '看房别只看采光，先听 1 分钟',
      posterCandidates: [SAMPLE_ASSETS.posterA, SAMPLE_ASSETS.posterB],
      posterSelected: null,
      templateId: '',
      status: 'draft',
      basedOn: 0,
      needsReview: false,
      reviewNote: '',
      reviewedAt: '',
      revision: 1,
      finalizedRevision: null,
      finalizedAt: '',
      deliveredRevision: null,
      lastDeliveredAt: '',
      deliveryCount: 0,
      createdAt: now,
      updatedAt: now,
    };
    return {
      ...project,
      master: {
        ...project.master,
        draft: {
          title: SAMPLE_POSTER_PLAN.name,
          body: SAMPLE_POSTER_CAPTION,
          tags: '租房,看房,噪声',
          references: [],
          visualNotes: [],
        },
      },
      variants: [base],
      location: { tab: 'variants' as const, variantId: base.id },
      updatedAt: now,
    };
  });
  return { state: { ...received.state, projects, updatedAt: now }, projectId: received.projectId };
}

/**
 * 样例项目第一次创建平台稿时，补上示例镜头/配图/候选。
 * 只填空字段，不覆盖用户已经写的内容。
 */
export function seedVariantFromSample(project: LabProject, variantId: string, now = new Date().toISOString()): LabProject {
  if (project.source.origin !== 'sample') return project;
  const variant = project.variants.find((item) => item.id === variantId);
  if (!variant) return project;
  const spec = SPEC_BY_ID[variant.specId];
  if (!spec) return project;
  const patch: Partial<LabVariant> = {};
  if (variant.mode === 'graphic' && !variant.media.length) {
    patch.media = [SAMPLE_ASSETS.windowOpen, SAMPLE_ASSETS.windowClosed, SAMPLE_ASSETS.corridor];
    patch.templateId = variant.templateId || 'xhs-checklist';
  }
  if (variant.mode === 'video' && !variant.shots.length) {
    // 抖音的正文并入标题（55 字上限）；母稿是长文，视频版从一条短发布文案起步，
    // 完整口播留在镜头清单里，避免用户一进视频版就撞上限。
    if (!variant.body.trim() || [...variant.body].length > (spec.bodyLimit ?? 1000)) {
      patch.body = `看房先听 1 分钟：开窗 10 秒、关窗再听余音、最后去走廊听电梯。带耳机看这条。`;
    }
    patch.shots = [
      {
        id: makeId('shot'),
        spoken: '看房先别急着拍照，站到窗边听十秒。',
        visual: '窗边近景，保留现场环境声；字幕：开窗 10 秒',
        assets: [SAMPLE_ASSETS.windowOpen],
      },
      {
        id: makeId('shot'),
        spoken: '再把窗关上，比较两次的声音，听余音多久消失。',
        visual: '窗框与手部特写，镜头从开窗摇到关窗',
        assets: [SAMPLE_ASSETS.windowClosed],
      },
      {
        id: makeId('shot'),
        spoken: '最后去走廊，听听电梯和邻居关门的声音。',
        visual: '走廊纵深镜头，脚步声与电梯提示音',
        assets: [SAMPLE_ASSETS.corridor],
      },
    ];
    patch.cover = null;
    patch.finalCut = null;
    patch.templateId = variant.templateId || 'video-check';
  }
  if (variant.mode === 'single' && !variant.posterCandidates.length) {
    patch.posterCandidates = [SAMPLE_ASSETS.posterA, SAMPLE_ASSETS.posterB];
    patch.posterText = variant.posterText || '看房别只看采光，先听 1 分钟';
  }
  return Object.keys(patch).length ? patchVariant(project, variantId, patch, now) : project;
}

/** 视频镜头替换用素材（A4 的第二镜） */
export const SHOT_REPLACEMENT_ASSET = SAMPLE_ASSETS.corridor2;

/* ------------------------------------------------------------------ */
/* 结构模板 / 版式模板                                                  */
/* ------------------------------------------------------------------ */

export interface StructureTemplate {
  id: string;
  name: string;
  hint: string;
  build: (title: string, summary: string) => string;
}

function bulletLines(text: string): string[] {
  return text
    .split(/[。；;\n]/)
    .map((line) => line.trim())
    .filter((line) => line.length > 6)
    .slice(0, 5);
}

export const STRUCTURE_TEMPLATES: StructureTemplate[] = [
  {
    id: 'three-checks',
    name: '三项检查',
    hint: '把方法拆成三个可执行动作，适合教程类图文和短视频。',
    build: (title, summary) => {
      const lines = bulletLines(summary);
      const items = (lines.length ? lines : ['先给结论', '再做演示', '最后给行动']).slice(0, 3);
      return `先说结论：${title}，记住三个动作就够。\n\n${items.map((line, index) => `${index + 1}. ${line}`).join('\n')}\n\n把这三步存下来，下次看房直接用。`;
    },
  },
  {
    id: 'problem-method',
    name: '问题 → 方法 → 结论',
    hint: '先写读者会遇到的具体问题，再给方法和收束。',
    build: (title, summary) => (
      `你可能也遇到过：${summary || title}\n\n我用的方法很简单：把整个过程拆成几步，每一步只做一件事，做完再往下。\n\n结论：${title}，关键不是记住参数，而是现场做一次。`
    ),
  },
  {
    id: 'faq',
    name: '问答体',
    hint: '用三个读者最可能问的问题组织母稿。',
    build: (title, summary) => (
      `Q1：${title}，最该先看什么？\nA：${summary || '先做一次现场验证，再谈其他。'}\n\nQ2：需要准备什么？\nA：手机录音、一分钟时间，以及一个愿意陪你看房的人。\n\nQ3：怎么判断自己做对了？\nA：能复述出三个动作，并且知道每个动作在听什么。`
    ),
  },
];

export function applyStructureTemplate(templateId: string, title: string, summary: string): string {
  const template = STRUCTURE_TEMPLATES.find((item) => item.id === templateId);
  return template ? template.build(title, summary) : '';
}

export interface LayoutTemplate {
  id: string;
  name: string;
  hint: string;
}

export const LAYOUT_TEMPLATES: LayoutTemplate[] = [
  { id: 'xhs-checklist', name: '小红书 · 清单版式', hint: '三段小标题 + 图片穿插，适合教程' },
  { id: 'xhs-story', name: '小红书 · 故事版式', hint: '第一人称叙述，图片放在情绪段落之后' },
  { id: 'poster-bold', name: '单图 · 大字海报', hint: '画面文字不超过 14 字，配文补上下文' },
  { id: 'video-check', name: '抖音 · 检查清单分镜', hint: '每个动作一个镜头，保留现场声' },
  { id: 'video-hook', name: '抖音 · 钩子开场分镜', hint: '前 3 秒给反常识结论' },
];

export function layoutTemplateName(templateId: string): string {
  return LAYOUT_TEMPLATES.find((item) => item.id === templateId)?.name ?? '未选版式';
}

/* ------------------------------------------------------------------ */
/* 演示技能                                                             */
/* ------------------------------------------------------------------ */

export interface DemoSkillDefinition {
  key: string;
  label: string;
  skill: string;
  tier: LabSkillTier;
  zone: LabSkillTarget['zone'];
  /** 这个动作读什么、产出什么，确认面板要原样展示 */
  reads: string;
  produces: string;
  /** 适用制作模式；空 = 全部 */
  modes?: LabMode[];
  target: 'master' | 'copy' | 'shots' | 'visual' | 'cover';
  description: string;
}

export const DEMO_SKILLS: DemoSkillDefinition[] = [
  {
    key: 'master-outline',
    label: '整理提纲',
    skill: 'skill-article-outline',
    tier: 'demo',
    zone: 'master',
    reads: '母稿标题、策划摘要、参考材料说明',
    produces: '一份可编辑的结构提纲（候选稿，不自动覆盖）',
    target: 'master',
    description: '把已有素材整理成可直接写的三段结构。演示运行，不调用模型。',
  },
  {
    key: 'master-tighten',
    label: '收紧母稿',
    skill: 'text-polisher',
    tier: 'demo',
    zone: 'master',
    reads: '母稿标题、正文、标签',
    produces: '更短的一版候选正文（对照后手动采用）',
    target: 'master',
    description: '删掉重复表达，保留事实与行动。演示运行，不调用模型。',
  },
  {
    key: 'variant-rewrite',
    label: '按平台改写',
    skill: 'text-polisher',
    tier: 'demo',
    zone: 'copy',
    reads: '当前平台规格、标题、正文、标签、母稿基线',
    produces: '这一版专用的标题/正文/标签候选',
    target: 'copy',
    description: '按平台字数与语气重写，只生成候选，采用后才进入这一版。',
  },
  {
    key: 'split-shots',
    label: '拆分镜',
    skill: 'video-script',
    tier: 'demo',
    zone: 'shots',
    reads: '当前视频脚本、母稿、已选素材',
    produces: '3–5 个可编辑镜头（口播 + 画面说明）',
    target: 'shots',
    modes: ['video'],
    description: '把口播拆成镜头清单，素材需要你逐个确认。演示运行。',
  },
  {
    key: 'shot-visual',
    label: '给这个镜头找画面',
    skill: 'ai-image-gen',
    tier: 'demo',
    zone: 'visual',
    reads: '这个镜头的口播与画面说明',
    produces: '两个示例画面候选（不会自动替换）',
    target: 'visual',
    modes: ['video'],
    description: '真实生图引擎未接通；这里返回内置示例图，明确标注「演示候选」。',
  },
  {
    key: 'cover-candidates',
    label: '生成封面候选',
    skill: 'ai-image-gen',
    tier: 'demo',
    zone: 'visual',
    reads: '当前视频标题、母稿、已选素材',
    produces: '两张 9:16 封面候选（选用后才成为封面）',
    target: 'cover',
    modes: ['video'],
    description: '真实生图引擎未接通；这里返回两张内置竖版示例图。',
  },
  {
    key: 'poster-candidates',
    label: '生成海报候选',
    skill: 'ai-image-gen',
    tier: 'demo',
    zone: 'visual',
    reads: '画面文字、配文、母稿',
    produces: '两张 3:4 海报候选（选定一张才交付）',
    target: 'visual',
    modes: ['single'],
    description: '真实生图引擎未接通；这里返回两张内置海报示例。',
  },
];

export function demoSkillForMode(key: string, mode: LabMode): DemoSkillDefinition | null {
  const action = DEMO_SKILLS.find((item) => item.key === key);
  if (!action) return null;
  if (action.modes && !action.modes.includes(mode)) return null;
  return action;
}

export const SKILL_CAPABILITY_NOTE = '实验入口只接入本地确定性演示：不调用付费模型、不写入正式技能记录。'
  + '真实技能（ai-image-gen / video-script / text-polisher）需要在正式编辑页由你明确触发；'
  + '这里的结果一律标注「演示候选」，可对照后采用、放弃或重试。';

export const DEMO_RUN_DELAY_MS = 900;

function shorten(value: string, limit: number): string {
  const chars = [...value.trim()];
  return chars.length <= limit ? value.trim() : `${chars.slice(0, Math.max(1, limit - 1)).join('')}…`;
}

function sentences(text: string): string[] {
  return text
    .replace(/\n+/g, '。')
    .split(/[。！？!?]/)
    .map((line) => line.trim())
    .filter((line) => line.length > 3);
}

function platformCopy(specId: string, title: string, body: string, tags: string): LabSkillCandidate {
  const spec = SPEC_BY_ID[specId];
  const mode = spec ? defaultModeForSpec(spec) : 'graphic';
  const lines = sentences(body).slice(0, 4);
  const baseTags = tags.split(/[,，#\s]+/).filter(Boolean);
  if (specId === 'douyin/video') {
    const hook = shorten(lines[0] ?? title, 18);
    const limit = spec?.bodyLimit ?? 55;
    const compact = `${shorten(hook, 20)} 开窗、关窗、走廊三步，1 分钟听出房间吵不吵。`;
    return {
      kind: 'copy',
      label: '抖音发布文案候选',
      copy: {
        title: shorten(`看房先听这 10 秒｜${hook}`, spec?.titleLimit ?? 55),
        body: shorten(compact, limit),
        tags: baseTags.length ? baseTags.slice(0, 4).map((tag) => `#${tag}`).join(' ') : '#租房 #看房',
      },
      notes: [
        '演示改写：抖音正文并入标题，压缩成平台上限内的发布文案',
        '完整口播留在镜头清单，不塞进正文',
        '不改变母稿事实',
      ],
    };
  }
  if (mode === 'graphic') {
    return {
      kind: 'copy',
      label: '小红书图文候选',
      copy: {
        title: shorten(title || '看房先听一分钟', spec?.titleLimit ?? 20),
        body: [
          '🏠 看房别只盯着采光。',
          '',
          ...lines.map((line) => `· ${line}`),
          '',
          '把这三步存下来，下次看房直接用。',
        ].join('\n'),
        tags: baseTags.length ? baseTags.slice(0, 6).map((tag) => `#${tag}`).join(' ') : '#租房 #看房 #噪声',
      },
      notes: ['演示改写：改成更口语的小红书段落', '保留母稿三个动作，没有新增事实', `按平台限制压缩标题到 ${spec?.titleLimit ?? 20} 字内`],
    };
  }
  return {
    kind: 'copy',
    label: '平台文案候选',
    copy: { title: shorten(title, spec?.titleLimit ?? 40), body, tags },
    notes: ['演示改写：仅调整语气与分句'],
  };
}

export interface DemoResultContext {
  run: LabSkillRun;
  project: LabProject;
  variant: LabVariant | null;
}

/** 确定性演示结果：同一个输入得到同一份候选，便于复现与截图核对。 */
export function buildDemoSkillCandidate(context: DemoResultContext): LabSkillCandidate {
  const { run, project, variant } = context;
  const spec = variant ? SPEC_BY_ID[variant.specId] : null;
  const title = variant?.title || project.master.draft.title;
  const body = variant?.body || project.master.draft.body;
  const tags = variant?.tags || project.master.draft.tags;

  if (run.actionKey === 'master-outline' || run.actionKey === 'master-tighten') {
    const summary = project.source.summary || body;
    if (run.actionKey === 'master-tighten') {
      const lines = sentences(body).slice(0, 3);
      return {
        kind: 'copy',
        label: '收紧后的母稿候选',
        copy: {
          title,
          body: `${lines.join('。')}。\n\n${project.source.angle || '把方法压成三个动作，现场就能用。'}`,
          tags,
        },
        notes: ['演示收紧：只删重复句，不新增事实', '采用后仍可继续手改；确认母稿前只是草稿'],
      };
    }
    return {
      kind: 'copy',
      label: '结构提纲候选',
      copy: {
        title,
        body: applyStructureTemplate('three-checks', title || project.name, summary),
        tags,
      },
      notes: ['演示提纲：按「结论 + 三项检查 + 收束」组织', '参考材料只读取说明，不联网'],
    };
  }

  if (run.actionKey === 'split-shots') {
    const lines = sentences(body).slice(0, 4);
    const visuals = [
      '开场：站在窗边，保留现场环境声',
      '第一个动作：开窗 10 秒，镜头对准窗缝',
      '第二个动作：关窗再听，录下余音',
      '第三个动作：走到走廊，收电梯与关门声',
    ];
    return {
      kind: 'shots',
      label: '镜头清单候选',
      shots: (lines.length >= 3 ? lines : ['先听一分钟', '开窗听环境声', '关窗听余音', '走廊听电梯']).map((line, index) => ({
        spoken: line,
        visual: visuals[index] ?? '补充一个现场动作，保持一镜一件事',
      })),
      notes: ['演示分镜：按口播句拆分，共 ' + Math.max(3, Math.min(4, lines.length)) + ' 个镜头', '素材不会自动填；需要为每个镜头选图或上传'],
    };
  }

  if (run.actionKey === 'shot-visual' || run.actionKey === 'cover-candidates') {
    const assets = run.actionKey === 'cover-candidates'
      ? [SAMPLE_ASSETS.coverA, SAMPLE_ASSETS.coverB]
      : [SAMPLE_ASSETS.corridor2, SAMPLE_ASSETS.corridor];
    return {
      kind: 'media',
      label: run.actionKey === 'cover-candidates' ? '封面候选（演示）' : '镜头画面候选（演示）',
      assets,
      notes: [
        '演示候选：这两张是内置示例图，不是真实生图结果',
        spec ? `${spec.platform}建议 ${spec.aspect ?? '按平台'}，选用前请看画幅提示` : '选用前请看画幅提示',
      ],
    };
  }

  if (run.actionKey === 'poster-candidates') {
    return {
      kind: 'media',
      label: '海报候选（演示）',
      assets: [SAMPLE_ASSETS.posterA, SAMPLE_ASSETS.posterB],
      notes: ['演示候选：内置示例海报，不是真实生图结果', '选定一张后才进入交付清单'],
    };
  }

  return platformCopy(variant?.specId ?? 'xiaohongshu/image', title, body, tags);
}

/* ------------------------------------------------------------------ */
/* 与真实系统的差距                                                     */
/* ------------------------------------------------------------------ */

export const UPSTREAM_GAPS: { field: string; fallback: string }[] = [
  { field: '目标读者', fallback: '选题库没有该字段；接收后为空，可手填，不假装已知。' },
  { field: '切入角度', fallback: '选题库没有该字段；接收后为空，可手填。' },
  { field: '计划平台与形式', fallback: '选题库只存标题/备注/来源/日期；接收后手动勾选目标规格。' },
  { field: '参考材料出处', fallback: '只带入选题的来源名称与链接；其余材料手工补。' },
  { field: '真实生成技能', fallback: '实验页只跑本地确定性演示，不调用付费模型，也不写正式技能记录。' },
  { field: '发布/排期/账号', fallback: '不接入；交付只形成实验回执，不进入发布队列。' },
];
