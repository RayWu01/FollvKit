import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';

/**
 * RI-017 前端纯逻辑回归：
 * 1. 添加 Skill 抽屉的状态文案 / 徽章映射 / 候选操作决策；
 * 2. 安装按钮决策（确认 / force / replace / builtin_conflict + rename）；
 * 3. 风险 summary 展示项、草稿名称 slug 校验与格式化；
 * 4. 共享 API 客户端遇到对象 detail 时优先展示 detail.message。
 */

const require = createRequire(new URL('../../web/frontend/package.json', import.meta.url));
const ts = require('typescript');

const read = (rel) => readFileSync(new URL(`../../web/frontend/src/${rel}`, import.meta.url), 'utf8');

function loadTs(relativePath, globals = {}) {
  const source = read(relativePath);
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  });
  const exports = {};
  const context = {
    exports,
    module: { exports },
    require: (id) => { throw new Error(`测试沙箱未提供模块：${id}`); },
    ...globals,
  };
  runInNewContext(outputText, context);
  return exports;
}

const imp = loadTs('lib/skillImport.ts');
const plain = (value) => JSON.parse(JSON.stringify(value));

test('适配度与风险等级映射为中文文案和徽章 tone，未知值安全兜底', () => {
  assert.deepEqual(
    ['high', 'medium', 'low', 'unknown'].map((level) => [imp.fitLabel(level), imp.fitTone(level)]),
    [['高', 'success'], ['中', 'progress'], ['低', 'danger'], ['未知', 'neutral']],
  );
  assert.equal(imp.fitLabel('__proto__'), '未知');
  assert.equal(imp.fitTone('constructor'), 'neutral');
  assert.equal(imp.riskLabel('high'), '高');
  assert.equal(imp.riskTone('high'), 'danger');
  assert.equal(imp.riskTone('medium'), 'draft');
  assert.equal(imp.riskTone('low'), 'success');
  assert.equal(imp.riskLabel('weird'), '未知');
  assert.equal(imp.riskTone('weird'), 'neutral');
  assert.equal(imp.recommendationTone('新增'), 'success');
  assert.equal(imp.recommendationTone('替换升级'), 'draft');
  assert.equal(imp.recommendationTone('合并'), 'progress');
  assert.equal(imp.recommendationTone('unknown'), 'neutral');
});

test('画像说明区分当前画像与未选择画像降级文案', () => {
  assert.equal(imp.fitPersonaNote('AI 博主'), '适配度将按当前画像：AI 博主 评估');
  assert.equal(imp.fitPersonaNote('  '), '未选择画像，将按通用场景评估');
  assert.equal(imp.fitPersonaNote(null), '未选择画像，将按通用场景评估');
  assert.equal(imp.fitReportPersona('AI 博主'), '画像：AI 博主');
  assert.equal(imp.fitReportPersona(''), '未选择画像，按通用场景评估');
});

test('来源徽章区分内置 / 导入 / 生成草稿 / 已安装 / 本机发现，层名安全回退', () => {
  assert.equal(imp.originLabel('builtin'), '内置');
  assert.equal(imp.originLabel('imported'), '导入');
  assert.equal(imp.originLabel('generated', true), '生成草稿');
  assert.equal(imp.originLabel('generated', false), '生成');
  assert.equal(imp.originLabel('installed'), '已安装');
  assert.equal(imp.originLabel('local'), '本机发现');
  assert.equal(imp.originLabel('__proto__'), '__proto__');
  assert.equal(imp.originTone('builtin'), 'neutral');
  assert.equal(imp.originTone('imported'), 'progress');
  assert.equal(imp.originTone('generated', true), 'draft');
  assert.equal(imp.layerLabel('discover'), '发现');
  assert.equal(imp.layerLabel('publish'), '发布');
  assert.equal(imp.layerLabel('__proto__'), '__proto__');
  assert.equal(imp.layerLabel(''), '通用');
});

