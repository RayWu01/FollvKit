/**
 * 实验交付的「旧适配器核对」。
 *
 * A9 要求：对同一份固定输入，比较旧发布适配器与实验交付接收结果，核对平台、规格、
 * 标题、正文、标签、媒体次序和封面，并确认没有真实投放。
 *
 * 这里把实验项目临时映射成 ContentDocument，再调用正式发布链里的 `flattenVariant`
 * ——也就是发布中心实际消费的那层转换——而**不**调用任何保存、排期或发布接口。
 * 媒体用稳定的内容标识代替 outputs 路径，只验证载荷结构可读与逐项一致。
 */

import type { ContentDocument, ContentFormat, ContentVariant } from './api';
import { flattenVariant } from './variant-publish';
import type {
  LabAdapterPayload, LabAssetRef, LabProject, LabReceiptFile, LabVariant,
} from './studioLab';

export function assetToken(asset: LabAssetRef): string {
  if (asset.kind === 'sample') return `sample:${asset.id}@${asset.bytes ?? 0}`;
  if (asset.kind === 'upload') return `upload:${asset.fileId}@${asset.bytes ?? 0}`;
  return `library:${asset.path}@${asset.mtime ?? 0}`;
}

/** 旧发布链能读到的媒体次序：图文=图片顺序；视频=封面 + 成片；单图=选中成图。 */
export function variantMediaTokens(variant: LabVariant): string[] {
  if (variant.mode === 'video') {
    return [variant.cover, variant.finalCut].filter((asset): asset is LabAssetRef => !!asset).map(assetToken);
  }
  if (variant.mode === 'single') {
    return variant.posterSelected ? [assetToken(variant.posterSelected)] : [];
  }
  return variant.media.map(assetToken);
}

function formalStatus(status: LabVariant['status']): ContentVariant['status'] {
  if (status === 'planned') return 'empty';
  if (status === 'delivered') return 'ready';
  return status;
}

export function toContentDocument(project: LabProject, focusVariant?: LabVariant): ContentDocument {
  const master = project.master.confirmed ?? project.master.draft;
  const created = project.variants.filter((variant) => variant.status !== 'planned');
  const variants: ContentVariant[] = created.map((variant) => ({
    specId: variant.specId,
    platform: variant.platform,
    format: variant.format,
    title: variant.title,
    body: variant.body,
    tags: variant.tags,
    media: variantMediaTokens(variant),
    status: formalStatus(variant.status),
    basedOn: variant.basedOn,
    needsReview: variant.needsReview,
  }));
  const media = Array.from(new Set([
    ...master.references.map(assetToken),
    ...variants.flatMap((variant) => variant.media),
  ]));
  const overrides: Record<string, string> = {};
  for (const variant of created) {
    if (variant.body !== master.body) overrides[variant.platform] = variant.body;
  }
  return {
    id: `lab_${project.id}`,
    title: master.title,
    body: master.body,
    tags: master.tags,
    platforms: Array.from(new Set(created.map((variant) => variant.platform))),
    media,
    overrides,
    status: 'draft',
    revision: focusVariant?.revision ?? Math.max(1, ...created.map((variant) => variant.revision), 1),
    updated: Math.round(Date.now() / 1000),
    master: {
      title: master.title,
      body: master.body,
      tags: master.tags,
      media: master.references.map(assetToken),
      version: project.master.version,
    },
    variants,
    publications: [],
  };
}

export interface LegacyReadResult {
  ok: boolean;
  payload: LabAdapterPayload | null;
  reason?: string;
}

/** 用正式发布链的 flattenVariant 读一遍这一版；读不到就说清为什么。 */
export function readThroughLegacyAdapter(project: LabProject, variant: LabVariant): LegacyReadResult {
  const doc = toContentDocument(project, variant);
  const flat = flattenVariant(doc, variant.specId);
  if (!flat) {
    return { ok: false, payload: null, reason: `旧适配器找不到规格 ${variant.specId} 对应的平台稿` };
  }
  const media = flat.media ?? [];
  return {
    ok: true,
    payload: {
      specId: variant.specId,
      platform: variant.platform,
      format: variant.format as ContentFormat,
      title: flat.title,
      body: flat.body,
      tags: flat.tags,
      media,
      cover: media[0],
    },
  };
}

/** 回执里保存的文件次序必须和旧适配器读到的一致，才谈得上逐项核对。 */
export function filesMatchAdapterOrder(files: LabReceiptFile[], payload: LabAdapterPayload): boolean {
  return files.map((file) => file.contentId).join('|') === payload.media.join('|');
}
