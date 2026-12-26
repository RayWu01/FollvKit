import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';

/**
 * 技能三段流程的核心逻辑。
 *
 * 背景：点「生成封面海报」后弹窗里看不到图，且「应用/放弃」语义含糊——
 * 用户不知道放弃会不会删掉图片。重构后拆成「先确认指令、再跑、结果可看图，
 * 应用与否只决定是否进入这一版」。
 *
 * 这里固定三件事：指令必须可展示、缺失字段必须回退旧值、应用计划必须区分
 * 「文案要不要写」与「图片要不要勾」。
 */

const require = createRequire(new URL('../../web/frontend/package.json', import.meta.url));
const ts = require('typescript');

const source = readFileSync(new URL('../../web/frontend/src/lib/skillRun.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const exports = {};
runInNewContext(outputText, { exports });
const { buildSkillPrompt, normalizeSkillResult, copyChanged, planSkillApply } = exports;

const plain = (value) => JSON.parse(JSON.stringify(value));

const COPY_ACTION = {
  key: 'rewrite', label: '重写这一版', skill: 'xhs-note-creator', summary: '按平台口吻重写标题、正文和话题',
  zone: 'copy', touches: ['标题', '正文', '标签'],
};
const VISUAL_ACTION = {
  key: 'poster', label: '生成封面海报', skill: 'poster-hero', summary: '生成一张竖版封面海报，写进素材池',
  zone: 'visual', touches: ['素材池'],
};
const QUALITY_ACTION = {
  key: 'quality', label: '质量检查', skill: 'quality-check', summary: '只读检查',
  zone: 'quality', touches: ['只读'],
};

const BEFORE = { title: '旧标题', body: '旧正文', tags: 'a,b' };

function promptFor(action, extra = {}) {
  return buildSkillPrompt({
    action, platform: '小红书', titleLimit: 20, bodyLimit: 1000,
    before: BEFORE, contentId: 'content-abc', ...extra,
  });
}

test('文案类指令包含平台限制与当前内容，且不含素材目录要求', () => {
  const { prompt, targetDir, goal } = promptFor(COPY_ACTION);
  assert.match(goal, /重写这一版/);
  assert.match(prompt, /小红书/);
  assert.match(prompt, /标题不超过 20 字/);
  assert.match(prompt, /当前标题：旧标题/);
  assert.doesNotMatch(prompt, /assets\//, '文案类不该要求写素材目录');
  assert.equal(targetDir, null, '文案类没有产物目录');
});

test('视觉类指令写死本篇素材目录，避免产物散落到别的稿', () => {
  const { prompt, targetDir } = promptFor(VISUAL_ACTION);
  assert.equal(targetDir, 'content-abc/assets/');
  assert.match(prompt, /outputs\/content-abc\/assets\//);
  assert.match(prompt, /不要带 outputs\/ 前缀/);
  assert.match(prompt, /media 只放最终成品/, '应提醒排除 html/md 源文件');
});

test('只读类指令明确要求不要改写稿件', () => {
  const { prompt } = promptFor(QUALITY_ACTION);
  assert.match(prompt, /不要改写稿件/);
  assert.match(prompt, /notes/, '应要求返回问题列表');
});

test('标题上限为 null 时显示「不限」而不是 null', () => {
  const { prompt } = promptFor(COPY_ACTION, { titleLimit: null });
  assert.match(prompt, /标题不超过 不限 字/);
  assert.doesNotMatch(prompt, /null/);
});

test('结果缺失字段回退旧值，不把正文清空', () => {
  const outcome = normalizeSkillResult(
    { title: '新标题' },
    BEFORE,
    { media: [], outside: [], unsupported: [] },
  );
  assert.deepEqual(plain(outcome.after), { title: '新标题', body: '旧正文', tags: 'a,b' });
});

test('结果里空字符串也回退旧值', () => {
  const outcome = normalizeSkillResult(
    { title: '   ', body: '', tags: 'x' },
    BEFORE,
    { media: [], outside: [], unsupported: [] },
  );
  assert.equal(outcome.after.title, '旧标题', '空白标题应保留旧标题');
  assert.equal(outcome.after.body, '旧正文', '空正文应保留旧正文');
  assert.equal(outcome.after.tags, 'x', '标签允许显式改');
});

test('notes 缺失时给一句兜底说明，不让弹窗空着', () => {
  const outcome = normalizeSkillResult({}, BEFORE, { media: [], outside: [], unsupported: [] });
  assert.deepEqual(plain(outcome.notes), ['技能已返回结果']);
});

test('notes 里的空串被过滤', () => {
  const outcome = normalizeSkillResult(
    { notes: ['改了标题', '  ', ''] },
    BEFORE,
    { media: [], outside: [], unsupported: [] },
  );
  assert.deepEqual(plain(outcome.notes), ['改了标题']);
});

test('文案是否真的改了——用于决定要不要展示 diff', () => {
  assert.equal(copyChanged(BEFORE, { ...BEFORE }), false);
  assert.equal(copyChanged(BEFORE, { ...BEFORE, title: '新' }), true);
  assert.equal(copyChanged(BEFORE, { ...BEFORE, tags: 'a' }), true);
});

test('应用计划：文案类写入新文案并勾选媒体', () => {
  const outcome = {
    after: { title: '新标题', body: '新正文', tags: 'a' },
    notes: [], media: ['content-abc/assets/x.png'], outside: [], unsupported: [],
  };
  const plan = planSkillApply(outcome, COPY_ACTION);
  assert.deepEqual(plain(plan.copy), { title: '新标题', body: '新正文', tags: 'a' });
  assert.deepEqual(plain(plan.mediaToSelect), ['content-abc/assets/x.png']);
});

test('应用计划：视觉类不改文案，只勾选图片', () => {
  const outcome = {
    after: BEFORE, notes: [], media: ['content-abc/assets/p.png'], outside: [], unsupported: [],
  };
  const plan = planSkillApply(outcome, VISUAL_ACTION);
  assert.equal(plan.copy, null, '视觉类绝不能动文案');
  assert.deepEqual(plain(plan.mediaToSelect), ['content-abc/assets/p.png']);
});

test('应用计划：只读类两样都不改', () => {
  const outcome = { after: BEFORE, notes: ['ok'], media: [], outside: [], unsupported: [] };
  const plan = planSkillApply(outcome, QUALITY_ACTION);
  assert.equal(plan.copy, null);
  assert.deepEqual(plain(plan.mediaToSelect), []);
});
