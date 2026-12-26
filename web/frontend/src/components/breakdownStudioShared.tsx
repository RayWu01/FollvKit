/* oxlint-disable react/only-export-components -- 本文件同时提供格式化/排序等纯函数与小型展示组件，
   拆成两个文件会让十几个调用点的 import 变复杂；这里显式关闭 Fast Refresh 提示。 */
import type { ReactNode } from 'react';
import styles from './BreakdownStudio.module.css';
import type { StudioFinding, StudioMaterial } from '../lib/breakdownStudioApi';

/** 把空格分隔的类名映射到 CSS Module；未命中的 token 原样保留（用于全局 .btn/.field）。 */
export const cx = (...tokens: unknown[]) =>
  tokens.filter(Boolean).flatMap((t) => String(t).split(/\s+/)).filter(Boolean)
    .map((t) => (styles as Record<string, string>)[t] ?? t).join(' ');

export const DIMENSION_LABELS: Record<string, string> = {
  title: '标题',
  cover: '封面',
  hook: '开头钩子',
  structure: '内容结构',
  visual: '视觉与镜头',
  style: '表达风格',
  needs: '用户需求',
  emotion: '情绪设计',
  interaction: '互动机制',
  performance: '数据表现',
  comments: '评论区',
  dialogue: '读者追问与作者回应',
  spread: '传播假设',
  template: '模板提炼',
  persona_fit: '账号适配',
  topics: '选题衍生',
};

export const DIMENSION_ORDER = [
  'title', 'cover', 'hook', 'structure', 'visual', 'style', 'needs', 'emotion',
  'interaction', 'performance', 'comments', 'dialogue', 'spread', 'template', 'persona_fit', 'topics',
];

export const DIMENSION_REQUIREMENTS: Record<string, string> = {
  title: '标题',
  cover: '封面',
  hook: '正文或视频开头/转写',
  structure: '正文、完整图组文字或转写',
  visual: '图组或视频',
  style: '正文、转写或音频',
  needs: '正文或评论',
  emotion: '正文、图片或视频',
  interaction: '正文或评论',
  performance: '带时间和口径的指标',
  comments: '评论样本',
  dialogue: '评论样本和可见回复',
  spread: '指标 + 内容证据',
  template: '标题、正文或转写',
  persona_fit: '画像 + 标题/正文',
  topics: '至少一条可追溯发现',
};

export const FINDING_KIND: Record<string, { label: string; cls: string; hint: string }> = {
  fact: { label: '事实', cls: 'kindFact', hint: '材料里能直接核对的内容' },
  interpretation: { label: '分析判断', cls: 'kindJudgement', hint: '基于材料的解释，不是原文' },
  hypothesis: { label: '待验证假设（局限）', cls: 'kindHypothesis', hint: '已降级为局限说明，需要补材料或数据验证' },
  method: { label: '可复用方法', cls: 'kindMethod', hint: '可迁移的写法/步骤' },
};

export const TARGET_LABELS: Record<string, string> = {
  ideas: '选题库（真实写入）',
  watchlist: '对标账号（待转存）',
  media: '媒体库（待转存）',
  review_notes: '复盘笔记（待转存）',
};

export const FORM_LABELS: Record<string, string> = {
  any: '不限形式',
  graphic: '图文',
  video: '视频',
  text: '纯文字',
};

