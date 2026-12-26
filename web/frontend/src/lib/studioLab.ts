/**
 * 作品工作台（实验版）的领域模型与纯逻辑。
 *
 * 这一层刻意不接触 fetch / 正式内容目录 / 发布队列：
 * - 项目、母稿、平台稿、技能结果、交付回执全部存在独立实验键里；
 * - 正式平台规格（config/platforms.json）仍然复用，不另起一套规则；
 * - 交付只生成「实验回执」，不写 ContentVariant.status，也不映射成 published。
 *
 * 每种数字都有单独含义，不能混用：
 * - master.version     母稿基线（平台稿 basedOn 指向它）
 * - variant.revision   这一版内容改了几次（每次编辑 +1）
 * - variant.finalizedRevision 最近一次定稿时的 revision
 * - 回执幂等键         项目 + 规格 + finalizedRevision
 */

import { PLATFORM_SPECS, SPEC_BY_ID } from '../types/platform-spec';
import type { PlatformSpec } from '../types/platform-spec';
import type { ContentFormat } from './api';

export { PLATFORM_SPECS, SPEC_BY_ID };

export const STUDIO_LAB_SCHEMA = 2 as const;
/** 新的独立实验库。旧 v1 键只读，不删、不回写。 */
export const STUDIO_LAB_KEY = 'follvkit.studioLab.v2';
export const STUDIO_LAB_V1_KEY = 'follvkit.studioLab.drafts.v1';
export const STUDIO_LAB_FILES_DB = 'follvkit-studio-lab-files';

export type LabMode = 'graphic' | 'video' | 'single';
export type LabVariantStatus = 'planned' | 'draft' | 'ready' | 'delivered';
export type LabFilter = 'archived' | 'all' | 'todo' | 'working' | 'ready' | 'delivered';
export type LabTab = 'master' | 'variants';
export type LabSkillTier = 'demo' | 'real' | 'unavailable';
export type LabSkillStatus = 'running' | 'done' | 'failed' | 'interrupted' | 'adopted' | 'discarded';

/* ------------------------------------------------------------------ */
/* 素材：只存稳定引用，二进制走隔离文件区（IndexedDB）                    */
/* ------------------------------------------------------------------ */

interface BaseAsset {
  id: string;
  name: string;
  mediaKind: 'image' | 'video';
  aspect?: string;
  sourceLabel: string;
  bytes?: number;
}

export interface SampleAsset extends BaseAsset {
  kind: 'sample';
  /** 随仓库提供、有使用权的小样文件；只读 */
  url: string;
}

export interface LibraryAsset extends BaseAsset {
  kind: 'library';
  /** 相对 outputs 的正式媒体路径；只读导入，不回写 */
  path: string;
  mtime?: number;
}

export interface UploadAsset extends BaseAsset {
  kind: 'upload';
  /** 隔离文件区里的 blob id */
  fileId: string;
  mime: string;
}

export type LabAssetRef = SampleAsset | LibraryAsset | UploadAsset;

export function isImageAsset(asset: LabAssetRef | null | undefined): boolean {
  return !!asset && asset.mediaKind === 'image';
}

export function isVideoAsset(asset: LabAssetRef | null | undefined): boolean {
  return !!asset && asset.mediaKind === 'video';
}

/* ------------------------------------------------------------------ */
/* 策划来源                                                            */
/* ------------------------------------------------------------------ */

export interface LabPlanMaterial {
  label: string;
  source: string;
  url?: string;
}

export type LabPlanOrigin = 'sample' | 'manual' | 'v1' | 'imported' | 'idea';

export interface LabPlanSnapshot {
  topicId: string | null;
  title: string;
  summary: string;
  audience: string;
  angle: string;
  materials: LabPlanMaterial[];
  targetSpecs: string[];
  dueDate: string;
  receivedAt: string;
  origin: LabPlanOrigin;
  /** 上游是否真实存在：sample = 内置样例；ideas = 选题库；none = 手工 */
  upstream: 'sample' | 'ideas' | 'none';
  note?: string;
  /** 真实选题库没有的字段，接收时如何降级 */
  degraded?: string[];
}

export interface LabPlanInput {
  topicId?: string | null;
  name: string;
  title?: string;
  summary?: string;
  audience?: string;
  angle?: string;
  materials?: LabPlanMaterial[];
  targetSpecs?: string[];
  dueDate?: string;
  origin?: LabPlanOrigin;
  upstream?: LabPlanSnapshot['upstream'];
  note?: string;
  degraded?: string[];
}

/* ------------------------------------------------------------------ */
/* 母稿                                                                */
/* ------------------------------------------------------------------ */

export interface LabMasterDraft {
  title: string;
  body: string;
  tags: string;
  references: LabAssetRef[];
  /** 旧稿的视觉说明：保留为说明，不冒充素材 */
  visualNotes: string[];
}

export interface LabMasterConfirmed extends LabMasterDraft {
  version: number;
  at: string;
}

export interface LabMaster {
  draft: LabMasterDraft;
  confirmed: LabMasterConfirmed | null;
  /** 最后确认的基线版本；0 表示尚未确认 */
  version: number;
  updatedAt: string;
}

/* ------------------------------------------------------------------ */
/* 平台稿                                                              */
/* ------------------------------------------------------------------ */

export interface LabShot {
  id: string;
  spoken: string;
  visual: string;
  assets: LabAssetRef[];
}

export interface LabVariant {
  id: string;
  specId: string;
  platform: string;
  format: ContentFormat;
  mode: LabMode;
  title: string;
  body: string;
  tags: string;
  /** 图文：按发布顺序排列的图片；单图：不用（候选/选中单独存） */
  media: LabAssetRef[];
  cover: LabAssetRef | null;
  /** 视频：可编辑镜头清单 */
  shots: LabShot[];
  finalCut: LabAssetRef | null;
  /** 单图：画面文字、候选图、选中图 */
  posterText: string;
  posterCandidates: LabAssetRef[];
  posterSelected: LabAssetRef | null;
  templateId: string;
  status: LabVariantStatus;
  /** 依据的母稿基线 */
  basedOn: number;
  needsReview: boolean;
  reviewNote: string;
  reviewedAt: string;
  /** 内容修订号：每次编辑 +1 */
  revision: number;
  finalizedRevision: number | null;
  finalizedAt: string;
  /** 最近一次交付的快照修订与时间 */
  deliveredRevision: number | null;
  lastDeliveredAt: string;
  deliveryCount: number;
  createdAt: string;
  updatedAt: string;
  legacyKind?: string;
}

/* ------------------------------------------------------------------ */
/* 技能结果                                                            */
/* ------------------------------------------------------------------ */

export interface LabSkillCopy {
  title: string;
  body: string;
  tags: string;
}

export interface LabSkillCandidate {
  kind: 'copy' | 'media' | 'shots';
  label: string;
  copy?: LabSkillCopy;
  notes: string[];
  assets?: LabAssetRef[];
  shots?: { spoken: string; visual: string }[];
}

export interface LabSkillTarget {
  projectId: string;
  variantId?: string;
  shotId?: string;
  zone: 'master' | 'copy' | 'visual' | 'shots';
}

export interface LabSkillRun {
  id: string;
  actionKey: string;
  actionLabel: string;
  skill: string;
  tier: LabSkillTier;
  target: LabSkillTarget;
  /** 发起时的输入指纹：输入变了就提示结果可能过时 */
  inputRevision: string;
  inputSummary: string;
  status: LabSkillStatus;
  startedAt: string;
  finishedAt?: string;
  candidate?: LabSkillCandidate;
  adoptedAt?: string;
  error?: string;
  retryOf?: string;
  attempt: number;
}

/* ------------------------------------------------------------------ */
/* 交付回执                                                            */
/* ------------------------------------------------------------------ */

export interface LabReceiptFile {
  id: string;
  name: string;
  mediaKind: 'image' | 'video' | 'text';
  /** 稳定内容标识：图片/视频按字节或路径生成，用于「带内容标识的引用」 */
  contentId: string;
  /** 上传/样例文件在隔离文件区里的不可变副本 id */
  copyId?: string;
  /** 正式媒体库引用（只读路径） */
  path?: string;
  bytes?: number;
  note?: string;
}

export interface LabReceiptSnapshot {
  title: string;
  body: string;
  tags: string;
  files: LabReceiptFile[];
  coverId?: string;
  shots?: { spoken: string; visual: string; assetName: string }[];
  posterText?: string;
}

export interface LabAdapterPayload {
  specId: string;
  platform: string;
  format: ContentFormat;
  title: string;
  body: string;
  tags: string;
  media: string[];
  cover?: string;
}

export interface LabAdapterField {
  key: string;
  label: string;
  legacy: string;
  receipt: string;
  equal: boolean;
}

export interface LabAdapterCheck {
  ok: boolean;
  fields: LabAdapterField[];
  note: string;
}