test('候选决策：内置/已安装无需重复安装，本机发现继续分析，远程链接先走 URL 分析', () => {
  const builtin = imp.candidateView({ name: 'a', origin: 'builtin', layer: 'plan', installed: false });
  assert.equal(builtin.originLabel, '内置');
  assert.equal(builtin.canAnalyze, false);
  assert.match(builtin.installHint, /无需重复安装/);

  const installed = imp.candidateView({ name: 'b', origin: 'installed', layer: 'produce', installed: true });
  assert.equal(installed.originLabel, '已安装');
  assert.equal(installed.canAnalyze, false);
  assert.match(installed.installHint, /无需重复安装/);

  const local = imp.candidateView({
    name: 'c', origin: 'local', layer: 'general', source_path: '/tmp/demo-skill', installed: false,
  });
  assert.equal(local.originLabel, '本机发现');
  assert.equal(local.canAnalyze, true);
  assert.equal(local.analyzeLabel, '继续分析');
  assert.equal(local.analyzeSourceType, 'path');
  assert.equal(local.analyzeQuery, '/tmp/demo-skill');
  assert.equal(local.layerLabel, '通用');

  const remote = imp.candidateView({
    name: 'd', origin: 'local', layer: 'general', url: 'https://github.com/owner/repo', installed: false,
  });
  assert.equal(remote.canAnalyze, true);
  assert.equal(remote.analyzeLabel, '分析链接');
  assert.equal(remote.analyzeSourceType, 'url');
  assert.equal(remote.analyzeQuery, 'https://github.com/owner/repo');

  const noSource = imp.candidateView({ name: 'e', origin: 'local', layer: 'general', installed: false });
  assert.equal(noSource.canAnalyze, false);
});

test('草稿名称 slug 校验允许留空，拒绝非法字符和过长名称', () => {
  assert.deepEqual(plain(imp.validateSkillNameSlug('')), { ok: true, value: '', error: '' });
  assert.deepEqual(plain(imp.validateSkillNameSlug('  skill-demo_1.v2  ')), {
    ok: true, value: 'skill-demo_1.v2', error: '',
  });
  for (const bad of ['-leading', '.dot', 'has space', '中文名', 'a/b', 'a'.repeat(129)]) {
    const result = imp.validateSkillNameSlug(bad);
    assert.equal(result.ok, false, `${bad} 应被拒绝`);
    assert.ok(result.error.length > 0);
  }
});

test('安装决策：普通安装只传 confirm=true', () => {
  const plan = imp.buildInstallPlan({ can_install: true, force_required: false, same_name_exists: false });
  assert.equal(plan.primary.label, '确认安装');
  assert.deepEqual(JSON.parse(JSON.stringify(plan.primary.options)), { confirm: true });
  assert.equal(plan.primary.disabled, false);
  assert.equal(plan.force, null);
  assert.equal(plan.replace, null);
  assert.equal(plan.requiresRename, false);
});

test('安装决策：low 适配度提供「仍要安装」force 选项', () => {
  const plan = imp.buildInstallPlan({ force_required: true, same_name_exists: false });
  assert.equal(plan.primary.label, '确认安装');
  assert.equal(plan.force.label, '仍要安装');
  assert.deepEqual(JSON.parse(JSON.stringify(plan.force.options)), { confirm: true, force: true });
  assert.equal(plan.force.disabled, false);
  assert.match(plan.hints.force, /仍要安装/);
  assert.equal(plan.replace, null);
});

test('安装决策：同名受管技能提供「替换安装」并提示备份旧版本', () => {
  const plan = imp.buildInstallPlan({ same_name_exists: true, replace_required: true });
  assert.equal(plan.primary.label, '确认安装');
  assert.equal(plan.replace.label, '替换安装');
  assert.deepEqual(JSON.parse(JSON.stringify(plan.replace.options)), { confirm: true, replace: true });
  assert.match(plan.hints.replace, /备份/);
  assert.equal(plan.force, null);
});

test('安装决策：内置同名冲突要求填新名称 rename，非法/同名时禁用主按钮', () => {
  const info = {
    builtin_conflict: true,
    same_name_exists: true,
    target_name: 'skill-xhs-analyzer',
    message: '目标名称与内置技能同名，内置技能只读不可覆盖；请修改 SKILL.md 的 name 或使用 rename 指定新名称',
  };
  const empty = imp.buildInstallPlan(info, '');
  assert.equal(empty.requiresRename, true);
  assert.equal(empty.primary.disabled, true);
  assert.equal(empty.replace, null, '内置冲突时不应显示替换安装');
  assert.match(empty.hints.conflict, /内置技能只读不可覆盖/);
  assert.match(empty.hints.primary, /新名称/);

  const same = imp.buildInstallPlan(info, 'skill-xhs-analyzer');
  assert.equal(same.primary.disabled, true);
  assert.match(same.renameError, /不能与当前冲突的内置技能同名/);

  const bad = imp.buildInstallPlan(info, 'bad name/');
  assert.equal(bad.primary.disabled, true);
  assert.match(bad.renameError, /仅允许/);

  const ok = imp.buildInstallPlan(info, 'my-imported-skill');
  assert.equal(ok.primary.disabled, false);
  assert.equal(ok.renameError, '');
  assert.deepEqual(JSON.parse(JSON.stringify(ok.primary.options)), {
    confirm: true, rename: 'my-imported-skill',
  });
});

