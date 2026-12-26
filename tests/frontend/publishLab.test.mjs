import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';

/**
 * 发布工作台（实验版）第一批的纯逻辑回归。
 *
 * 重点不是「页面能渲染」，而是三条验收口径：
 * 1. 已定稿才入队；
 * 2. 发布方式只认平台稿自己的定时任务证据；
 * 3. Unix 秒只在展示边界按本地时区转一次，缺时间就显示未知。
 */

const require = createRequire(new URL('../../web/frontend/package.json', import.meta.url));
const ts = require('typescript');

const specs = [
  {
    key: 'xiaohongshu', id: 'xiaohongshu/image', platform: '小红书', format: 'image',
    label: '小红书 · 图文', officialUrl: 'https://creator.xiaohongshu.com/publish/publish',
  },
  {
    key: 'wechat-oa', id: 'wechat-oa/article', platform: '公众号', format: 'article',
    label: '公众号 · 图文', officialUrl: 'https://mp.weixin.qq.com/',
  },
];
const platformSpecs = {
  PLATFORM_SPECS: specs,
  SPEC_BY_ID: Object.fromEntries(specs.map((item) => [item.id, item])),
};

function loadTs(relativePath, dependencies = {}) {
  const source = readFileSync(new URL(`../../web/frontend/src/${relativePath}`, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  });
  const exports = {};
  const sandboxRequire = (id) => {
    if (dependencies[id]) return dependencies[id];
    if (id.includes('platform-spec')) return platformSpecs;
    throw new Error(`测试沙箱未提供模块：${id}`);
  };
  runInNewContext(outputText, { exports, module: { exports }, require: sandboxRequire });
  return exports;
}

const lab = loadTs('lib/publishLab.ts');
const sampleLab = loadTs('lib/publishLabSample.ts', { './publishLab': lab });

const localSeconds = (year, month, day, hour = 12, minute = 0) => (
  Math.floor(new Date(year, month - 1, day, hour, minute).getTime() / 1000)
);

function variant(overrides = {}) {
  return {
    specId: 'xiaohongshu/image',
    platform: 'xiaohongshu',
    format: 'image',
    title: '标题',
    body: '正文',
    tags: '',
    media: [],
    status: 'ready',
    basedOn: 1,
    ...overrides,
  };
}

function doc(id, variants, overrides = {}) {
  return {
    id,
    title: '母稿',
    body: '',
    tags: '',
    platforms: [],
    media: [],
    overrides: {},
    status: 'draft',
    revision: 1,
    updated: 0,
    master: { title: '母稿', body: '', tags: '', media: [], version: 1 },
    variants,
    publications: [],
    ...overrides,
  };
}

function schedule(overrides = {}) {
  return {
    id: 's1',
    title: '计划',
    date: '2026-12-11',
    platform: '小红书',
    time: '',
    status: 'scheduled',
    note: '',
    kind: 'content',
    ...overrides,
  };
}

const byContent = (entries, contentId) => entries.find((entry) => entry.contentId === contentId);
const plain = (value) => JSON.parse(JSON.stringify(value));

test('已定稿才入队：draft / published 不进入待发布队列', () => {
  const { queue, review } = lab.buildQueue([
    doc('a', [variant({ status: 'draft' })]),
    doc('b', [variant({ status: 'ready' })]),
    doc('c', [variant({ status: 'published' })]),
  ], []);
  assert.deepEqual(plain(queue.map((entry) => entry.contentId)), ['b']);
  assert.equal(review.length, 0);
});

test('同稿多平台：只有 ready 的规格入队，另一平台草稿不动', () => {
  const { queue } = lab.buildQueue([
    doc('multi', [
      variant({ specId: 'xiaohongshu/image', platform: 'xiaohongshu', status: 'ready' }),
      variant({ specId: 'wechat-oa/article', platform: 'wechat-oa', format: 'article', status: 'draft' }),
    ]),
  ], []);
  assert.equal(queue.length, 1);
  assert.equal(queue[0].specId, 'xiaohongshu/image');
});