export interface LabReceipt {
  id: string;
  projectId: string;
  variantId: string;
  specId: string;
  platform: string;
  format: ContentFormat;
  mode: LabMode;
  specLabel: string;
  masterVersion: number;
  variantRevision: number;
  snapshot: LabReceiptSnapshot;
  deliveredAt: string;
  /** 项目 + 规格 + 定稿修订；同键不生成重复回执 */
  idempotencyKey: string;
  adapter: LabAdapterCheck;
  status: 'delivered';
  attempt: number;
}

/* ------------------------------------------------------------------ */
/* 项目与库                                                            */
/* ------------------------------------------------------------------ */

export interface LabProject {
  archivedAt?: string;
  id: string;
  name: string;
  source: LabPlanSnapshot;
  master: LabMaster;
  variants: LabVariant[];
  receipts: LabReceipt[];
  skillRuns: LabSkillRun[];
  createdAt: string;
  updatedAt: string;
  location: { tab: LabTab; variantId?: string };
  legacy?: {
    v1Id: string;
    kind: string;
    visuals: string[];
    importedAt: string;
  } | null;
  /** 只读导入的正式稿件副本（不写回原稿） */
  importedFrom?: {
    contentId: string;
    title: string;
    revision: number;
    at: string;
    /** 以下只记录原稿里存在但未导入的事实，避免「看起来没丢」 */
    removedVariants?: number;
    publications?: number;
    missingMedia?: string[];
    legacyOverrides?: Record<string, string>;
  } | null;
}

export interface LabState {
  schema: typeof STUDIO_LAB_SCHEMA;
  projects: LabProject[];
  v1Imported: string[];
  storageRevision: number;
  updatedAt: string;
}

/* ------------------------------------------------------------------ */
/* 基础工具                                                            */
/* ------------------------------------------------------------------ */

export function nowIso(now: Date = new Date()): string {
  return now.toISOString();
}

