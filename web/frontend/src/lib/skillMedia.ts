/**
 * 技能返回的素材路径，归到哪一篇内容。
 *
 * 背景：编辑器里点「生成封面海报」，技能会让 Agent 把图片写进磁盘，
 * 再从回复的 JSON 里读 media 数组。但 Agent 会自己挑目录、也可能给出
 * 三种写法的同一个文件：
 *
 *   outputs/<内容ID>/assets/x.png   ← 磁盘路径（prompt 里通常这么写）
 *   <内容ID>/assets/x.png           ← 相对 outputs 的路径（这个才能存进稿件）
 *   ./<内容ID>/assets/x.png         ← 带 ./
 *
 * 稿件里只接受第二种（后端 _media_ok 是 OUTPUTS_DIR / rel 拼出来的，
 * 再带 outputs/ 就成了 outputs/outputs/...，会被判非法）。所以这里统一
 * 归一化后再校验：只收落在本篇内容目录下的文件，其余一律忽略并回报，
 * 避免把别的稿、或根本不存在的路径写进这篇文章的发布集合。
 */

export interface SkillMediaSplit {
  /** 落在本篇内容目录下、可以写进 variant.media 的路径（相对 outputs） */
  media: string[];
  /** 不在本篇目录、被忽略的原始路径 */
  outside: string[];
  /** 在本篇目录下、但扩展名不是稿件能收的媒体（html/md 等源文件），被忽略的路径 */
  unsupported: string[];
}

/**
 * 稿件能收的媒体扩展名 —— 必须与后端 ContentStore.MEDIA 保持一致。
 *
 * 这条清单是后端的硬约束：save() 里 _media_inside 判不过就整次保存报
 * 「无效媒体路径」。而技能经常把 HTML/Markdown 源文件也一起列进 media
 * （「源文件也放 assets 里方便改字重渲」），那些路径前缀完全正确，
 * 只是扩展名不在白名单——前端不拦，用户就会在保存时撞上后端报错。
 *
 * tests/frontend/skillMedia.test.mjs 会拿后端源码里的这份清单来对账。
 */
export const CONTENT_MEDIA_EXTS = [
  '.gif', '.jpeg', '.jpg', '.mov', '.mp4', '.png', '.webm', '.webp',
];

/** 统一成「相对 outputs 的 posix 路径」：去空白、反斜杠转正斜杠、去掉 ./ 与 outputs/ 前缀。 */
export function normalizeSkillMediaPath(value: string): string {
  const cleaned = value.trim().replace(/\\/g, '/').replace(/^\.\/+/, '');
  return cleaned.startsWith('outputs/') ? cleaned.slice('outputs/'.length) : cleaned;
}

/** 路径的扩展名（小写，含点）；没有扩展名时返回空串。 */
function extensionOf(path: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot).toLowerCase() : '';
}

/**
 * 把技能返回的 media 数组按内容 ID 拆分。
 *
 * contentId 为空或非字符串时，什么都不收（宁可让用户看到「0 个素材」，
 * 也不要把一个没有归属的路径塞进稿件）。
 */
export function splitSkillMedia(raw: unknown, contentId: string): SkillMediaSplit {
  const media: string[] = [];
  const outside: string[] = [];
  const unsupported: string[] = [];
  if (!contentId || typeof contentId !== 'string') return { media, outside, unsupported };
  const prefix = `${contentId}/`;
  const list = Array.isArray(raw) ? raw : [];
  for (const item of list) {
    if (typeof item !== 'string') continue;
    const path = normalizeSkillMediaPath(item);
    if (!path) continue;
    if (!path.startsWith(prefix) || path === prefix) {
      if (!outside.includes(item.trim())) outside.push(item.trim());
      continue;
    }
    if (!CONTENT_MEDIA_EXTS.includes(extensionOf(path))) {
      if (!unsupported.includes(path)) unsupported.push(path);
      continue;
    }
    if (!media.includes(path)) media.push(path);
  }
  return { media, outside, unsupported };
}
