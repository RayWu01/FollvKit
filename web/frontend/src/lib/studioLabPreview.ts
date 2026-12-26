import type { PreviewPlatform } from '../components/ui/ContentPreview';
import type { PlatformSpec } from '../types/platform-spec';
import { SPEC_BY_ID, type LabVariant } from './studioLab';

export const DEFAULT_STUDIO_PREVIEW_PLATFORMS: PreviewPlatform[] = [
  { key: 'xiaohongshu', label: '小红书', titleLimit: 20, bodyLimit: 1000 },
  { key: 'wechat-oa', label: '公众号', titleLimit: 64, bodyLimit: 20000 },
  { key: 'douyin', label: '抖音', titleLimit: 55, bodyLimit: 55 },
  { key: 'zhihu', label: '知乎', bodyLimit: 5000 },
];

/**
 * 解析工作台里的逗号/井号分隔标签字符串，与内容页保持一致。
 */
export function parsePreviewTags(raw: string): string[] {
  if (!raw) return [];
  return raw
    .split(/[,，#\n]/)
    .map((item) => item.trim().replace(/^#+/, ''))
    .filter(Boolean);
}

function platformFromSpec(spec: PlatformSpec): PreviewPlatform {
  return {
    key: spec.key,
    label: spec.platform,
    titleLimit: spec.titleLimit ?? undefined,
    bodyLimit: spec.bodyLimit,
  };
}

/**
 * 生成工作台平台化预览的多平台 Tab 列表：
 * - 保留内容页 ContentPreview 的基础多平台 Tab（小红书/公众号/抖音/知乎）；
 * - 当前版本和项目内其余版本对应平台使用 config/platforms.json 的准确字数上限；
 * - 按平台 key 去重并保持稳定顺序，切换版本时 Tab 不会乱跳。
 */
export function buildStudioPreviewPlatforms(
  activeSpec: PlatformSpec,
  projectVariants: LabVariant[],
  specById: Record<string, PlatformSpec> = SPEC_BY_ID,
): PreviewPlatform[] {
  const byKey = new Map<string, PreviewPlatform>();
  for (const item of DEFAULT_STUDIO_PREVIEW_PLATFORMS) {
    byKey.set(item.key, item);
  }
  for (const variant of projectVariants) {
    const spec = specById[variant.specId];
    if (!spec) continue;
    byKey.set(spec.key, platformFromSpec(spec));
  }
  // 当前正在编辑的版本规格优先级最高（同平台不同形式时按当前版本限制为准）
  byKey.set(activeSpec.key, platformFromSpec(activeSpec));
  return Array.from(byKey.values());
}
