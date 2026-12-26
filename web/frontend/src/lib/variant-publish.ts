import { saveContent } from './api';
import type { ContentDocument, ContentFormat, ContentVariant } from './api';

export function findVariant(doc: ContentDocument | null, specId: string): ContentVariant | null {
  return doc?.variants?.find((item) => item.specId === specId) ?? null;
}

/**
 * 把平台稿摊平成发布中心能吃的 ContentDocument。
 *
 * 发布中心现有组件是按内容级 title/body/tags/media 写的，这个适配层让它们
 * 不改内部结构也能编辑单个平台稿；保存时再用 saveVariantFields 写回 variants。
 */
export function flattenVariant(doc: ContentDocument, specId: string): ContentDocument | null {
  const variant = findVariant(doc, specId);
  if (!variant) return null;
  return {
    ...doc,
    title: variant.title,
    body: variant.body,
    tags: variant.tags,
    media: variant.media,
    platforms: [variant.platform],
    overrides: {},
    _variantSpecId: variant.specId,
    _variantFormat: variant.format,
  };
}

/** 只更新某一个平台稿，不动母版和其他平台稿。 */
export async function saveVariantFields(
  doc: ContentDocument,
  specId: string,
  fields: { title: string; body: string; tags: string; media: string[] },
): Promise<ContentDocument> {
  const variants = (doc.variants ?? []).map((variant) => (
    variant.specId === specId
      ? { ...variant, ...fields, basedOn: doc.master?.version ?? variant.basedOn }
      : variant
  ));
  const master = doc.master ?? {
    title: doc.title, body: doc.body, tags: doc.tags, media: doc.media ?? [], version: doc.revision,
  };
  const media = Array.from(new Set([...master.media, ...variants.flatMap((variant) => variant.media)]));
  const overrides: Record<string, string> = {};
  variants.forEach((variant) => {
    if (variant.body !== master.body) overrides[variant.platform] = variant.body;
  });
  return saveContent({
    ...doc,
    master,
    variants,
    title: master.title,
    body: master.body,
    tags: master.tags,
    media,
    platforms: Array.from(new Set(variants.map((variant) => variant.platform))),
    overrides,
    revision: doc.revision,
  });
}

export function formatOfSpec(specId: string): ContentFormat | undefined {
  const format = specId.split('/')[1];
  return format === 'image' || format === 'video' || format === 'article' || format === 'post'
    ? format
    : undefined;
}