test('安装决策：内置冲突 + low 适配度时 force 也带 rename', () => {
  const plan = imp.buildInstallPlan({
    builtin_conflict: true,
    force_required: true,
    target_name: 'skill-xhs-analyzer',
  }, 'my-imported-skill');
  assert.equal(plan.force.label, '仍要安装');
  assert.deepEqual(JSON.parse(JSON.stringify(plan.force.options)), {
    confirm: true, force: true, rename: 'my-imported-skill',
  });
  assert.equal(plan.force.disabled, false);
});

test('风险 summary 映射出脚本/命令/网络/环境变量/依赖/提示注入/密钥与 LICENSE 状态', () => {
  const items = imp.riskSummaryItems({
    scripts: 2, exec: 3, network: 1, env: 0, deps: 1,
    promptInjection: 0, secrets: 0, has_license_file: false, license_files: [],
  });
  const byKey = Object.fromEntries(items.map((item) => [item.key, item]));
  assert.equal(byKey.scripts.value, '2');
  assert.equal(byKey.scripts.tone, 'draft');
  assert.equal(byKey.exec.value, '3');
  assert.equal(byKey.exec.tone, 'danger');
  assert.equal(byKey.network.value, '1');
  assert.equal(byKey.env.value, '0');
  assert.equal(byKey.env.tone, 'success');
  assert.equal(byKey.deps.value, '1');
  assert.equal(byKey.promptInjection.tone, 'success');
  assert.equal(byKey.secrets.tone, 'success');
  assert.equal(byKey.license.value, '未发现 LICENSE');
  assert.equal(byKey.license.tone, 'draft');

  const licensed = imp.riskSummaryItems({
    has_license_file: true, license_files: ['LICENSE', 'COPYING'],
  });
  const licenseItem = licensed.find((item) => item.key === 'license');
  assert.equal(licenseItem.value, 'LICENSE、COPYING');
  assert.equal(licenseItem.tone, 'success');
});

test('字节数、sha256 截断与重合度格式化', () => {
  assert.equal(imp.formatBytes(512), '512 B');
  assert.equal(imp.formatBytes(2048), '2.0 KB');
  assert.equal(imp.formatBytes(1536 * 1024), '1.5 MB');
  assert.equal(imp.formatBytes(null), '0 B');
  assert.equal(imp.shortSha('abcdef0123456789'), 'abcdef012345…');
  assert.equal(imp.shortSha('abc'), 'abc');
  assert.equal(imp.shortSha(null), '—');
  assert.equal(imp.formatOverlap(0.873), '87%');
  assert.equal(imp.formatOverlap(1.2), '100%');
  assert.equal(imp.formatOverlap(undefined), '0%');
  assert.equal(imp.resultKindLabel('needs_fetch_confirm'), '需要确认联网拉取');
});

test('API request 遇到对象 detail 时优先展示 detail.message 并保留 code', async () => {
  const personaSource = read('lib/personas.ts');
  const personaExports = {};
  runInNewContext(ts.transpileModule(personaSource, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { exports: personaExports });
  const apiExports = {};
  let responseDetail = null;
  runInNewContext(ts.transpileModule(read('lib/api.ts'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, {
    exports: apiExports,
    require: (name) => (name === './personas' ? personaExports : {}),
    window: { location: { pathname: '/' } },
    Error,
    fetch: async () => ({
      ok: false,
      status: 409,
      statusText: 'Conflict',
      json: async () => ({ detail: responseDetail }),
    }),
  });
  responseDetail = {
    message: '适配度评估为 low，需显式 force=true 才能安装（保留用户自主权）',
    code: 'force_required',
    force_required: true,
  };
  await assert.rejects(
    apiExports.installSkill('analysis-1', { confirm: true }),
    (error) => error instanceof apiExports.ApiError
      && error.status === 409
      && error.code === 'force_required'
      && error.message.includes('需显式 force=true')
      && !error.message.includes('[object Object]'),
  );
  responseDetail = { message: '受管技能「x」已存在，需显式 replace=true 才会替换升级', code: 'same_name_exists' };
  await assert.rejects(
    apiExports.installSkill('analysis-1', { confirm: true }),
    (error) => error instanceof apiExports.ApiError
      && error.code === 'same_name_exists'
      && error.message.includes('已存在'),
  );
});
