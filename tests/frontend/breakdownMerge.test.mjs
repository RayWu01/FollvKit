import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';

/**
 * RI-021 合并重构专项回归：
 * 1) 旧路由自动重定向到唯一入口；
 * 2) 新结果结构（四块结论卡 + 折叠详细分析 + 去掉待验证假设堆砌）；
 * 3) 两阶段流程（阶段 A 脚本零 AI 抓取 + 阶段 B 确认后 AI 分析 + 无 Agent 降级提示）。
 */

const read = (rel) => readFileSync(new URL(`../../web/frontend/src/${rel}`, import.meta.url), 'utf8');
const require = createRequire(new URL('../../web/frontend/package.json', import.meta.url));
const ts = require('typescript');

function loadTs(rel) {
  const source = read(rel);
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  runInNewContext(outputText, { exports });
  return exports;
}

const shape = (value) => JSON.parse(JSON.stringify(value));

test('旧路由自动重定向到新入口并保留深链参数', () => {
  const { parsePageRoute, pageHref, pageRouteHref, isLegacyPageHash } = loadTs('lib/pageRoute.ts');
  assert.deepEqual(shape(parsePageRoute('#/breakdownStudio')), { page: 'breakdown', rest: '' });
  assert.deepEqual(shape(parsePageRoute('#/breakdownStudio/work/w1/run/r1')), {
    page: 'breakdown', rest: 'work/w1/run/r1',
  });
  assert.deepEqual(shape(parsePageRoute('#/breakdown-lab')), { page: 'breakdown', rest: '' });
  assert.equal(isLegacyPageHash('#/breakdownStudio/work/w1'), true);
  assert.equal(isLegacyPageHash('#/breakdown/work/w1'), false);
  assert.equal(pageHref('breakdown'), '#/breakdown');
  assert.equal(pageRouteHref('breakdown', 'work/w1/run/r1'), '#/breakdown/work/w1/run/r1');
  assert.deepEqual(shape(parsePageRoute('#/breakdown/work/w1')), { page: 'breakdown', rest: 'work/w1' });
});

test('阶段 B Token 粗估：本地规则 0、AI 按范围给出提示', () => {
  const { estimateAnalysisCost, formatTokenEstimate, insufficientMessage, splitFindings } = loadTs('lib/breakdownAnalysis.ts');
  const local = estimateAnalysisCost(5000, 3, 'local');
  assert.equal(local.callsModel, false);
  assert.equal(local.totalTokens, 0);
  const agent = estimateAnalysisCost(5000, 3, 'agent');
  assert.equal(agent.callsModel, true);
  assert.ok(agent.inputTokens > 0 && agent.outputTokens > 0);
  assert.equal(agent.totalTokens, agent.inputTokens + agent.outputTokens);
  // Token 预估用 K/M 约数，最多 1 位小数，整数去掉 .0
  assert.equal(formatTokenEstimate(0), '0');
  assert.equal(formatTokenEstimate(42), '<1K');
  assert.equal(formatTokenEstimate(800), '~0.8K');
  assert.equal(formatTokenEstimate(1000), '~1K');
  assert.equal(formatTokenEstimate(1040), '~1K');
  assert.equal(formatTokenEstimate(3482), '~3.5K');
  assert.equal(formatTokenEstimate(12000), '~12K');
  assert.equal(formatTokenEstimate(1000000), '~1M');
  assert.equal(formatTokenEstimate(1500000), '~1.5M');
  assert.doesNotMatch(formatTokenEstimate(3482), /,/);
  assert.doesNotMatch(formatTokenEstimate(12000), /\.0/);
  assert.match(insufficientMessage(['正文', '评论']), /材料不足，无法判断（缺：正文、评论）/);
  assert.match(insufficientMessage(['正文', '评论']), /补充/);
  const split = splitFindings([
    { kind: 'fact', text: '事实' },
    { kind: 'hypothesis', text: '假设' },
    { kind: 'method', text: '方法' },
  ]);
  assert.deepEqual(shape(split.core.map((x) => x.kind)), ['fact', 'method']);
  assert.deepEqual(shape(split.limitations.map((x) => x.kind)), ['hypothesis']);
});

test('四块结论卡：标签完整、证据可点、证据不足明确标注', () => {
  const src = read('components/ConclusionCards.tsx');
  for (const label of ['一句话结论', '爆款要素拆解', '可复刻动作', '可复用 idea']) {
    assert.ok(src.includes(label), `缺少结论卡：${label}`);
  }
  assert.match(src, /局限说明/);
  assert.match(src, /原待验证假设已降级/);
  assert.match(src, /材料不足，无法判断/);
  assert.match(src, /请补充缺失材料后再分析/);
  assert.match(src, /onExportIdea/);
  assert.match(src, /送入选题库/);
  assert.match(src, /已送入选题库/);
  assert.match(src, /whyGrid/);
  assert.match(src, /EvidenceList/);
  assert.match(src, /evidenceQuote/);
  const css = read('components/BreakdownStudio.module.css');
  assert.match(css, /\.whyGrid/);
  assert.match(css, /\.insufficientBox/);
  assert.match(css, /\.conclusionCards/);
});