test('发布方式只认平台稿自己的任务证据：自动 / 手动 / 未确认', () => {
  const at = localSeconds(2026, 12, 11, 10, 0);
  const queue = lab.buildQueue([
    doc('auto', [variant({ status: 'ready', scheduledAt: at, scheduledStatus: 'pending' })]),
    doc('manual', [variant({ status: 'ready' })]),
    doc('unknown', [variant({ status: 'ready', scheduledAt: at })]),
  ], []).queue;
  assert.equal(byContent(queue, 'auto').method, 'auto');
  assert.equal(byContent(queue, 'manual').method, 'manual');
  assert.equal(byContent(queue, 'unknown').method, 'unknown');
  assert.equal(byContent(queue, 'manual').planDate, undefined);
});

test('排序：有时间的从早到晚，未排期排在最后', () => {
  const at = localSeconds(2026, 12, 11, 10, 0);
  const plan = schedule({ id: 'p', content_id: 'manual', specId: 'xiaohongshu/image', status: 'scheduled', date: '2026-12-11', time: '' });
  const queue = lab.buildQueue([
    doc('auto', [variant({ status: 'ready', scheduledAt: at, scheduledStatus: 'pending' })]),
    doc('manual', [variant({ status: 'ready' })]),
    doc('unscheduled', [variant({ status: 'ready' })]),
  ], [plan]).queue;
  assert.deepEqual(plain(queue.map((entry) => entry.contentId)), ['manual', 'auto', 'unscheduled']);
});

test('时间列：自动任务给完整日期时分，手动未排期显示未排期、只定日期不补时刻', () => {
  const at = localSeconds(2026, 12, 11, 10, 0);
  const plan = schedule({ id: 'p', content_id: 'manual', specId: 'xiaohongshu/image', status: 'scheduled', date: '2026-12-12', time: '' });
  const queue = lab.buildQueue([
    doc('auto', [variant({ status: 'ready', scheduledAt: at, scheduledStatus: 'pending' })]),
    doc('manual', [variant({ status: 'ready' })]),
    doc('empty', [variant({ status: 'ready' })]),
  ], [plan]).queue;
  const auto = byContent(queue, 'auto');
  const manual = byContent(queue, 'manual');
  assert.equal(lab.plannedTimeText(auto), '2026-12-11 10:00');
  assert.match(lab.plannedTimeHint(auto), /Asia\/Shanghai|本地时区/);
  assert.equal(lab.plannedTimeText(manual), '2026-12-12');
  assert.match(lab.plannedTimeHint(manual), /未定具体时刻/);
  assert.equal(lab.plannedTimeText(byContent(queue, 'empty')), '未排期');
});

test('失败 / 错过 / 缺少执行时间都有明确状态，不显示假成功', () => {
  const at = localSeconds(2026, 12, 11, 10, 0);
  const failed = lab.buildQueue(
    [doc('failed', [variant({ scheduledAt: at, scheduledStatus: 'failed', scheduledMessage: '账号登录失效' })])],
    [],
  ).queue[0];
  const missed = lab.buildQueue(
    [doc('missed', [variant({ scheduledAt: at, scheduledStatus: 'missed' })])],
    [],
  ).queue[0];
  const missing = lab.buildQueue(
    [doc('missing', [variant({ scheduledStatus: 'pending' })])],
    [],
  ).queue[0];
  assert.match(failed.stateLabel, /发布失败/);
  assert.equal(failed.scheduledMessage, '账号登录失效');
  assert.match(missed.stateLabel, /错过执行/);
  assert.match(missing.stateLabel, /缺少执行时间/);
  assert.equal(lab.plannedTimeText(missing), '执行时间未知');
  assert.equal(lab.plannedTimeHint(missing), '缺少执行时间');
});

test('组合筛选取交集：方式 + 平台，且重置恢复全部', () => {
  const at = localSeconds(2026, 12, 11, 10, 0);
  const model = lab.buildLabModel([
    doc('xhs-auto', [variant({ scheduledAt: at, scheduledStatus: 'pending' })]),
    doc('wx-auto', [variant({ specId: 'wechat-oa/article', platform: 'wechat-oa', format: 'article', scheduledAt: at, scheduledStatus: 'pending' })]),
    doc('xhs-manual', [variant({ status: 'ready' })]),
  ], []);

  assert.equal(lab.filterQueue(model.queue, { method: 'auto', platform: 'wechat-oa' }).length, 1);
  assert.equal(lab.filterQueue(model.queue, { method: 'auto', platform: 'xiaohongshu' }).length, 1);
  assert.equal(lab.filterQueue(model.queue, { method: 'manual', platform: 'wechat-oa' }).length, 0);
  assert.equal(lab.filterQueue(model.queue, { method: 'all', platform: 'all' }).length, 3);

  const platforms = lab.availablePlatforms(model.queue);
  assert.deepEqual(plain(platforms.map((item) => item.value).sort()), ['wechat-oa', 'xiaohongshu']);
  assert.equal(lab.availableMethods(model.queue).some((item) => item.value === 'unknown'), false);
});

