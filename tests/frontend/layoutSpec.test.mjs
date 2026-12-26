import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';

/**
 * 版式规范的回归保护（规范正文：docs/layout-spec.md）。
 *
 * 背景：整改前 13 个页面的标题左边缘落在 4 条不同的竖线上（248/264/271/281），
 * 内容宽度也从 1100 到 1320 各不相同。现在的口径只有一条：**所有页面 1360px 居中**，
 * 宽度与居中由 base.css 的 .page-canvas 统一收口。
 *
 * 这里做四件静态核对：
 * 1) 令牌是 1360 且只有一档；
 * 2) .page-canvas 的规则同时给了 width/max-width/居中；
 * 3) 页面清单里的每一页都带上了 page-canvas，且没人再用已废弃的 page-wide / page-read；
 * 4) 没有任何模块把页面宽度写死回 1100/1120/1160/1180/1320/1400。
 */

const SRC = new URL('../../web/frontend/src/', import.meta.url);
const read = (rel) => readFileSync(new URL(rel, SRC), 'utf8');

/** 页面清单：与 docs/layout-spec.md 第 10 节保持一致。 */
const PAGE_COMPONENTS = [
  'WorkbenchPage', 'DashboardPage', 'TrendsPage', 'IdeasPage', 'SeriesPage', 'CalendarPage',
  'BreakdownStudioPage', 'SkillPage', 'OutputsPage', 'AccountsPage', 'ProfilePage',
  'MediaLibraryPage', 'ContentWorkspace', 'PublishingQueuePage', 'PublishLab',
  'ReviewPage', 'UsagePage', 'WatchlistPage',
];

test('版式令牌只有一档：1360px', () => {
  const tokens = read('styles/tokens.css');
  assert.match(tokens, /--page-max:\s*1360px/, 'tokens.css 的 --page-max 应为 1360px');
  for (const name of ['--page-gutter', '--page-top', '--page-bottom']) {
    assert.match(tokens, new RegExp(`${name}\\s*:`), `tokens.css 应定义 ${name}`);
  }
  for (const retired of ['--page-max-wide', '--page-max-read']) {
    assert.doesNotMatch(tokens, new RegExp(`${retired}\\s*:`), `${retired} 已废弃，不要再加回来`);
  }

  const base = read('styles/base.css');
  const rule = base.match(/\.page-canvas\s*>\s*\*\s*\{([^}]*)\}/);
  assert.ok(rule, 'base.css 应定义 .page-canvas > *');
  assert.match(rule[1], /max-width:\s*var\(--page-max\)/, '页面宽度应取 --page-max');
  assert.match(rule[1], /margin-inline:\s*auto/, '页面内容应居中');
  assert.match(rule[1], /width:\s*100%/, 'width:100% 不能少，否则 flex 页面根会把子项压成内容宽度');
});

test('页头不自己管宽度与居中，交给 .page-canvas', () => {
  const base = read('styles/base.css');
  const block = base.match(/\.page-head\s*\{[^}]*\}/);
  assert.ok(block, 'base.css 应有 .page-head 规则');
  assert.doesNotMatch(block[0], /max-width:\s*\d/, '.page-head 不应写死宽度');
  assert.doesNotMatch(block[0], /margin:\s*0\s+auto/, '.page-head 不应自己居中，居中由 .page-canvas 统一给');

  // legacy.css 曾重复声明 .page-head 并把 margin-inline 写回 0，导致居中失效
  const legacy = read('styles/legacy.css');
  assert.doesNotMatch(legacy, /^\.page-head\s*\{/m, 'legacy.css 不应再声明 .page-head');
});

test('每个页面根都挂了 page-canvas，且没有残留的旧档位', () => {
  for (const name of PAGE_COMPONENTS) {
    const src = read(`components/${name}.tsx`);
    assert.ok(src.includes('page-canvas'), `${name}.tsx 的页面根缺少 page-canvas（见 docs/layout-spec.md）`);
    assert.doesNotMatch(src, /page-wide|page-read/, `${name}.tsx 还在用已废弃的档位类`);
  }
});

test('页面模块不再写死页宽（1100/1120/1160/1180/1320/1400）', () => {
  const dir = new URL('components/', SRC);
  const offenders = [];
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.module.css'))) {
    const css = readFileSync(new URL(file, dir), 'utf8');
    // 媒体查询里的 max-width 是断点，不是页宽：先摘掉 @media 头部再扫
    const stripped = css.replace(/@media[^{]*\{/g, '{');
    const hits = [...stripped.matchAll(/max-width:\s*(1100|1120|1160|1180|1320|1400)px/g)];
    if (hits.length) offenders.push(`${file}: ${hits.length} 处`);
  }
  assert.deepEqual(offenders, [], `这些模块把页宽写死了，应改用 --page-max / --page-max-wide：${offenders.join(', ')}`);
});
