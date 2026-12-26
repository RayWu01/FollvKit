import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

/**
 * RI-021：旧「爆款拆解」历史记录只读存档。
 * 旧 /api/breakdowns/lab 保留查看、删除、送入选题库；不再新建或重跑旧式拆解，
 * 所有新建拆解都走新「爆款拆解」流程。
 */

const read = (rel) => readFileSync(new URL(`../../web/frontend/src/${rel}`, import.meta.url), 'utf8');
const exists = (rel) => existsSync(new URL(`../../web/frontend/src/${rel}`, import.meta.url));
const ARCHIVE = 'components/BreakdownLegacyArchive.tsx';

test('旧存档只调用只读兼容接口，不提供新建/重跑', () => {
  const api = read('lib/api.ts');
  for (const fn of ['fetchBreakdowns', 'fetchBreakdown', 'deleteBreakdown', 'saveBreakdownToIdeas']) {
    assert.ok(api.includes(`export function ${fn}`), `api.ts 应保留只读接口 ${fn}`);
  }
  assert.ok(api.includes('/api/breakdowns/lab'), 'api.ts 应指向旧存档接口');
  assert.ok(!api.includes('export function createBreakdown'), '旧接口不再提供新建');
  assert.ok(!api.includes('export function retryBreakdown'), '旧接口不再提供重跑');

  const src = read(ARCHIVE);
  assert.match(src, /fetchBreakdowns/);
  assert.match(src, /fetchBreakdown/);
  assert.match(src, /deleteBreakdown/);
  assert.match(src, /saveBreakdownToIdeas/);
  assert.ok(!/\bcreateBreakdown\b/.test(src), '旧存档区不能新建旧式拆解');
  assert.ok(!/\bretryBreakdown\b/.test(src), '旧存档区不能重跑旧式拆解');
  assert.ok(!/\brunAgent\b/.test(src), '旧存档区不能直接调模型');
});

test('旧存档区明确标注「历史旧版拆解」只读，并支持查看/删除/送入选题库', () => {
  const src = read(ARCHIVE);
  assert.match(src, /历史旧版拆解/);
  assert.match(src, /只读存档/);
  assert.match(src, /不再新建或重跑旧式拆解/);
  assert.match(src, /送入选题库/);
  assert.match(src, /删除/);
  assert.match(src, /renderMarkdown/);
  assert.match(src, /detail\.recovered/);
  assert.match(src, /detail\.error/);
});

test('旧 BreakdownPage 已移除，只保留合并后的爆款拆解页', () => {
  assert.equal(exists('components/BreakdownPage.tsx'), false, '旧 BreakdownPage 应已删除');
  assert.equal(exists('components/BreakdownPage.module.css'), false, '旧 BreakdownPage 样式应已删除');
  const page = read('components/BreakdownStudioPage.tsx');
  assert.match(page, /export default function BreakdownStudioPage/);
  assert.match(page, /爆款拆解/);
  assert.match(page, /BreakdownLegacyArchive/);
});

test('侧栏与路由只有唯一的 breakdown 入口', () => {
  const sidebar = read('components/Sidebar.tsx');
  assert.ok(sidebar.includes("page: 'breakdown'"), '侧栏应有 breakdown');
  assert.ok(!sidebar.includes("page: 'breakdownStudio'"), '侧栏不应再有实验台入口');
  assert.ok(!sidebar.includes('爆款拆解实验台'), '侧栏不应再有实验台文案');
  assert.ok(!sidebar.includes('BreakdownLab'), '侧栏不应残留 BreakdownLab');

  const app = read('App.tsx');
  assert.ok(app.includes("case 'breakdown'"), 'App 应有 breakdown 路由');
  assert.ok(!app.includes("case 'breakdownStudio'"), 'App 不应再有实验台路由分支');
  assert.ok(app.includes('<BreakdownStudioPage'), 'breakdown 路由应指向合并后的 BreakdownStudioPage');
  assert.ok(!app.includes('BreakdownPage'), 'App 不应再引用旧 BreakdownPage');
  assert.ok(!app.includes('breakdownStudio: true'), '持久化白名单不应再包含 breakdownStudio');
  assert.ok(app.includes('breakdown: true'), '爆款拆解应可刷新保持');
});
