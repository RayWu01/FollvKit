import specsFile from '../../../../config/platforms.json';

/**
 * 平台规格的唯一真相在 `config/platforms.json` —— 后端发布校验、编辑器字数提示、
 * 预览限制、方案示例页都读同一份文件。改一条平台规则只改那里。
 */
export type ContentFormat = 'image' | 'video' | 'article' | 'post';

export interface PlatformSpec {
  key: string;
  /** 平台 + 形式，作为平台稿的唯一标识 */
  id: string;
  platform: string;
  format: ContentFormat;
  label: string;
  titleLimit: number | null;
  bodyLimit: number;
  /** 图片数量区间（图文） */
  imageRange?: [number, number];
  /** 画幅要求 */
  aspect?: string;
  mediaRequired: boolean;
  videoOnly: boolean;
  /** 平台支持保存到草稿箱 */
  draftCapable?: boolean;
  /** 需要先在账号页扫码/登录 */
  loginHint?: string;
  officialUrl: string;
  hint: string;
}

const SPECS: PlatformSpec[] = (specsFile as { specs: PlatformSpec[] }).specs;

export const PLATFORM_SPECS: PlatformSpec[] = SPECS;

export const SPEC_BY_ID: Record<string, PlatformSpec> = Object.fromEntries(
  PLATFORM_SPECS.map((spec) => [spec.id, spec]),
);

const DEFAULT_FORMAT: Record<string, ContentFormat> =
  (specsFile as { defaultFormats: Record<string, ContentFormat> }).defaultFormats;

export function defaultSpecForPlatform(platform: string): PlatformSpec {
  const format = DEFAULT_FORMAT[platform] ?? 'article';
  return SPEC_BY_ID[`${platform}/${format}`] ?? PLATFORM_SPECS[0];
}

export function specsForPlatform(platform: string): PlatformSpec[] {
  return PLATFORM_SPECS.filter((spec) => spec.key === platform);
}

export const PLATFORM_GROUPS = [...new Set(PLATFORM_SPECS.map((spec) => spec.platform))];