test('结果页：通用结果渲染器在详细分析之上，详细维度折叠为「详细分析 / 证据池」', () => {
  const archive = read('components/BreakdownStudioArchive.tsx');
  assert.match(archive, /<BreakdownResultView/);
  assert.match(archive, /result=\{run\.result\}/);
  assert.match(archive, /详细分析 \/ 证据池/);
  assert.match(archive, /<details className=\{cx\('detailedPool'\)\}>/);
  assert.ok(archive.indexOf('<BreakdownResultView') < archive.indexOf('detailedPool'),
    '通用结果渲染器应渲染在详细分析折叠区之上');
  assert.match(archive, /splitFindings/);
  assert.match(archive, /局限说明 \/ 待验证假设/);
  assert.ok(!archive.includes('核心发现'), '结果区不应再是旧的「核心发现」堆砌');
  assert.ok(!archive.includes('pickCoreFindings'), '旧的三条核心发现选取已废弃');
  assert.match(archive, /exportStudioIdea/);
  assert.match(archive, /sectionLimitations/);
});

test('两阶段流程：阶段 A 零 AI 抓取，阶段 B 明示模型/范围/Token 后确认', () => {
  const src = read('components/BreakdownStudioNew.tsx');
  assert.match(src, /阶段 A · 脚本抓取（零 AI）/);
  assert.match(src, /阶段 B · 分析设置/);
  assert.match(src, /阶段 A 只用本地脚本/);
  assert.match(src, /不调用 AI 模型/);
  assert.match(src, /已获取材料/);
  assert.match(src, /缺失：/);
  assert.match(src, /抓取材料（零 AI）/);
  assert.match(src, /开始分析/);
  assert.match(src, /开始分析（阶段 B）/);
  assert.match(src, /确认调用模型并开始分析/);
  assert.match(src, /预计输入 \{formatTokenEstimate\(estimate\.inputTokens\)\} tokens/);
  assert.match(src, /formatTokenEstimate\(estimate\.totalTokens\)/);
  assert.doesNotMatch(src, /estimate\.(?:inputTokens|outputTokens|totalTokens)\.toLocaleString\(\)/);
  assert.match(src, /Token/);
  assert.match(src, /分析范围/);
  assert.match(src, /当前没有可用的 Agent 运行时/);
  assert.match(src, /降级/);
  assert.match(src, /改用本地规则/);
  assert.match(src, /authorizeExternal: engine === 'agent'/);
  assert.match(src, /single|rerunStudioItem|重新分析/);
  // 阶段 A 的 collect 处理函数不能创建分析运行；createStudioRun 只在确认后的 startAnalysis 中调用
  const collectBody = src.slice(src.indexOf('const handleCollect'), src.indexOf('const handleSample'));
  assert.ok(!collectBody.includes('createStudioRun'), '阶段 A 抓取不得自动启动阶段 B 分析');
  const startBody = src.slice(src.indexOf('const startAnalysis'), src.indexOf('const handleCancel'));
  assert.ok(startBody.includes('createStudioRun'), '阶段 B 确认后才调用分析接口');
  // 无 Agent 时前端读取能力并显式降级
  assert.match(src, /res\.engine\.agent\.available \? 'agent' : 'local'/);
});

test('单维度重跑/重新分析保留，AI 重跑也提示 Token 与不可用原因', () => {
  const archive = read('components/BreakdownStudioArchive.tsx');
  assert.match(archive, /rerunStudioItem/);
  assert.match(archive, /重新分析本项/);
  assert.match(archive, /会再次调用模型/);
  assert.match(archive, /Token 消耗/);
  const fresh = read('components/BreakdownStudioNew.tsx');
  assert.match(fresh, /单维度失败可在档案页单独重跑\/重新分析/);
  assert.match(fresh, /没有可用的 Agent 运行时，无法重跑模型分析/);
});

test('旧版拆解只读存档在新页内，且旧 API 只读兼容', () => {
  const page = read('components/BreakdownStudioPage.tsx');
  assert.match(page, /历史旧版拆解/);
  assert.match(page, /<BreakdownLegacyArchive/);
  const legacy = read('components/BreakdownLegacyArchive.tsx');
  assert.match(legacy, /历史旧版拆解 · 只读存档/);
  assert.match(legacy, /旧接口只读兼容/);
  assert.match(legacy, /不再新建或重跑旧式拆解/);
  assert.ok(!legacy.includes('createBreakdown'));
  assert.ok(!legacy.includes('retryBreakdown'));
  const api = read('lib/api.ts');
  assert.ok(!api.includes('export function createBreakdown'));
  assert.ok(!api.includes('export function retryBreakdown'));
  assert.ok(api.includes('export function saveBreakdownToIdeas'));
});