test('存在无法判定的历史数据时才出现「未确认」筛选项', () => {
  const queue = lab.buildQueue([
    doc('unknown', [variant({ status: 'ready', scheduledAt: localSeconds(2026, 12, 11, 10, 0) })]),
  ], []).queue;
  assert.equal(lab.availableMethods(queue).some((item) => item.value === 'unknown'), true);
});

test('需核对：草稿残留任务、已发布残留 pending、任务完成但稿件仍待发布', () => {
  const at = localSeconds(2026, 12, 11, 10, 0);
  const { queue, review } = lab.buildQueue([
    doc('draft-task', [variant({ status: 'draft', scheduledAt: at, scheduledStatus: 'pending' })]),
    doc('published-task', [variant({ status: 'published', scheduledAt: at, scheduledStatus: 'pending' })]),
    doc('done-ready', [variant({ status: 'ready', scheduledAt: at, scheduledStatus: 'done' })]),
  ], []);
  assert.equal(queue.length, 0);
  assert.equal(review.length, 3);
  assert.ok(review.every((entry) => entry.kind === 'review'));
  assert.match(byContent(review, 'draft-task').reviewReason, /草稿/);
  assert.match(byContent(review, 'published-task').reviewReason, /已发布/);
  assert.match(byContent(review, 'done-ready').reviewReason, /任务已完成/);
});

test('已移出队列但仍有定时任务时不悄悄消失，也不进入待发布', () => {
  const at = localSeconds(2026, 12, 11, 10, 0);
  const { queue, review } = lab.buildQueue([
    doc('excluded', [variant({ status: 'ready', excludedFromQueue: true, scheduledAt: at, scheduledStatus: 'pending' })]),
  ], []);
  assert.equal(queue.length, 0);
  assert.equal(review.length, 1);
  assert.match(review[0].reviewReason, /移出/);
});

test('周历：草稿暂定、手动计划、自动任务文字互不混用', () => {
  const at = localSeconds(2026, 12, 11, 10, 0);
  const model = lab.buildLabModel([
    doc('draft', [variant({ status: 'draft', title: '写作中的稿' })]),
    doc('manual', [variant({ status: 'ready', title: '手动稿' })]),
    doc('auto', [variant({ status: 'ready', title: '自动稿', scheduledAt: at, scheduledStatus: 'pending' })]),
  ], [
    schedule({ id: 'plan-draft', content_id: 'draft', specId: 'xiaohongshu/image', status: 'draft', date: '2026-12-11' }),
    schedule({ id: 'plan-manual', content_id: 'manual', specId: 'xiaohongshu/image', status: 'scheduled', date: '2026-12-11' }),
    schedule({ id: 'task-auto', content_id: 'auto', specId: 'xiaohongshu/image', status: 'scheduled', date: '2026-12-11', time: '10:00', source: 'schedule' }),
  ]);
  const draftPlan = model.calendar.find((entry) => entry.contentId === 'draft');
  const manualPlan = model.calendar.find((entry) => entry.contentId === 'manual');
  const autoEntry = model.calendar.find((entry) => entry.contentId === 'auto');
  assert.equal(draftPlan.stateLabel, '创作中 · 暂定');
  assert.equal(manualPlan.stateLabel, '手动计划');
  assert.equal(lab.calendarKindLabel(autoEntry), '10:00 · 自动任务');
  // 同一条自动任务的日历镜像不会重复出现
  assert.equal(model.calendar.filter((entry) => entry.contentId === 'auto').length, 1);
});

test('同名不配对：独立历史记录和同标题草稿不会互相认领', () => {
  const model = lab.buildLabModel([
    doc('draft', [variant({ status: 'draft', title: '同标题' })]),
  ], [
    schedule({ id: 'history', title: '同标题', status: 'published', platform: '小红书', date: '2026-12-05', time: '' }),
  ]);
  const published = model.calendar.filter((entry) => entry.kind === 'published');
  assert.equal(published.length, 1);
  assert.equal(published[0].title, '同标题');
  assert.equal(published[0].contentId, undefined, '不能按标题伪造稿件入口');
  assert.equal(lab.buildLabModel([], [schedule({ id: 'h2', status: 'published', date: '2026-12-05' })])
    .calendar[0].canOpenContent, false);
});

