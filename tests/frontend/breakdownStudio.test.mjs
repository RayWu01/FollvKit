import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

/**
 * 爆款拆解（RI-021 合并后）：单一入口、证据与版本能力、两阶段与四块结论。
 * 这里做静态核对；真实交互由页面浏览器验收覆盖。
 */

const read = (rel) => readFileSync(new URL(`../../web/frontend/src/${rel}`, import.meta.url), 'utf8');

test('侧栏「发现」组只保留唯一的爆款拆解入口', () => {
  const sidebar = read('components/Sidebar.tsx');
  const breakdown = sidebar.indexOf("page: 'breakdown'");
  const studio = sidebar.indexOf("page: 'breakdownStudio'");
  assert.ok(breakdown >= 0, '「爆款拆解」入口必须存在');
  assert.equal(studio, -1, '「爆款拆解实验台」入口必须移除');
  assert.equal((sidebar.match(/label: '爆款拆解'/g) || []).length, 1, '只能有一个「爆款拆解」入口');
  assert.doesNotMatch(sidebar, /爆款拆解实验台/);
});

test('路由与持久化白名单归并到 breakdown，旧地址由 pageRoute 自动重定向', () => {
  const app = read('App.tsx');
  assert.match(app, /breakdown: true/);
  assert.match(app, /case 'breakdown'/);
  assert.match(app, /<BreakdownStudioPage/);
  assert.match(app, /isLegacyPageHash/);
  assert.match(app, /pageRouteHref/);
  assert.doesNotMatch(app, /breakdownStudio: true/);
  assert.doesNotMatch(app, /case 'breakdownStudio'/);
  assert.doesNotMatch(app, /BreakdownPage/);
  assert.ok(!app.includes('BreakdownLab'), '新页面不应沿用旧的 BreakdownLab 命名');

  const route = read('lib/pageRoute.ts');
  assert.match(route, /breakdownStudio:\s*'breakdown'/);
  assert.match(route, /['"]breakdown-lab['"]:\s*'breakdown'/);
});

test('拆解接口客户端只调用独立 /api/breakdown-studio 接口', () => {
  const api = read('lib/breakdownStudioApi.ts');
  assert.match(api, /\/api\/breakdown-studio\/works/);
  assert.match(api, /\/api\/breakdown-studio\/runs/);
  assert.match(api, /\/api\/breakdown-studio\/runs\/\$\{encodeURIComponent\(runId\)\}\/ideas/);
  assert.ok(!api.includes('/api/breakdowns/lab'), '新拆解客户端不能复用旧接口');
  for (const page of ['components/BreakdownStudioNew.tsx', 'components/BreakdownStudioArchive.tsx',
    'components/BreakdownStudioPlans.tsx']) {
    const src = read(page);
    assert.ok(!src.includes('/api/breakdowns/lab'), `${page} 不应直连旧接口`);
  }
});

test('四个 Tab 与页面骨架', () => {
  const page = read('components/BreakdownStudioPage.tsx');
  assert.match(page, /page-scroll page-canvas/);
  for (const label of ['新建拆解', '拆解档案', '历史旧版拆解', '拆解方案']) {
    assert.ok(page.includes(label), `缺少 Tab：${label}`);
  }
  assert.match(page, /role="tablist"/);
  assert.match(page, /aria-selected/);
  assert.match(page, /localStorage/);
  assert.ok(!page.includes('爆款拆解实验台'), '页面标题不应残留实验台名称');
});

test('标题-only 与补正文路径在新建页可见', () => {
  const src = read('components/BreakdownStudioNew.tsx');
  assert.match(src, /仅分析标题/);
  assert.match(src, /补充正文/);
  assert.match(src, /restricted/);
  assert.match(src, /登录\/验证页/);
  assert.match(src, /载入验收样张/);
  assert.match(src, /正文未读取到|没有可读正文/);
});

test('档案详情支持证据定位、单项重跑、版本对比、转存与导出', () => {
  const src = read('components/BreakdownStudioArchive.tsx');
  for (const token of ['focusEvidence', 'rerunStudioItem', 'compareStudioRuns',
    'exportStudioFinding', 'exportStudioReport', '原文', 'timecode', '评论', '失效引用']) {
    assert.ok(src.includes(token), `缺少能力：${token}`);
  }
  assert.match(src, /detailGrid/);
  assert.match(src, /snapshotMaterials/, '旧运行必须能看快照材料');
});

test('方案页可复制系统预设、编辑个人方案并保留版本', () => {
  const src = read('components/BreakdownStudioPlans.tsx');
  for (const token of ['duplicateStudioPlan', 'updateStudioPlan', 'saveStudioPlan',
    'archiveStudioPlan', 'getStudioPlan', '版本历史', '复制为个人方案']) {
    assert.ok(src.includes(token), `缺少能力：${token}`);
  }
});

test('阶段 A 抓取中只展示清爽加载态，完成后才展示已获取与真正缺失项', () => {
  const src = read('components/BreakdownStudioNew.tsx');
  assert.match(src, /const collecting = busy === 'collect'/);
  assert.match(src, /正在抓取材料，请稍候…/);
  assert.match(src, /ensureWork\(true\)/);
  assert.match(src, /\{collecting && \(/);
  assert.match(src, /\{work && !collecting && \(/, '抓取中不应铺开材料字段');
  assert.match(src, /抓取材料进度/);
  assert.match(src, /真正缺失/);
  assert.match(src, /已获取 \{fetchedMaterials\.length\} 项/);
  const css = read('components/BreakdownStudio.module.css');
  assert.match(css, /\.collectLoading/);
  assert.match(css, /\.spinner/);
  assert.match(css, /@keyframes spin/);
  assert.match(css, /\.progressIndeterminate/);
  assert.match(css, /@keyframes progressSlide/);
});

test('阶段 B 分析中有进度提示，完成时自动滚动结果区并显示成功提示条', () => {
  const src = read('components/BreakdownStudioNew.tsx');
  assert.match(src, /正在分析，请稍候…/);
  assert.match(src, /aria-label="分析进度"/);
  assert.match(src, /role="progressbar"/);
  assert.match(src, /runProgress/);
  assert.match(src, /分析已完成/);
  assert.match(src, /analysisDoneBanner/);
  assert.match(src, /setCompleted\(\{ runId: id, status \}\)/);
  assert.match(src, /scrollIntoView\(\{ behavior: 'smooth', block: 'start' \}\)/);
  assert.match(src, /ref=\{resultRef\}/);
  assert.match(src, /查看完整档案/);
  assert.match(src, /onViewArchive\(run\.run\.workId/);
  const css = read('components/BreakdownStudio.module.css');
  assert.match(css, /\.analysisProgress/);
  assert.match(css, /\.analysisDoneBanner/);
  assert.match(css, /\.progressFill/);
});

test('设计令牌与共享控件：不写死页宽/颜色', () => {
  const css = read('components/BreakdownStudio.module.css');
  const stripped = css.replace(/@media[^{]*\{/g, '{');
  assert.doesNotMatch(stripped, /max-width:\s*(1100|1120|1160|1180|1320|1400)px/);
  assert.doesNotMatch(css, /#(?:[0-9a-fA-F]{3}){1,2}\b/);
  assert.match(css, /@media \(max-width: 1100px\)/);
  assert.match(css, /--accent-primary/);
});