export function fmtTime(ts?: number): string {
  if (!ts) return '—';
  const d = new Date(ts * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function fmtDateTime(ts?: number): string {
  if (!ts) return '—';
  const d = new Date(ts * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function fmtSeconds(value?: number): string {
  if (value === undefined || value === null || Number.isNaN(value)) return '—';
  const total = Math.max(0, Math.round(value));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function dimensionLabel(id: string): string {
  return DIMENSION_LABELS[id] || id;
}

export function KindBadge({ kind }: { kind: string }) {
  const item = FINDING_KIND[kind] || FINDING_KIND.fact;
  return <span className={cx('findingKind', item.cls)} title={item.hint}>{item.label}</span>;
}

export function StatusDot({ status }: { status: string }) {
  return <span className={cx('statusDot', `status-${status}`)} aria-hidden="true" />;
}

export function MaterialStatus({ material }: { material: StudioMaterial }) {
  return (
    <span className={cx('materialStatus', `mstatus-${material.status}`)}>
      {material.statusLabel || material.status}
    </span>
  );
}

export function materialOf(materials: StudioMaterial[], kind: string): StudioMaterial | undefined {
  return materials.find((m) => m.kind === kind && !m.excluded);
}

export function materialsOf(materials: StudioMaterial[], kind: string): StudioMaterial[] {
  return materials.filter((m) => m.kind === kind && !m.excluded);
}

export function findMaterial(materials: StudioMaterial[], id: string): StudioMaterial | undefined {
  return materials.find((m) => m.id === id);
}

/** 把证据摘录渲染成 <mark>，用于左侧原文定位。 */
export function HighlightText({ text, quotes, className }: {
  text: string; quotes: string[]; className?: string;
}) {
  if (!text) return <p className={cx('mutedText')}>（空）</p>;
  const ranges: { start: number; end: number }[] = [];
  quotes.filter(Boolean).forEach((quote) => {
    let from = 0;
    while (quote && from < text.length) {
      const index = text.indexOf(quote, from);
      if (index < 0) break;
      ranges.push({ start: index, end: index + quote.length });
      from = index + Math.max(1, quote.length);
    }
  });
  ranges.sort((a, b) => a.start - b.start);
  const merged: { start: number; end: number }[] = [];
  ranges.forEach((range) => {
    const last = merged[merged.length - 1];
    if (last && range.start <= last.end) last.end = Math.max(last.end, range.end);
    else merged.push({ ...range });
  });
  const nodes: ReactNode[] = [];
  let cursor = 0;
  merged.forEach((range, index) => {
    if (range.start > cursor) nodes.push(text.slice(cursor, range.start));
    nodes.push(<mark key={`m-${index}`} className={cx('evidenceMark')}>{text.slice(range.start, range.end)}</mark>);
    cursor = range.end;
  });
  if (cursor < text.length) nodes.push(text.slice(cursor));
  return <div className={cx('materialText', className)}>{nodes}</div>;
}

export function findingEvidenceQuotes(finding: StudioFinding): string[] {
  return (finding.evidence || []).map((ev) => ev.quote).filter(Boolean);
}

export function downloadText(filename: string, text: string, type = 'text/markdown;charset=utf-8') {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function statusTone(status: string): string {
  if (['done', 'success', 'delivered', 'available', 'complete'].includes(status)) return 'ok';
  if (['failed', 'blocked', 'restricted', 'unavailable'].includes(status)) return 'danger';
  if (['running', 'queued', 'partial', 'pending', 'pending_transfer', 'pending_confirm'].includes(status)) return 'warn';
  return 'neutral';
}

export function evidenceLocatorLabel(ev: StudioFinding['evidence'][number]): string {
  const loc = ev.locator || {};
  if (loc.imageIndex !== undefined) return `第 ${Number(loc.imageIndex) + 1} 张图`;
  if (loc.timecode !== undefined) return `${Number(loc.timecode).toFixed(1)}s`;
  if (loc.commentId) return `评论 ${loc.commentId}`;
  if (loc.metric) return `指标 ${loc.metric}`;
  if (ev.kind === 'persona') return '画像字段';
  return `${ev.kind === 'title' ? '标题' : ev.kind === 'body' ? '正文' : '材料'} #${ev.start + 1}`;
}

export function runStatusLabel(status: string): string {
  const map: Record<string, string> = {
    queued: '排队中',
    running: '分析中',
    success: '已完成',
    partial: '部分成功',
    failed: '执行失败',
    cancelled: '已取消',
    interrupted: '已中断',
  };
  return map[status] || status;
}

export function itemStatusLabel(status: string): string {
  const map: Record<string, string> = {
    queued: '排队中',
    running: '分析中',
    done: '完成',
    failed: '失败',
    blocked: '缺材料',
    cancelled: '已取消',
    skipped: '跳过',
  };
  return map[status] || status;
}

export const metricNames: Record<string, string> = { likes: '点赞', collects: '收藏', comments: '评论', views: '阅读', shares: '分享', followers: '粉丝' };