test('迟发只生成一条记录，实际日期在前、原计划保留', () => {
  const planAt = localSeconds(2026, 12, 11, 10, 0);
  const actualAt = localSeconds(2026, 12, 12, 15, 30);
  const published = doc('late', [variant({
    status: 'published', scheduledAt: planAt, scheduledStatus: 'done', title: '迟到发布',
  })], {
    publications: [{
      id: 'p1', platform: 'xiaohongshu', at: actualAt, status: 'published', specId: 'xiaohongshu/image',
      snapshot: { title: '迟到发布', body: '正文', media: [], tags: '' },
    }],
  });
  const model = lab.buildLabModel([published], [
    schedule({ id: 'old-plan', content_id: 'late', specId: 'xiaohongshu/image', status: 'published', date: '2026-12-11', time: '10:00' }),
  ]);
  const same = model.calendar.filter((entry) => entry.contentId === 'late');
  assert.equal(same.length, 1, '跨周改期/迟发不能变成两次发布');
  assert.equal(same[0].kind, 'published');
  assert.equal(same[0].actualDate, '2026-12-12');
  assert.equal(same[0].actualTime, '15:30');
  assert.equal(same[0].planDate, '2026-12-11');
  assert.equal(same[0].planTime, '10:00');
});

test('平台活动按天展开，可与其他条目区分', () => {
  const model = lab.buildLabModel([], [
    schedule({
      id: 'event', title: '冬日生活季', kind: 'event', status: 'scheduled',
      date: '2026-12-12', end_date: '2026-12-13', event_type: '平台活动',
    }),
  ]);
  assert.equal(model.calendar.length, 2);
  assert.ok(model.calendar.every((entry) => entry.kind === 'event'));
  assert.deepEqual(plain(model.calendar.map((entry) => entry.date).sort()), ['2026-12-12', '2026-12-13']);
});

test('样稿初始：A 草稿不入队，B/C/D 入队，A 保留周五暂定', () => {
  const state = sampleLab.createSampleState(new Date(2026, 11, 9, 12));
  const model = lab.buildLabModel(state.docs, state.schedule);
  assert.deepEqual(
    plain(model.queue.map((entry) => entry.contentId).sort()),
    ['sample-b', 'sample-c', 'sample-d'],
  );
  assert.equal(model.queue.some((entry) => entry.contentId === 'sample-a'), false);
  const aPlan = model.calendar.find((entry) => entry.contentId === 'sample-a');
  assert.equal(aPlan.stateLabel, '创作中 · 暂定');
  assert.equal(aPlan.date, '2026-12-11');
  assert.equal(sampleLab.samplePublishedCount(state), 1, 'E 是独立历史记录');
});

test('样稿筛选：自动 + 公众号只剩 C，自动 + 小红书零匹配', () => {
  const state = sampleLab.createSampleState(new Date(2026, 11, 9, 12));
  const model = lab.buildLabModel(state.docs, state.schedule);
  assert.equal(lab.filterQueue(model.queue, { method: 'auto', platform: 'wechat-oa' }).length, 1);
  assert.equal(lab.filterQueue(model.queue, { method: 'auto', platform: 'xiaohongshu' }).length, 0);
  assert.equal(lab.filterQueue(model.queue, { method: 'all', platform: 'all' }).length, 3);
});

test('样稿定稿：只让选中的平台稿入队一次，其他平台稿不受影响', () => {
  const state = sampleLab.createSampleState(new Date(2026, 11, 9, 12));
  const finalized = sampleLab.finalizeSampleDraft(state, sampleLab.SAMPLE_CONTENT.a, sampleLab.SAMPLE_SPECS.a);
  const model = lab.buildLabModel(finalized.docs, finalized.schedule);
  assert.equal(model.queue.filter((entry) => entry.contentId === 'sample-a').length, 1);
  assert.equal(model.queue.length, 4);
  assert.equal(sampleLab.sampleVariant(finalized, 'sample-b', 'xiaohongshu/image').status, 'ready');
  assert.equal(sampleLab.sampleVariant(finalized, 'sample-c', 'wechat-oa/article').status, 'ready');
});