export function makeId(prefix: string): string {
  const cryptoApi = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  const random = cryptoApi?.randomUUID?.();
  if (random) return `${prefix}_${random}`;
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

/** FNV-1a：只用于稳定标识与「输入有没有变」，不用于安全。 */
export function hashText(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

export const LAB_MODE_LABEL: Record<LabMode, string> = {
  graphic: '图文',
  video: '视频',
  single: '单图',
};

export const VARIANT_STATUS_LABEL: Record<LabVariantStatus, string> = {
  planned: '计划中',
  draft: '制作中',
  ready: '待交付',
  delivered: '已交付',
};

export function countChars(value: string): number {
  return [...value].length;
}

export function wordCountLike(value: string): number {
  const cjk = (value.match(/[\u4e00-\u9fa5]/g) || []).length;
  const words = (value.replace(/[\u4e00-\u9fa5]/g, ' ').match(/[A-Za-z0-9]+/g) || []).length;
  return cjk + words;
}

export function formatSpecLabel(specId: string): string {
  return SPEC_BY_ID[specId]?.label ?? specId;
}

/** 平台版本在人面前的完整名字：单图必须带出来，不能和同一 image 规格的图文混在一起。 */
export function variantLabel(variant: LabVariant): string {
  const label = formatSpecLabel(variant.specId);
  return variant.mode === 'single' ? `${label} · 单图` : label;
}

export function platformShortName(platform: string): string {
  return PLATFORM_SPECS.find((spec) => spec.key === platform)?.platform ?? platform;
}

export function modesForSpec(spec: PlatformSpec): LabMode[] {
  if (spec.format === 'image') return ['graphic', 'single'];
  if (spec.format === 'video') return ['video'];
  return ['graphic'];
}

export function defaultModeForSpec(spec: PlatformSpec): LabMode {
  return modesForSpec(spec)[0];
}

/* ------------------------------------------------------------------ */
/* 初始化 / 校验                                                       */
/* ------------------------------------------------------------------ */

export function emptyMaster(now = nowIso()): LabMaster {
  return {
    draft: { title: '', body: '', tags: '', references: [], visualNotes: [] },
    confirmed: null,
    version: 0,
    updatedAt: now,
  };
}

export function emptyState(now = nowIso()): LabState {
  return { schema: STUDIO_LAB_SCHEMA, projects: [], v1Imported: [], storageRevision: 0, updatedAt: now };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/**
 * 读库校验：识别不了就抛错，调用方必须保留原值并提供恢复入口。
 * 不做「猜字段」修复——实验库里出现未知结构，宁可停下也不要空数组覆盖。
 */
export function parseLabState(raw: string): LabState {
  if (!raw.trim()) return emptyState();
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new Error('实验库不是合法 JSON');
  }
  if (!isObject(value) || value.schema !== STUDIO_LAB_SCHEMA) {
    throw new Error('实验库版本不认识（需要 schema=2）；原数据仍保留在浏览器里');
  }
  if (!Array.isArray(value.projects)) throw new Error('实验库缺少 projects 数组');
  const projects = value.projects.map((item, index) => normalizeProject(item, index));
  return {
    schema: STUDIO_LAB_SCHEMA,
    projects,
    v1Imported: asArray(value.v1Imported).filter((id): id is string => typeof id === 'string'),
    storageRevision: asNumber(value.storageRevision, 0),
    updatedAt: asString(value.updatedAt, nowIso()),
  };
}

function normalizeAsset(value: unknown): LabAssetRef | null {
  if (!isObject(value)) return null;
  const kind = value.kind;
  const mediaKind = value.mediaKind === 'video' ? 'video' : 'image';
  const id = asString(value.id);
  const name = asString(value.name);
  if (!id || !name) return null;
  const base = {
    id,
    name,
    mediaKind: mediaKind as 'image' | 'video',
    aspect: typeof value.aspect === 'string' ? value.aspect : undefined,
    sourceLabel: asString(value.sourceLabel, '来源未标注'),
    bytes: typeof value.bytes === 'number' ? value.bytes : undefined,
  };
  if (kind === 'sample' && typeof value.url === 'string') return { ...base, kind: 'sample', url: value.url };
  if (kind === 'library' && typeof value.path === 'string') {
    return { ...base, kind: 'library', path: value.path, mtime: asNumber(value.mtime, 0) };
  }
  if (kind === 'upload' && typeof value.fileId === 'string') {
    return { ...base, kind: 'upload', fileId: value.fileId, mime: asString(value.mime, 'application/octet-stream') };
  }
  return null;
}

function normalizeAssets(value: unknown): LabAssetRef[] {
  return asArray(value).map(normalizeAsset).filter((item): item is LabAssetRef => !!item);
}

function normalizeMaster(value: unknown, now: string): LabMaster {
  if (!isObject(value)) return emptyMaster(now);
  const draftValue = isObject(value.draft) ? value.draft : {};
  const confirmedValue = isObject(value.confirmed) ? value.confirmed : null;
  const draft: LabMasterDraft = {
    title: asString(draftValue.title),
    body: asString(draftValue.body),
    tags: asString(draftValue.tags),
    references: normalizeAssets(draftValue.references),
    visualNotes: asArray(draftValue.visualNotes).filter((item): item is string => typeof item === 'string'),
  };
  const confirmed: LabMasterConfirmed | null = confirmedValue ? {
    ...draft,
    title: asString(confirmedValue.title),
    body: asString(confirmedValue.body),
    tags: asString(confirmedValue.tags),
    references: normalizeAssets(confirmedValue.references),
    visualNotes: asArray(confirmedValue.visualNotes).filter((item): item is string => typeof item === 'string'),
    version: asNumber(confirmedValue.version, 0),
    at: asString(confirmedValue.at, now),
  } : null;
  return {
    draft,
    confirmed,
    version: confirmed?.version ?? 0,
    updatedAt: asString(value.updatedAt, now),
  };
}

function normalizeShot(value: unknown): LabShot | null {
  if (!isObject(value)) return null;
  const id = asString(value.id);
  if (!id) return null;
  return {
    id,
    spoken: asString(value.spoken),
    visual: asString(value.visual),
    assets: normalizeAssets(value.assets),
  };
}

function normalizeVariant(value: unknown, specIds: Set<string>, now: string): LabVariant | null {
  if (!isObject(value)) return null;
  const spec = SPEC_BY_ID[asString(value.specId)];
  if (!spec) return null;
  const modeValue = value.mode;
  const mode: LabMode = modeValue === 'video' || modeValue === 'single' || modeValue === 'graphic'
    ? modeValue
    : defaultModeForSpec(spec);
  const statusValue = value.status;
  const status: LabVariantStatus = statusValue === 'planned' || statusValue === 'draft'
    || statusValue === 'ready' || statusValue === 'delivered'
    ? statusValue
    : 'draft';
  specIds.add(spec.id);
  return {
    id: asString(value.id) || makeId('var'),
    specId: spec.id,
    platform: spec.key,
    format: spec.format,
    mode,
    title: asString(value.title),
    body: asString(value.body),
    tags: asString(value.tags),
    media: normalizeAssets(value.media),
    cover: normalizeAsset(value.cover),
    shots: asArray(value.shots).map(normalizeShot).filter((item): item is LabShot => !!item),
    finalCut: normalizeAsset(value.finalCut),
    posterText: asString(value.posterText),
    posterCandidates: normalizeAssets(value.posterCandidates),
    posterSelected: normalizeAsset(value.posterSelected),
    templateId: asString(value.templateId),
    status,
    basedOn: asNumber(value.basedOn, 0),
    needsReview: value.needsReview === true,
    reviewNote: asString(value.reviewNote),
    reviewedAt: asString(value.reviewedAt),
    revision: Math.max(1, asNumber(value.revision, 1)),
    finalizedRevision: typeof value.finalizedRevision === 'number' ? value.finalizedRevision : null,
    finalizedAt: asString(value.finalizedAt),
    deliveredRevision: typeof value.deliveredRevision === 'number' ? value.deliveredRevision : null,
    lastDeliveredAt: asString(value.lastDeliveredAt),
    deliveryCount: asNumber(value.deliveryCount, 0),
    createdAt: asString(value.createdAt, now),
    updatedAt: asString(value.updatedAt, now),
    legacyKind: typeof value.legacyKind === 'string' ? value.legacyKind : undefined,
  };
}

function normalizeProject(value: unknown, index: number): LabProject {
  if (!isObject(value)) throw new Error(`第 ${index + 1} 个项目结构无法识别`);
  const id = asString(value.id) || makeId('proj');
  const now = nowIso();
  const sourceValue = isObject(value.source) ? value.source : {};
  const specIds = new Set<string>();
  const variants = asArray(value.variants)
    .map((item) => normalizeVariant(item, specIds, now))
    .filter((item): item is LabVariant => !!item);
  const receipts = asArray(value.receipts)
    .filter((item): item is LabReceipt => isObject(item)
      && typeof item.id === 'string'
      && isObject(item.snapshot)
      && Array.isArray(item.snapshot.files)
      && isObject(item.adapter)
      && Array.isArray(item.adapter.fields))
    .map((item) => item);
  const source: LabPlanSnapshot = {
    topicId: typeof sourceValue.topicId === 'string' ? sourceValue.topicId : null,
    title: asString(sourceValue.title),
    summary: asString(sourceValue.summary),
    audience: asString(sourceValue.audience),
    angle: asString(sourceValue.angle),
    materials: asArray(sourceValue.materials)
      .filter(isObject)
      .map((item) => ({
        label: asString(item.label, '参考材料'),
        source: asString(item.source, '来源未标注'),
        url: typeof item.url === 'string' ? item.url : undefined,
      })),
    targetSpecs: asArray(sourceValue.targetSpecs)
      .filter((item): item is string => typeof item === 'string' && !!SPEC_BY_ID[item]),
    dueDate: asString(sourceValue.dueDate),
    receivedAt: asString(sourceValue.receivedAt, now),
    origin: (['sample', 'manual', 'v1', 'imported', 'idea'] as const)
      .includes(sourceValue.origin as LabPlanOrigin) ? sourceValue.origin as LabPlanOrigin : 'manual',
    upstream: (['sample', 'ideas', 'none'] as const)
      .includes(sourceValue.upstream as LabPlanSnapshot['upstream'])
      ? sourceValue.upstream as LabPlanSnapshot['upstream'] : 'none',
    note: typeof sourceValue.note === 'string' ? sourceValue.note : undefined,
    degraded: asArray(sourceValue.degraded).filter((item): item is string => typeof item === 'string'),
  };
  const locationValue = isObject(value.location) ? value.location : {};
  const locationTab: LabTab = locationValue.tab === 'variants' ? 'variants' : 'master';
  const locationVariantId = typeof locationValue.variantId === 'string'
    && variants.some((item) => item.id === locationValue.variantId)
    ? locationValue.variantId
    : undefined;
  return {
    id,
    archivedAt: asString(value.archivedAt) || undefined,
    name: asString(value.name, '未命名项目'),
    source,
    master: normalizeMaster(value.master, now),
    variants,
    receipts,
    skillRuns: asArray(value.skillRuns)
      .filter((item): item is LabSkillRun => isObject(item) && typeof item.id === 'string'
        && isObject(item.target) && typeof item.target.projectId === 'string')
      .map((item) => item),
    createdAt: asString(value.createdAt, now),
    updatedAt: asString(value.updatedAt, now),
    location: { tab: locationTab, variantId: locationVariantId },
    legacy: isObject(value.legacy) && typeof value.legacy.v1Id === 'string'
      ? {
        v1Id: value.legacy.v1Id,
        kind: asString(value.legacy.kind, '未知'),
        visuals: asArray(value.legacy.visuals).filter((item): item is string => typeof item === 'string'),
        importedAt: asString(value.legacy.importedAt, now),
      }
      : null,
    importedFrom: isObject(value.importedFrom) && typeof value.importedFrom.contentId === 'string'
      ? {
        contentId: value.importedFrom.contentId,
        title: asString(value.importedFrom.title),
        revision: asNumber(value.importedFrom.revision, 0),
        at: asString(value.importedFrom.at, now),
        removedVariants: asNumber(value.importedFrom.removedVariants, 0),
        publications: asNumber(value.importedFrom.publications, 0),
        missingMedia: asArray(value.importedFrom.missingMedia).filter((item): item is string => typeof item === 'string'),
        legacyOverrides: isObject(value.importedFrom.legacyOverrides)
          ? Object.fromEntries(Object.entries(value.importedFrom.legacyOverrides).map(([key, item]) => [key, asString(item)]))
          : {},
      }
      : null,
  };
}

/* ------------------------------------------------------------------ */
/* 项目：接收 / 新建 / 定位                                             */
/* ------------------------------------------------------------------ */

function plannedVariant(spec: PlatformSpec, mode: LabMode, now: string): LabVariant {
  return {
    id: makeId('var'),
    specId: spec.id,
    platform: spec.key,
    format: spec.format,
    mode,
    title: '',
    body: '',
    tags: '',
    media: [],
    cover: null,
    shots: [],
    finalCut: null,
    posterText: '',
    posterCandidates: [],
    posterSelected: null,
    templateId: '',
    status: 'planned',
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
}

function uniqueSpecs(specIds: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const specId of specIds) {
    if (!SPEC_BY_ID[specId] || seen.has(specId)) continue;
    seen.add(specId);
    result.push(specId);
  }
  return result;
}

function projectFromPlan(input: LabPlanInput, now: string): LabProject {
  const targetSpecs = uniqueSpecs(input.targetSpecs ?? []);
  const topicId = (input.topicId ?? '').trim() || null;
  const id = topicId ? `proj_${hashText(`topic:${topicId}`)}` : makeId('proj');
  return {
    id,
    name: input.name.trim() || '未命名项目',
    source: {
      topicId,
      title: input.title ?? input.name,
      summary: input.summary ?? '',
      audience: input.audience ?? '',
      angle: input.angle ?? '',
      materials: input.materials ?? [],
      targetSpecs,
      dueDate: input.dueDate ?? '',
      receivedAt: now,
      origin: input.origin ?? 'manual',
      upstream: input.upstream ?? 'none',
      note: input.note,
      degraded: input.degraded,
    },
    master: emptyMaster(now),
    variants: targetSpecs.map((specId) => plannedVariant(SPEC_BY_ID[specId], defaultModeForSpec(SPEC_BY_ID[specId]), now)),
    receipts: [],
    skillRuns: [],
    createdAt: now,
    updatedAt: now,
    location: { tab: 'master' },
    legacy: null,
    importedFrom: null,
  };
}

export interface ReceiveResult {
  state: LabState;
  projectId: string;
  created: boolean;
}

/**
 * 接收策划摘要。按稳定来源 ID 幂等：再次接收同一条策划只定位原项目，
 * 不覆盖用户已有的母稿、版本和交付记录。
 */
export function receivePlan(state: LabState, input: LabPlanInput, now = nowIso()): ReceiveResult {
  const topicId = (input.topicId ?? '').trim();
  if (topicId) {
    const existing = state.projects.find((project) => project.source.topicId === topicId);
    if (existing) return { state, projectId: existing.id, created: false };
  }
  const project = projectFromPlan(input, now);
  return {
    state: { ...state, projects: [project, ...state.projects], updatedAt: now },
    projectId: project.id,
    created: true,
  };
}

export function createManualProject(state: LabState, name: string, summary = '', now = nowIso()): ReceiveResult {
  return receivePlan(state, {
    name: name.trim() || '新项目',
    title: name.trim() || '新项目',
    summary,
    origin: 'manual',
    upstream: 'none',
    targetSpecs: [],
  }, now);
}

/** 把真实选题库的一条记录映射成策划输入；缺失字段在这里显式降级。 */
export function planInputFromIdea(idea: { id: string; title: string; note: string; source: string; source_url: string; scheduled: string }): LabPlanInput {
  return {
    topicId: `idea:${idea.id}`,
    name: idea.title,
    title: idea.title,
    summary: idea.note,
    audience: '',
    angle: '',
    materials: idea.source_url ? [{ label: '原选题链接', source: idea.source || '选题库', url: idea.source_url }] : [],
    targetSpecs: [],
    dueDate: idea.scheduled || '',
    origin: 'idea',
    upstream: 'ideas',
    degraded: [
      '选题库没有「目标读者 / 切入角度」，接收后为空，可在项目里补写。',
      '选题库没有「计划平台与形式」，默认不预选，接收后手动勾选。',
      '选题库没有参考材料出处结构，只带入链接与来源字段。',
    ],
  };
}

export function findProject(state: LabState, projectId: string): LabProject | null {
  return state.projects.find((project) => project.id === projectId) ?? null;
}

export function updateProject(state: LabState, projectId: string, updater: (project: LabProject) => LabProject, now = nowIso()): LabState {
  let changed = false;
  const projects = state.projects.map((project) => {
    if (project.id !== projectId) return project;
    const next = updater(project);
    if (next === project) return project;
    changed = true;
    return { ...next, updatedAt: now };
  });
  return changed ? { ...state, projects, updatedAt: now } : state;
}

export function touchProject(project: LabProject, now = nowIso()): LabProject {
  return { ...project, updatedAt: now };
}

/* ------------------------------------------------------------------ */
/* 母稿                                                                */
/* ------------------------------------------------------------------ */

function sameMasterContent(a: LabMasterDraft, b: LabMasterDraft): boolean {
  return a.title === b.title
    && a.body === b.body
    && a.tags === b.tags
    && a.references.map((item) => item.id).join('|') === b.references.map((item) => item.id).join('|');
}

export function masterDirty(project: LabProject): boolean {
  if (!project.master.confirmed) {
    const draft = project.master.draft;
    return !!(draft.title.trim() || draft.body.trim() || draft.tags.trim() || draft.references.length);
  }
  return !sameMasterContent(project.master.draft, project.master.confirmed);
}

export function updateMasterDraft(project: LabProject, patch: Partial<LabMasterDraft>, now = nowIso()): LabProject {
  return {
    ...project,
    master: {
      ...project.master,
      draft: { ...project.master.draft, ...patch },
      updatedAt: now,
    },
    updatedAt: now,
  };
}

export interface ConfirmMasterResult {
  project: LabProject;
  version: number;
  changed: boolean;
  affected: { variantId: string; specId: string; label: string; basedOn: number }[];
}

/**
 * 确认母稿。只有内容真的变了才推进基线；把受影响的平台稿列出来，但不清掉它们的稿。
 */
export function confirmMaster(project: LabProject, now = nowIso()): ConfirmMasterResult {
  const before = project.master.confirmed;
  const changed = !before || !sameMasterContent(project.master.draft, before);
  const version = changed ? (before?.version ?? 0) + 1 : (before?.version ?? 1);
  const draft = project.master.draft;
  if (!changed) {
    return { project, version, changed: false, affected: [] };
  }
  const confirmed: LabMasterConfirmed = {
    title: draft.title,
    body: draft.body,
    tags: draft.tags,
    references: draft.references,
    visualNotes: draft.visualNotes,
    version,
    at: now,
  };
  const affected = project.variants
    .filter((variant) => variant.status !== 'planned' && variant.basedOn < version)
    .map((variant) => ({
      variantId: variant.id,
      specId: variant.specId,
      label: formatSpecLabel(variant.specId),
      basedOn: variant.basedOn,
    }));
  return {
    project: {
      ...project,
      master: { ...project.master, confirmed, version, updatedAt: now },
      variants: project.variants.map((variant) => (
        variant.status !== 'planned' && variant.basedOn < version
          ? { ...variant, needsReview: true, reviewNote: `母稿已更新到 v${version}，这一版依据 v${variant.basedOn}` }
          : variant
      )),
      updatedAt: now,
    },
    version,
    changed: true,
    affected,
  };
}

export function masterBaselineText(project: LabProject): string {
  if (!project.master.confirmed) return '母稿未确认';
  return `母稿 v${project.master.version} · ${project.master.confirmed.at.slice(0, 10)}`;
}

export function masterInputRevision(project: LabProject): string {
  const draft = project.master.draft;
  return hashText(JSON.stringify([
    project.master.version,
    draft.title,
    draft.body,
    draft.tags,
    draft.references.map((item) => item.id),
  ]));
}

/* ------------------------------------------------------------------ */
/* 平台稿：创建 / 编辑 / 派生                                            */
/* ------------------------------------------------------------------ */

export function findVariant(project: LabProject, variantId: string): LabVariant | null {
  return project.variants.find((variant) => variant.id === variantId) ?? null;
}

export function findVariantBySpec(project: LabProject, specId: string): LabVariant | null {
  return project.variants.find((variant) => variant.specId === specId) ?? null;
}

export interface CreateVariantResult {
  project: LabProject;
  variantId: string;
  created: boolean;
  /** 已存在同规格：打开原稿，不新建 */
  existing: boolean;
}

export function createVariant(
  project: LabProject,
  specId: string,
  mode: LabMode | undefined,
  now = nowIso(),
): CreateVariantResult {
  const spec = SPEC_BY_ID[specId];
  if (!spec) throw new Error(`未知平台规格：${specId}`);
  const chosenMode = mode && modesForSpec(spec).includes(mode) ? mode : defaultModeForSpec(spec);
  // 只有已经开工/成稿的同规格才算「已有」；计划中的版本在这里启动，不能直接返回。
  const existing = project.variants.find((variant) => variant.specId === specId && variant.status !== 'planned');
  if (existing) {
    return {
      project: { ...project, updatedAt: now },
      variantId: existing.id,
      created: false,
      existing: true,
    };
  }
  const baseline = project.master.confirmed ?? project.master.draft;
  const planned = project.variants.find((variant) => variant.specId === specId && variant.status === 'planned');
  if (planned) {
    const started: LabVariant = {
      ...planned,
      mode: chosenMode,
      title: baseline.title,
      body: baseline.body,
      tags: baseline.tags,
      status: 'draft',
      basedOn: project.master.version,
      revision: Math.max(1, planned.revision),
      updatedAt: now,
    };
    return {
      project: {
        ...project,
        variants: project.variants.map((variant) => (variant.id === planned.id ? started : variant)),
        updatedAt: now,
      },
      variantId: started.id,
      created: true,
      existing: false,
    };
  }
  const variant = plannedVariant(spec, chosenMode, now);
  const started: LabVariant = {
    ...variant,
    title: baseline.title,
    body: baseline.body,
    tags: baseline.tags,
    status: 'draft',
    basedOn: project.master.version,
  };
  return {
    project: {
      ...project,
      variants: [...project.variants, started],
      updatedAt: now,
    },
    variantId: started.id,
    created: true,
    existing: false,
  };
}

export function deriveVariants(project: LabProject, specIds: string[], now = nowIso()): CreateVariantResult[] {
  let current = project;
  const results: CreateVariantResult[] = [];
  for (const specId of uniqueSpecs(specIds)) {
    const result = createVariant(current, specId, undefined, now);
    current = result.project;
    results.push(result);
  }
  return results.map((result, index) => (index === results.length - 1 ? { ...result, project: current } : result));
}

/**
 * 编辑平台稿。任何内容修改都会 revision +1；已定稿/已交付的稿退回「制作中」，
 * 但旧回执仍可打开（回执不跟着改）。
 */
export function patchVariant(
  project: LabProject,
  variantId: string,
  patch: Partial<LabVariant>,
  now = nowIso(),
): LabProject {
  return {
    ...project,
    variants: project.variants.map((variant) => {
      if (variant.id !== variantId) return variant;
      const touchesContent = Object.keys(patch).some((key) => key !== 'status' && key !== 'needsReview'
        && key !== 'reviewNote' && key !== 'reviewedAt');
      return {
        ...variant,
        ...patch,
        revision: touchesContent ? variant.revision + 1 : variant.revision,
        status: touchesContent && (variant.status === 'ready' || variant.status === 'delivered' || variant.status === 'planned')
          ? 'draft'
          : (patch.status ?? variant.status),
        updatedAt: now,
      };
    }),
    updatedAt: now,
  };
}

export function variantInputRevision(variant: LabVariant): string {
  return hashText(JSON.stringify([
    variant.title,
    variant.body,
    variant.tags,
    variant.media.map((item) => item.id),
    variant.cover?.id ?? '',
    variant.shots.map((shot) => [shot.id, shot.spoken, shot.visual, shot.assets.map((item) => item.id)]),
    variant.finalCut?.id ?? '',
    variant.posterText,
    variant.posterCandidates.map((item) => item.id),
    variant.posterSelected?.id ?? '',
    variant.templateId,
  ]));
}

/* ------------------------------------------------------------------ */
/* 检查与复核                                                          */
/* ------------------------------------------------------------------ */

export type LabIssueField = 'title' | 'body' | 'tags' | 'media' | 'cover' | 'finalCut' | 'poster' | 'shots';

export interface LabIssue {
  key: string;
  field: LabIssueField;
  message: string;
  blocking: boolean;
}

export function variantIssues(
  spec: PlatformSpec,
  variant: LabVariant,
  unreadableAssetIds: string[] = [],
): LabIssue[] {
  const issues: LabIssue[] = [];
  const unreadable = new Set(unreadableAssetIds);
  const assetUnreadable = (asset: LabAssetRef) => unreadable.has(asset.id);
  const titleLength = countChars(variant.title);
  const bodyLength = countChars(variant.body);

  if (variant.mode !== 'single' && !variant.title.trim()) {
    issues.push({ key: 'title-empty', field: 'title', message: '标题还没写', blocking: true });
  } else if (variant.mode !== 'single' && spec.titleLimit && titleLength > spec.titleLimit) {
    issues.push({
      key: 'title-limit',
      field: 'title',
      message: `标题 ${titleLength}/${spec.titleLimit} 字，超出平台上限`,
      blocking: true,
    });
  }
  if (!variant.body.trim()) {
    issues.push({
      key: 'body-empty',
      field: 'body',
      message: variant.mode === 'single' ? '配文还没写' : '正文还没写',
      blocking: true,
    });
  } else if (bodyLength > spec.bodyLimit) {
    issues.push({
      key: 'body-limit',
      field: 'body',
      message: `${variant.mode === 'single' ? '配文' : '正文'} ${bodyLength}/${spec.bodyLimit} 字，超出平台上限`,
      blocking: true,
    });
  }

  if (variant.mode === 'graphic') {
    if (spec.mediaRequired && !variant.media.length) {
      issues.push({ key: 'media-empty', field: 'media', message: '这个平台必须附带图片', blocking: true });
    }
    const images = variant.media.filter(isImageAsset);
    if (spec.imageRange && images.length) {
      const [min, max] = spec.imageRange;
      if (images.length < min || images.length > max) {
        issues.push({
          key: 'media-range',
          field: 'media',
          message: `图片 ${images.length} 张，平台要求 ${min}–${max} 张`,
          blocking: true,
        });
      }
    }
    for (const asset of variant.media) {
      if (assetUnreadable(asset)) {
        issues.push({
          key: `media-missing-${asset.id}`,
          field: 'media',
          message: `素材「${asset.name}」读不到，请重新上传或替换`,
          blocking: true,
        });
      }
    }
    if (variant.media.some(isVideoAsset)) {
      issues.push({ key: 'graphic-video', field: 'media', message: '图文版本不能把视频当配图', blocking: true });
    }
  }

  if (variant.mode === 'video') {
    if (!variant.finalCut) {
      issues.push({
        key: 'final-cut-missing',
        field: 'finalCut',
        message: '还没有可播放的成片；脚本和分镜只是草稿，不能当成片交付',
        blocking: true,
      });
    } else if (variant.finalCut.mediaKind !== 'video') {
      issues.push({ key: 'final-cut-kind', field: 'finalCut', message: '成片必须是视频文件', blocking: true });
    } else if (assetUnreadable(variant.finalCut)) {
      issues.push({ key: 'final-cut-missing-file', field: 'finalCut', message: '成片文件读不到，请重新上传', blocking: true });
    }
    if (!variant.cover) {
      issues.push({ key: 'cover-missing', field: 'cover', message: '还没有选封面', blocking: true });
    } else if (assetUnreadable(variant.cover)) {
      issues.push({ key: 'cover-missing-file', field: 'cover', message: '封面文件读不到，请重新选择', blocking: true });
    }
    if (!variant.shots.length && !variant.finalCut) {
      issues.push({ key: 'shots-empty', field: 'shots', message: '至少要有分镜或成片', blocking: true });
    }
  }

  if (variant.mode === 'single') {
    if (!variant.posterText.trim()) {
      issues.push({ key: 'poster-text-empty', field: 'poster', message: '画面文字还没写', blocking: true });
    }
    if (!variant.posterSelected) {
      issues.push({ key: 'poster-missing', field: 'poster', message: '还没有选定成图', blocking: true });
    } else if (assetUnreadable(variant.posterSelected)) {
      issues.push({ key: 'poster-missing-file', field: 'poster', message: '选中的成图读不到，请重新选择或上传', blocking: true });
    }
  }

  if (!variant.tags.trim()) {
    issues.push({ key: 'tags-empty', field: 'tags', message: '还没有话题/标签（不阻断，建议补）', blocking: false });
  }
  if (spec.aspect) {
    const current = variant.mode === 'single'
      ? variant.posterSelected
      : variant.mode === 'video' ? variant.cover : variant.media[0];
    if (current?.aspect && current.aspect !== spec.aspect) {
      issues.push({
        key: 'aspect-mismatch',
        field: variant.mode === 'video' ? 'cover' : variant.mode === 'single' ? 'poster' : 'media',
        message: `当前素材是 ${current.aspect}，${spec.platform}建议 ${spec.aspect}，可能被平台裁切（不阻断）`,
        blocking: false,
      });
    }
  }
  return issues;
}

export function blockingIssues(issues: LabIssue[]): LabIssue[] {
  return issues.filter((issue) => issue.blocking);
}

export function canFinalize(spec: PlatformSpec, variant: LabVariant, unreadable: string[] = []): boolean {
  return blockingIssues(variantIssues(spec, variant, unreadable)).length === 0;
}

export function finalizeVariant(project: LabProject, variantId: string, now = nowIso()): { project: LabProject; issues: LabIssue[] } {
  const variant = findVariant(project, variantId);
  const spec = variant ? SPEC_BY_ID[variant.specId] : undefined;
  if (!variant || !spec) return { project, issues: [{ key: 'missing', field: 'title', message: '平台稿不存在', blocking: true }] };
  const issues = blockingIssues(variantIssues(spec, variant));
  if (issues.length) return { project, issues };
  return {
    project: {
      ...project,
      variants: project.variants.map((item) => (
        item.id === variant.id
          ? {
            ...item,
            status: 'ready',
            finalizedRevision: item.revision,
            finalizedAt: now,
            updatedAt: now,
          }
          : item
      )),
      updatedAt: now,
    },
    issues: [],
  };
}

export interface ReviewField {
  key: string;
  label: string;
  master: string;
  variant: string;
  changed: boolean;
}

export interface ReviewState {
  stale: boolean;
  basedOn: number;
  masterVersion: number;
  fields: ReviewField[];
}

export function reviewState(project: LabProject, variant: LabVariant): ReviewState {
  const confirmed = project.master.confirmed;
  const stale = variant.status !== 'planned' && !!confirmed && variant.basedOn < project.master.version;
  const fields: ReviewField[] = confirmed ? [
    { key: 'title', label: '标题', master: confirmed.title, variant: variant.title },
    { key: 'body', label: '正文', master: confirmed.body, variant: variant.body },
    { key: 'tags', label: '标签', master: confirmed.tags, variant: variant.tags },
  ].map((field) => ({ ...field, changed: field.master !== field.variant })) : [];
  return {
    stale,
    basedOn: variant.basedOn,
    masterVersion: project.master.version,
    fields,
  };
}

export function adoptMasterIntoVariant(project: LabProject, variantId: string, now = nowIso()): LabProject {
  const confirmed = project.master.confirmed;
  const variant = findVariant(project, variantId);
  if (!confirmed || !variant) return project;
  return patchVariant(project, variantId, {
    title: confirmed.title,
    body: confirmed.body,
    tags: confirmed.tags,
    basedOn: confirmed.version,
    needsReview: false,
    reviewNote: '',
    reviewedAt: now,
  }, now);
}

export function keepVariantAfterReview(project: LabProject, variantId: string, now = nowIso()): LabProject {
  const variant = findVariant(project, variantId);
  if (!variant) return project;
  return {
    ...project,
    variants: project.variants.map((item) => (
      item.id === variantId
        ? {
          ...item,
          basedOn: project.master.version,
          needsReview: false,
          reviewedAt: now,
          reviewNote: `已复核，保留本稿内容（依据母稿 v${project.master.version}）`,
        }
        : item
    )),
    updatedAt: now,
  };
}

/* ------------------------------------------------------------------ */
/* 项目进度与筛选                                                       */
/* ------------------------------------------------------------------ */

export type ProjectPhase = 'todo' | 'working' | 'ready' | 'delivered';

export interface ProgressChip {
  variantId: string;
  specId: string;
  label: string;
  mode: LabMode;
  state: LabVariantStatus;
  stateLabel: string;
  tone: 'neutral' | 'draft' | 'progress' | 'success' | 'danger';
  needsReview: boolean;
  planned: boolean;
}

export interface ProjectProgress {
  phase: ProjectPhase;
  phaseLabel: string;
  masterLabel: string;
  masterConfirmed: boolean;
  chips: ProgressChip[];
  summary: string;
  /** 逐版进度，例如「图文已交付 · 视频制作中」 */
  mixed: string;
}

const PHASE_LABEL: Record<ProjectPhase, string> = {
  todo: '待开工',
  working: '制作中',
  ready: '待交付',
  delivered: '已交付',
};

const CHIP_TONE: Record<LabVariantStatus, ProgressChip['tone']> = {
  planned: 'neutral',
  draft: 'draft',
  ready: 'progress',
  delivered: 'success',
};

export function projectProgress(project: LabProject): ProjectProgress {
  const chips: ProgressChip[] = project.variants.map((variant) => ({
    variantId: variant.id,
    specId: variant.specId,
    label: formatSpecLabel(variant.specId),
    mode: variant.mode,
    state: variant.status,
    stateLabel: variant.status === 'draft' && variant.needsReview
      ? '制作中 · 待复核'
      : VARIANT_STATUS_LABEL[variant.status],
    tone: CHIP_TONE[variant.status],
    needsReview: variant.needsReview,
    planned: variant.status === 'planned',
  }));
  const created = project.variants.filter((variant) => variant.status !== 'planned');
  const planned = project.variants.filter((variant) => variant.status === 'planned');
  const allDelivered = created.length > 0
    && created.every((variant) => variant.status === 'delivered')
    && planned.length === 0;
  let phase: ProjectPhase;
  if (allDelivered) phase = 'delivered';
  else if (created.some((variant) => variant.status === 'ready') || created.some((variant) => variant.needsReview)) phase = 'ready';
  else if (!created.length && !project.master.confirmed) phase = 'todo';
  else phase = 'working';
  const mixed = chips.length
    ? chips.map((chip) => `${LAB_MODE_LABEL[chip.mode]}${chip.stateLabel}`).join(' · ')
    : '母稿待写';
  return {
    phase,
    phaseLabel: PHASE_LABEL[phase],
    masterLabel: project.master.confirmed ? `母稿 v${project.master.version} 已确认` : '母稿未确认',
    masterConfirmed: !!project.master.confirmed,
    chips,
    summary: `${project.master.confirmed ? `母稿 v${project.master.version}` : '母稿草稿'} · ${mixed}`,
    mixed,
  };
}

export function nextActionLabel(project: LabProject): string {
  const progress = projectProgress(project);
  const created = project.variants.filter((variant) => variant.status !== 'planned');
  const ready = created.find((variant) => variant.status === 'ready');
  if (ready) return `交付${LAB_MODE_LABEL[ready.mode]}`;
  const draft = created.find((variant) => variant.status === 'draft');
  if (draft) return `继续${LAB_MODE_LABEL[draft.mode]}`;
  const planned = project.variants.find((variant) => variant.status === 'planned');
  if (!project.master.confirmed) return '写母稿';
  if (planned) return `开始${LAB_MODE_LABEL[planned.mode]}`;
  if (progress.phase === 'delivered') return '查看交付';
  return '继续编辑';
}

export function filterProjects(projects: LabProject[], query: string, filter: LabFilter): LabProject[] {
  const keyword = query.trim().toLowerCase();
  return projects.filter((project) => {
    if (Boolean(project.archivedAt) !== (filter === 'archived')) return false;
    if (filter !== 'archived' && filter !== 'all' && projectProgress(project).phase !== filter) return false;
    if (!keyword) return true;
    return `${project.name} ${project.source.title} ${project.source.summary}`.toLowerCase().includes(keyword);
  });
}

export function countByPhase(projects: LabProject[]): Record<LabFilter, number> {
  const counts: Record<LabFilter, number> = { archived: 0, all: 0, todo: 0, working: 0, ready: 0, delivered: 0 };
  for (const project of projects) {
    if (project.archivedAt) counts.archived += 1;
    else {
      counts.all += 1;
      counts[projectProgress(project).phase] += 1;
    }
  }
  return counts;
}

/* ------------------------------------------------------------------ */
/* 交付与适配核对                                                       */
/* ------------------------------------------------------------------ */

export function receiptKey(projectId: string, specId: string, revision: number): string {
  return `${projectId}:${specId}:${revision}`;
}

export function findReceiptByKey(project: LabProject, key: string): LabReceipt | null {
  return project.receipts.find((receipt) => receipt.idempotencyKey === key) ?? null;
}

export function compareAdapterPayload(
  variant: LabVariant,
  legacy: LabAdapterPayload,
  files: LabReceiptFile[],
  coverId?: string,
): LabAdapterCheck {
  const receiptMedia = files.map((file) => file.contentId);
  const fields: LabAdapterField[] = [
    { key: 'platform', label: '平台', legacy: legacy.platform, receipt: variant.platform },
    { key: 'specId', label: '规格', legacy: legacy.specId, receipt: variant.specId },
    { key: 'format', label: '形式', legacy: legacy.format, receipt: variant.format },
    { key: 'title', label: '标题', legacy: legacy.title, receipt: variant.title },
    { key: 'body', label: '正文', legacy: legacy.body, receipt: variant.body },
    { key: 'tags', label: '标签', legacy: legacy.tags, receipt: variant.tags },
    { key: 'media', label: '媒体次序', legacy: legacy.media.join(' > '), receipt: receiptMedia.join(' > ') },
    { key: 'cover', label: '封面', legacy: legacy.cover ?? '', receipt: coverId ?? '' },
  ].map((field) => ({ ...field, equal: field.legacy === field.receipt }));
  const ok = fields.every((field) => field.equal);
  return {
    ok,
    fields,
    note: ok
      ? '旧发布适配器用同一份输入生成的载荷，与实验交付快照逐项一致；本次只做接收端核对，没有触达任何发布接口。'
      : '旧适配器载荷与实验快照存在差异，先不要交付；展开逐项核对。',
  };
}

export function buildLegacyPayload(
  variant: LabVariant,
  files: LabReceiptFile[],
  coverId?: string,
): LabAdapterPayload {
  const media = files.map((file) => file.contentId);
  const cover = coverId ?? files[0]?.contentId;
  return {
    specId: variant.specId,
    platform: variant.platform,
    format: variant.format,
    title: variant.title,
    body: variant.body,
    tags: variant.tags,
    media,
    cover,
  };
}

export interface DeliverResult {
  project: LabProject;
  receipt: LabReceipt;
  created: boolean;
}

/**
 * 形成实验交付回执。
 *
 * 幂等键是「项目 + 规格 + 定稿修订」：同一修订反复点击只返回原回执；
 * 内容改过之后 revision 变了，需要重新定稿才能再交付。
 */
export function deliverVariant(
  project: LabProject,
  variantId: string,
  files: LabReceiptFile[],
  legacy: LabAdapterPayload,
  now = nowIso(),
): DeliverResult {
  const variant = findVariant(project, variantId);
  if (!variant) throw new Error('平台稿不存在');
  const key = receiptKey(project.id, variant.specId, variant.revision);
  // 先看这个「项目 + 规格 + 修订」是否已经有回执：已交付的稿再点一次，
  // 应该拿回原回执，而不是被判成「没定稿」。修订变了才会走到下面重新校验。
  const existing = findReceiptByKey(project, key);
  if (existing) return { project, receipt: existing, created: false };
  if (variant.status !== 'ready' || variant.finalizedRevision !== variant.revision) {
    throw new Error('这一版还没有定稿，不能交付');
  }
  const spec = SPEC_BY_ID[variant.specId];
  // 封面按交付文件的次序取第一张：图文是排序后的首图，视频是单独选的封面，
  // 单图是选中的成图。旧适配器同样以 media[0] 作封面，这样两边才能逐项核对。
  const coverId = files[0]?.contentId;
  const adapter = compareAdapterPayload(variant, legacy, files, coverId);
  const receipt: LabReceipt = {
    id: `rcpt_${hashText(key)}`,
    projectId: project.id,
    variantId: variant.id,
    specId: variant.specId,
    platform: variant.platform,
    format: variant.format,
    mode: variant.mode,
    specLabel: spec?.label ?? variant.specId,
    masterVersion: project.master.version,
    variantRevision: variant.revision,
    snapshot: {
      title: variant.title,
      body: variant.body,
      tags: variant.tags,
      files,
      coverId,
      posterText: variant.mode === 'single' ? variant.posterText : undefined,
      shots: variant.mode === 'video'
        ? variant.shots.map((shot) => ({
          spoken: shot.spoken,
          visual: shot.visual,
          assetName: shot.assets[0]?.name ?? '',
        }))
        : undefined,
    },
    deliveredAt: now,
    idempotencyKey: key,
    adapter,
    status: 'delivered',
    attempt: project.receipts.filter((item) => item.specId === variant.specId).length + 1,
  };
  return {
    project: {
      ...project,
      receipts: [receipt, ...project.receipts],
      variants: project.variants.map((item) => (
        item.id === variant.id
          ? {
            ...item,
            status: 'delivered',
            deliveredRevision: item.revision,
            lastDeliveredAt: now,
            deliveryCount: item.deliveryCount + 1,
            updatedAt: now,
          }
          : item
      )),
      updatedAt: now,
    },
    receipt,
    created: true,
  };
}

export function receiptsOf(project: LabProject): LabReceipt[] {
  return [...project.receipts].sort((left, right) => right.deliveredAt.localeCompare(left.deliveredAt));
}

/* ------------------------------------------------------------------ */
/* 技能运行                                                            */
/* ------------------------------------------------------------------ */

export function createSkillRun(input: {
  actionKey: string;
  actionLabel: string;
  skill: string;
  tier: LabSkillTier;
  target: LabSkillTarget;
  inputRevision: string;
  inputSummary: string;
  retryOf?: string;
  attempt?: number;
}, now = nowIso()): LabSkillRun {
  return {
    id: makeId('run'),
    actionKey: input.actionKey,
    actionLabel: input.actionLabel,
    skill: input.skill,
    tier: input.tier,
    target: input.target,
    inputRevision: input.inputRevision,
    inputSummary: input.inputSummary,
    status: 'running',
    startedAt: now,
    retryOf: input.retryOf,
    attempt: input.attempt ?? 1,
  };
}

export function finishSkillRun(project: LabProject, runId: string, candidate: LabSkillCandidate, now = nowIso()): LabProject {
  return {
    ...project,
    skillRuns: project.skillRuns.map((run) => (
      run.id === runId
        ? { ...run, status: 'done', candidate, finishedAt: now }
        : run
    )),
    updatedAt: now,
  };
}

export function failSkillRun(project: LabProject, runId: string, error: string, now = nowIso()): LabProject {
  return {
    ...project,
    skillRuns: project.skillRuns.map((run) => (
      run.id === runId ? { ...run, status: 'failed', error, finishedAt: now } : run
    )),
    updatedAt: now,
  };
}

export function interruptRunningSkills(project: LabProject, maxAgeMs = 15000, now: Date = new Date()): LabProject {
  const nowMs = now.getTime();
  let changed = false;
  const skillRuns = project.skillRuns.map((run) => {
    if (run.status !== 'running') return run;
    const started = Date.parse(run.startedAt);
    if (Number.isFinite(started) && nowMs - started < maxAgeMs) return run;
    changed = true;
    return {
      ...run,
      status: 'interrupted' as LabSkillStatus,
      error: '运行在页面刷新或关闭时中断；没有生成结果，可以重试。',
      finishedAt: nowIso(now),
    };
  });
  return changed ? { ...project, skillRuns, updatedAt: nowIso(now) } : project;
}

/** 取消运行：没有结果、不冒充成功；保留错误说明与重试入口。 */
export function cancelSkillRun(project: LabProject, runId: string, now = nowIso()): LabProject {
  return {
    ...project,
    skillRuns: project.skillRuns.map((run) => (
      run.id === runId && run.status === 'running'
        ? {
          ...run,
          status: 'failed',
          candidate: undefined,
          error: '你取消了这次运行；没有生成结果，可以重试。',
          finishedAt: now,
        }
        : run
    )),
    updatedAt: now,
  };
}

export function discardSkillRun(project: LabProject, runId: string, now = nowIso()): LabProject {
  return {
    ...project,
    skillRuns: project.skillRuns.map((run) => (
      run.id === runId ? { ...run, status: 'discarded', adoptedAt: undefined } : run
    )),
    updatedAt: now,
  };
}

export function runsForTarget(project: LabProject, variantId: string | null): LabSkillRun[] {
  return project.skillRuns.filter((run) => (
    variantId ? run.target.variantId === variantId : run.target.zone === 'master'
  ));
}

/** 结果只能采用回它发起时的目标；当前碰巧打开的另一稿不允许。 */
export function canAdoptRunFor(run: LabSkillRun, projectId: string, variantId?: string): boolean {
  if (run.status !== 'done') return false;
  if (run.target.projectId !== projectId) return false;
  if (run.target.zone === 'master') return !variantId;
  return !!variantId && run.target.variantId === variantId;
}

export function adoptSkillRun(project: LabProject, runId: string, now = nowIso()): { project: LabProject; error?: string } {
  const run = project.skillRuns.find((item) => item.id === runId);
  if (!run) return { project, error: '技能结果不存在' };
  if (run.status !== 'done' || !run.candidate) return { project, error: '这次运行没有可采用的候选结果' };
  if (run.target.zone === 'master') {
    const copy = run.candidate.copy;
    if (!copy) return { project, error: '候选里没有文稿内容' };
    return {
      project: {
        ...project,
        master: {
          ...project.master,
          draft: {
            ...project.master.draft,
            title: copy.title,
            body: copy.body,
            tags: copy.tags,
          },
          updatedAt: now,
        },
        skillRuns: project.skillRuns.map((item) => (
          item.id === runId ? { ...item, status: 'adopted', adoptedAt: now } : item
        )),
        updatedAt: now,
      },
    };
  }
  const variant = findVariant(project, run.target.variantId ?? '');
  if (!variant) return { project, error: '发起结果的那一版已经被删除，结果不能再采用；请回到原目标核对' };
  if (run.target.shotId) {
    const shots = run.candidate.shots ?? [];
    if (run.target.zone === 'visual' && run.candidate.assets?.length) {
      const next = patchVariant(project, variant.id, {
        shots: variant.shots.map((shot) => (
          shot.id === run.target.shotId
            ? { ...shot, assets: [...shot.assets, ...run.candidate!.assets!] }
            : shot
        )),
      }, now);
      return { project: markAdopted(next, runId, now) };
    }
    if (!shots.length) return { project, error: '候选里没有镜头内容' };
    const next = patchVariant(project, variant.id, {
      shots: variant.shots.map((shot) => (
        shot.id === run.target.shotId
          ? { ...shot, spoken: shots[0]?.spoken ?? shot.spoken, visual: shots[0]?.visual ?? shot.visual }
          : shot
      )),
    }, now);
    return { project: markAdopted(next, runId, now) };
  }
  if (run.target.zone === 'shots') {
    if (!run.candidate.shots?.length) return { project, error: '候选里没有镜头内容' };
    const next = patchVariant(project, variant.id, {
      shots: run.candidate.shots.map((shot) => ({
        id: makeId('shot'),
        spoken: shot.spoken,
        visual: shot.visual,
        assets: [],
      })),
    }, now);
    return { project: markAdopted(next, runId, now) };
  }
  if (run.target.zone === 'visual') {
    const assets = run.candidate.assets ?? [];
    if (!assets.length) return { project, error: '候选里没有图片' };
    const next = variant.mode === 'single'
      ? patchVariant(project, variant.id, {
        posterCandidates: [...variant.posterCandidates, ...assets.filter((asset) => !variant.posterCandidates.some((item) => item.id === asset.id))],
      }, now)
      : patchVariant(project, variant.id, {
        media: [...variant.media, ...assets.filter((asset) => !variant.media.some((item) => item.id === asset.id))],
      }, now);
    return { project: markAdopted(next, runId, now) };
  }
  const copy = run.candidate.copy;
  if (!copy) return { project, error: '候选里没有文稿内容' };
  const next = patchVariant(project, variant.id, {
    title: copy.title,
    body: copy.body,
    tags: copy.tags,
  }, now);
  return { project: markAdopted(next, runId, now) };
}

function markAdopted(project: LabProject, runId: string, now: string): LabProject {
  return {
    ...project,
    skillRuns: project.skillRuns.map((run) => (
      run.id === runId ? { ...run, status: 'adopted', adoptedAt: now } : run
    )),
    updatedAt: now,
  };
}

export function runInputStale(project: LabProject, run: LabSkillRun): boolean {
  if (run.status !== 'done') return false;
  if (run.target.zone === 'master') return masterInputRevision(project) !== run.inputRevision;
  const variant = findVariant(project, run.target.variantId ?? '');
  return !variant || variantInputRevision(variant) !== run.inputRevision;
}

/* ------------------------------------------------------------------ */
/* v1 旧实验草稿迁移                                                    */
/* ------------------------------------------------------------------ */

export interface V1Draft {
  id: string;
  kind: string;
  title: string;
  brief: string;
  body: string;
  visuals: string[];
}

export interface V1ParseResult {
  drafts: V1Draft[];
  error?: string;
}

export function parseV1Drafts(raw: string | null): V1ParseResult {
  if (!raw || !raw.trim()) return { drafts: [] };
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return { drafts: [], error: '旧实验草稿不是合法 JSON，原值未改动。' };
  }
  if (!Array.isArray(value)) return { drafts: [], error: '旧实验草稿不是数组，原值未改动。' };
  const drafts: V1Draft[] = [];
  for (const item of value) {
    if (!isObject(item)) continue;
    if (typeof item.id !== 'string' || typeof item.title !== 'string' || typeof item.body !== 'string') continue;
    if (typeof item.kind !== 'string' || !Array.isArray(item.visuals)) continue;
    drafts.push({
      id: item.id,
      kind: item.kind,
      title: item.title,
      brief: asString(item.brief),
      body: item.body,
      visuals: item.visuals.filter((visual): visual is string => typeof visual === 'string'),
    });
  }
  return { drafts };
}

export interface V1MigrationResult {
  state: LabState;
  imported: number;
  skipped: number;
}

/**
 * 把 v1 草稿惰性导入新库。逐条保留 id/kind/title/brief/body/visuals；
 * 类型（图文/视频/单图）不能推断平台，因此导入后显示「待选平台」。
 * 旧键由调用方保留，不在这里删除。
 */
export function migrateV1Drafts(state: LabState, drafts: V1Draft[], now = nowIso()): V1MigrationResult {
  let next = state;
  let imported = 0;
  let skipped = 0;
  const already = new Set(state.v1Imported);
  for (const draft of drafts) {
    if (already.has(draft.id) || state.projects.some((project) => project.legacy?.v1Id === draft.id)) {
      skipped += 1;
      if (!already.has(draft.id)) {
        next = { ...next, v1Imported: [...next.v1Imported, draft.id] };
        already.add(draft.id);
      }
      continue;
    }
    const project = projectFromPlan({
      topicId: `v1:${draft.id}`,
      name: draft.title.trim() || '未命名旧稿',
      title: draft.title,
      summary: draft.brief,
      origin: 'v1',
      upstream: 'none',
      targetSpecs: [],
      note: '旧实验草稿（v1）：类型未知平台，请先选择平台与形式再制作。',
    }, now);
    project.id = `proj_v1_${hashText(draft.id)}`;
    project.master = {
      draft: {
        title: draft.title,
        body: draft.body,
        tags: '',
        references: [],
        visualNotes: draft.visuals.filter((visual) => visual.trim()),
      },
      confirmed: null,
      version: 0,
      updatedAt: now,
    };
    project.legacy = { v1Id: draft.id, kind: draft.kind, visuals: draft.visuals, importedAt: now };
    project.source.degraded = [
      '旧稿只保存了「图文 / 视频 / 单图」类型，无法推断平台，导入后需要手动选择平台与形式。',
      '旧稿的视觉条目是说明文字，不是素材文件；已原样保留为「视觉说明」。',
    ];
    next = {
      ...next,
      projects: [project, ...next.projects],
      v1Imported: [...next.v1Imported, draft.id],
      updatedAt: now,
    };
    already.add(draft.id);
    imported += 1;
  }
  return { state: next, imported, skipped };
}

/* ------------------------------------------------------------------ */
/* 只读导入正式稿件                                                     */
/* ------------------------------------------------------------------ */

function libraryAssetFromPath(path: string): LabAssetRef {
  const name = path.split('/').pop() || path;
  return {
    id: `lib_${hashText(path)}`,
    kind: 'library',
    name,
    mediaKind: /\.(mp4|mov|webm)$/i.test(path) ? 'video' : 'image',
    sourceLabel: '正式稿件副本 · 只读引用',
    path,
    mtime: 0,
  };
}

export function projectFromContent(doc: {
  id: string;
  title: string;
  body: string;
  tags: string;
  master?: { title: string; body: string; tags: string; version: number };
  variants?: {
    specId: string; platform: string; format: ContentFormat;
    title: string; body: string; tags: string; status: string;
    media?: string[];
    needsReview?: boolean;
    orphanedByLegacy?: boolean;
    bodyUpdatedExternally?: boolean;
  }[];
  revision: number;
  overrides?: Record<string, string>;
  removedVariants?: unknown[];
  publications?: unknown[];
  missing_media?: string[];
}, now = nowIso()): LabProject {
  const base = projectFromPlan({
    topicId: `content:${doc.id}`,
    name: `${doc.title || '未命名稿件'}（只读副本）`,
    title: doc.title,
    summary: `从正式内容库只读导入的副本，原稿 ${doc.id}。实验里的修改不会写回。`,
    origin: 'imported',
    upstream: 'none',
    targetSpecs: [],
  }, now);
  base.id = `proj_copy_${hashText(doc.id)}`;
  const master = doc.master;
  base.master = {
    draft: {
      title: master?.title ?? doc.title,
      body: master?.body ?? doc.body,
      tags: master?.tags ?? doc.tags,
      references: [],
      visualNotes: [],
    },
    confirmed: null,
    version: 0,
    updatedAt: now,
  };
  const importedVariants: LabVariant[] = [];
  for (const variant of doc.variants ?? []) {
    const spec = SPEC_BY_ID[variant.specId];
    if (!spec) continue;
    const item = plannedVariant(spec, defaultModeForSpec(spec), now);
    const assets = (variant.media ?? []).filter((path) => typeof path === 'string' && path.trim()).map(libraryAssetFromPath);
    const images = assets.filter((asset) => asset.mediaKind === 'image');
    const videos = assets.filter((asset) => asset.mediaKind === 'video');
    const uncertain = variant.needsReview === true || variant.orphanedByLegacy === true || variant.bodyUpdatedExternally === true;
    const notes: string[] = [];
    if (variant.needsReview) notes.push('原稿标记待复核');
    if (variant.orphanedByLegacy) notes.push('原稿标记为孤岛规格');
    if (variant.bodyUpdatedExternally) notes.push('原稿正文曾被外部更新');
    const mode = defaultModeForSpec(spec);
    importedVariants.push({
      ...item,
      mode,
      title: variant.title,
      body: variant.body,
      tags: variant.tags,
      media: mode === 'graphic' ? images : [],
      cover: mode === 'video' ? images[0] ?? null : null,
      finalCut: mode === 'video' ? videos[0] ?? null : null,
      posterCandidates: mode === 'single' ? images : [],
      posterSelected: null,
      status: 'draft',
      basedOn: 0,
      needsReview: uncertain,
      reviewNote: notes.join('；'),
      legacyKind: variant.status,
    });
  }
  base.variants = importedVariants;
  base.importedFrom = {
    contentId: doc.id,
    title: doc.title,
    revision: doc.revision,
    at: now,
    removedVariants: doc.removedVariants?.length ?? 0,
    publications: doc.publications?.length ?? 0,
    missingMedia: doc.missing_media ?? [],
    legacyOverrides: doc.overrides ?? {},
  };
  base.source.degraded = [
    '媒体只做只读引用（正式文件路径），没有复制到实验文件区；原稿缺文件会在素材上标红。',
    '正式稿件的发布记录、定时任务和账号不导入。',
    '已移除的平台稿、历史发布和 legacy overrides 只记录数量，不导入详情；替换前需逐项映射。',
  ];
  return base;
}

/* ------------------------------------------------------------------ */
/* 其它纯工具                                                          */
/* ------------------------------------------------------------------ */

export function specOptions(): PlatformSpec[] {
  return PLATFORM_SPECS;
}

export function receiptFileId(prefix: string, contentId: string): string {
  return `${prefix}_${hashText(contentId)}`;
}

export function isCopyImport(project: LabProject): boolean {
  return project.source.origin === 'imported';
}

/* ------------------------------------------------------------------ */
/* 地址栏：项目/版本可深链、可前进后退                                   */
/* ------------------------------------------------------------------ */

export interface StudioRoute {
  projectId: string;
  tab?: LabTab;
  variantId: string;
}

/**
 * 解析 `#/studioLab`、`#/studioLab/<projectId>`、
 * `#/studioLab/<projectId>/master`、`#/studioLab/<projectId>/variants/<variantId>`。
 *
 * 空串 = 项目列表；其余任何无法识别的形态都返回 null（调用方按列表处理），
 * 不猜路径、不把别的页面当成实验页。
 */
export function parseStudioHash(hash: string): StudioRoute | null {
  const raw = (hash || '').trim();
  if (raw === '#/studioLab' || raw === '#/studioLab/') {
    return { projectId: '', tab: undefined, variantId: '' };
  }
  const match = /^#\/studioLab\/([^/?#]+)(?:\/(master|variants)(?:\/([^/?#]+))?)?$/.exec(raw);
  if (!match) return null;
  let projectId = match[1];
  try { projectId = decodeURIComponent(projectId); } catch { /* 畸形编码按原文 */ }
  const tab = match[2] === 'master' || match[2] === 'variants' ? match[2] as LabTab : undefined;
  const variantId = tab === 'variants' && match[3] ? match[3] : '';
  return { projectId, tab, variantId };
}

/** 生成实验页地址：列表 / 项目 / 项目的某个版本。 */
export function studioHref(projectId?: string, tab?: LabTab, variantId?: string): string {
  if (!projectId) return '#/studioLab';
  const base = `#/studioLab/${encodeURIComponent(projectId)}`;
  if (!tab) return base;
  if (tab === 'variants' && variantId) return `${base}/variants/${encodeURIComponent(variantId)}`;
  return `${base}/${tab}`;
}

export function tabTitle(project: LabProject, tab: LabTab): string {
  return tab === 'master' ? '母稿' : `平台版本${project.variants.length ? ` · ${project.variants.length}` : ''}`;
}