test('样稿领材料不改变待发布与历史记录数', () => {
  const state = sampleLab.createSampleState(new Date(2026, 11, 9, 12));
  const claimed = sampleLab.claimSampleMaterials(state, sampleLab.SAMPLE_CONTENT.b, sampleLab.SAMPLE_SPECS.b);
  const model = lab.buildLabModel(claimed.docs, claimed.schedule);
  assert.equal(model.queue.length, 3);
  assert.equal(sampleLab.samplePublishedCount(claimed), 1);
  assert.equal(sampleLab.sampleIsClaimed(claimed, sampleLab.SAMPLE_CONTENT.b, sampleLab.SAMPLE_SPECS.b), true);
});

test('样稿确认发布幂等：连续两次只生成一条记录并出队', () => {
  const state = sampleLab.createSampleState(new Date(2026, 11, 9, 12));
  const first = sampleLab.confirmSamplePublish(
    state, sampleLab.SAMPLE_CONTENT.b, sampleLab.SAMPLE_SPECS.b, state.dates.saturday,
  );
  const second = sampleLab.confirmSamplePublish(
    first, sampleLab.SAMPLE_CONTENT.b, sampleLab.SAMPLE_SPECS.b, '2026-12-19',
  );
  const model = lab.buildLabModel(second.docs, second.schedule);
  assert.equal(model.queue.some((entry) => entry.contentId === 'sample-b'), false);
  assert.equal(sampleLab.samplePublishedCount(second), 2);
  const record = model.calendar.find((entry) => entry.contentId === 'sample-b' && entry.kind === 'published');
  assert.equal(record.date, state.dates.saturday, '第二次提交不能改掉实际日期');
  assert.equal(record.actualTime, undefined, '只选日期时不虚构具体时刻');
});

test('样稿手动计划周五、实际周六：详情同时保留计划与实际', () => {
  const state = sampleLab.createSampleState(new Date(2026, 11, 9, 12));
  const published = sampleLab.confirmSamplePublish(
    state, sampleLab.SAMPLE_CONTENT.d, sampleLab.SAMPLE_SPECS.d, state.dates.saturday,
  );
  const model = lab.buildLabModel(published.docs, published.schedule);
  const record = model.calendar.find((entry) => entry.contentId === 'sample-d' && entry.kind === 'published');
  assert.equal(record.actualDate, state.dates.saturday);
  assert.equal(record.planDate, state.dates.friday);
  assert.equal(model.calendar.filter((entry) => entry.contentId === 'sample-d' && entry.kind === 'published').length, 1);
});

test('样稿退出重置：回到初始 B/C/D 待发布与 1 条历史记录', () => {
  const state = sampleLab.createSampleState(new Date(2026, 11, 9, 12));
  const mutated = sampleLab.confirmSamplePublish(
    sampleLab.finalizeSampleDraft(state, sampleLab.SAMPLE_CONTENT.a, sampleLab.SAMPLE_SPECS.a),
    sampleLab.SAMPLE_CONTENT.b, sampleLab.SAMPLE_SPECS.b, state.dates.saturday,
  );
  const reset = sampleLab.resetSampleState(new Date(2026, 11, 9, 12));
  const mutatedModel = lab.buildLabModel(mutated.docs, mutated.schedule);
  const resetModel = lab.buildLabModel(reset.docs, reset.schedule);
  assert.equal(mutatedModel.queue.length, 3);
  assert.equal(resetModel.queue.length, 3);
  assert.equal(sampleLab.samplePublishedCount(reset), 1);
});

test('实验页源码不引用任何写接口，且保留四列与两个筛选', () => {
  const source = readFileSync(new URL('../../web/frontend/src/components/PublishLab.tsx', import.meta.url), 'utf8');
  for (const writeApi of [
    'recordContentPublication', 'saveContent', 'createContent', 'setContentSchedule',
    'publishNow', 'setPublishQueueExclusion', 'exportManualPackage', 'createSchedule',
    'updateSchedule', 'deleteSchedule', 'recordContentPublication',
  ]) {
    assert.doesNotMatch(source, new RegExp(writeApi), `实验页不应引用写接口 ${writeApi}`);
  }
  assert.match(source, /筛选发布方式/);
  assert.match(source, /筛选平台/);
  assert.match(source, /计划发布时间/);
  assert.match(source, /发布方式/);
  assert.match(source, /需核对的定时任务/);
  assert.match(source, /打开原稿件/);
  assert.match(source, /前往原发布中心/);
});
