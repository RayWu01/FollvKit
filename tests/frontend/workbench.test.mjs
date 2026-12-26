import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';

/**
 * 单人运营工作台的规则回归。
 *
 * 这里不测“页面能渲染”，只测最容易写错的三件事：
 * 1. 什么时候该发现、什么时候只需筛已有候选；
 * 2. 要发布却缺成片时，动作必须落在创作端，不能生成空的发布任务；
 * 3. 已发布记录只有在复盘周期到、且本轮未完成时才进入复盘。
 *
 * 所有用例固定本地时钟（默认 2026-12-10 13:00，Asia/Shanghai），
 * 日期按本地日历解释，不经过 UTC 零点。
 */

const require = createRequire(new URL('../../web/frontend/package.json', import.meta.url));
const ts = require('typescript');

const specs = [
  { key: 'xiaohongshu', id: 'xiaohongshu/image', platform: '小红书', format: 'image', label: '小红书 · 图文', mediaRequired: true },
  { key: 'douyin', id: 'douyin/video', platform: '抖音', format: 'video', label: '抖音 · 视频', mediaRequired: true },
  { key: 'zhihu', id: 'zhihu/article', platform: '知乎', format: 'article', label: '知乎 · 文章', mediaRequired: false },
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

const model = loadTs('lib/workbench/model.ts');
const fixtures = loadTs('lib/workbench/fixtures.ts', { './model': model });

const NOW = new Date(2026, 11, 10, 13, 0, 0); // 2026-12-10 周四 13:00 本地时间
const TODAY = '2026-12-10';
const localSec = (day, hour = 12, minute = 0) => Math.floor(new Date(`${day}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00`).getTime() / 1000);

function variant(overrides = {}) {
  return {
    specId: 'xiaohongshu/image',
    platform: 'xiaohongshu',
    format: 'image',
    title: '一篇稿子',
    body: '正文',
    tags: '',
    media: ['cover.png'],
    status: 'draft',
    basedOn: 1,
    ...overrides,
  };
}

function doc(id, title, variants, publications = [], overrides = {}) {
  return {
    id,
    title,
    body: '正文',
    tags: '',
    platforms: [...new Set(variants.map((item) => item.platform))],
    media: [],
    overrides: {},
    status: 'draft',
    revision: 2,
    updated: localSec(TODAY, 9),
    master: { title, body: '正文', tags: '', media: [], version: 1 },
    variants,
    publications,
    ...overrides,
  };
}

function publication(id, platform, specId, at, title = '一篇稿子') {
  return {
    id,
    platform,
    at,
    status: 'published',
    specId,
    format: 'image',
    snapshot: { title, body: '正文', media: [], specId },
  };
}

function schedule(id, title, date, status, overrides = {}) {
  return {
    id,
    title,
    date,
    platform: '小红书',
    time: '',
    status,
    note: '',
    kind: 'content',
    ...overrides,
  };
}

function ready(records) {
  return { records, availability: 'ready', asOf: NOW.getTime() };
}

function makeData(overrides = {}) {
  return {
    now: NOW,
    ideas: ready([]),
    contents: ready([]),
    schedule: ready([]),
    policy: ready({ mode: 'manual', automaticSubmission: false }),
    analytics: ready([{ platform: 'xiaohongshu', name: '小红书', loggedIn: true }]),
    goal: null,
    goalState: 'not_configured',
    reviewRules: null,
    reviewState: 'not_configured',
    reviewCompletions: [],
    ...overrides,
  };
}

function stageRow(view, stage) {
  return view.rows.find((row) => row.stage === stage);
}

function itemByStage(view, stage) {
  return stageRow(view, stage).items;
}

test('本地日期：跨月、跨年与 UTC 零点都不会推错一天', () => {
  assert.equal(model.dateKey(new Date(2026, 11, 10, 0, 30)), '2026-12-10');
  assert.equal(model.dateKey(new Date(2026, 11, 31, 23, 30)), '2026-12-31');
  assert.equal(model.addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(model.addDays('2026-12-01', -1), '2026-11-30');
  assert.equal(model.diffDays('2027-01-01', '2026-12-31'), 1);
  assert.equal(model.diffDays('2026-12-10', '2026-12-10'), 0);
  assert.equal(model.relativeDayLabel('2026-12-11', TODAY), '明天');
  assert.equal(model.relativeDayLabel('2026-12-14', TODAY), '周一');
  assert.equal(model.monthDayLabel('2027-01-02'), '1月2日');
});

test('今天有已定稿待发，首项去安排发布；同题视频明日缺成片留在创作行', () => {
  const house = doc('house', '看房时怎么判断房间吵不吵', [
    variant({ specId: 'xiaohongshu/image', platform: 'xiaohongshu', format: 'image', status: 'ready', title: '看房时怎么判断房间吵不吵' }),
    variant({ specId: 'douyin/video', platform: 'douyin', format: 'video', status: 'draft', title: '看房时怎么判断房间吵不吵', media: [] }),
  ]);
  const data = makeData({
    contents: ready([house]),
    schedule: ready([
      schedule('s-xhs', '看房时怎么判断房间吵不吵', TODAY, 'draft', { content_id: 'house', specId: 'xiaohongshu/image', time: '19:30' }),
      schedule('s-dy', '看房时怎么判断房间吵不吵', '2026-12-11', 'draft', { content_id: 'house', specId: 'douyin/video', time: '12:00' }),
    ]),
  });
  const view = model.buildWorkbench(data);

  assert.equal(view.current.stage, 'publish');
  assert.equal(view.current.action.kind, 'open-publish');
  assert.equal(view.current.action.contentId, 'house');
  assert.equal(view.current.action.specId, 'xiaohongshu/image');
  assert.equal(view.current.title, '《看房时怎么判断房间吵不吵》');

  const create = itemByStage(view, 'create');
  assert.equal(create.length, 1);
  assert.equal(create[0].action.kind, 'open-content');
  assert.equal(create[0].action.specId, 'douyin/video');
  assert.match(create[0].fact, /缺成片/);

  // 发布端只有“已定稿”的图文；不会为明日的视频生成空发布任务。
  assert.equal(itemByStage(view, 'publish').length, 1);
  assert.equal(itemByStage(view, 'publish')[0].action.specId, 'xiaohongshu/image');
});

test('要发布却缺成片：发布行不生成任务，首项和创作行都落在内容编辑器', () => {
  const video = doc('video', '明日的视频', [
    variant({ specId: 'douyin/video', platform: 'douyin', format: 'video', status: 'draft', title: '明日的视频', media: [] }),
  ]);
  const data = makeData({
    contents: ready([video]),
    schedule: ready([
      schedule('s-video', '明日的视频', '2026-12-11', 'draft', { content_id: 'video', specId: 'douyin/video', time: '12:00' }),
    ]),
  });
  const view = model.buildWorkbench(data);

  assert.equal(view.current.stage, 'create');
  assert.equal(view.current.action.kind, 'open-content');
  assert.equal(view.current.action.contentId, 'video');
  assert.equal(view.current.action.specId, 'douyin/video');
  assert.match(view.current.fact, /缺成片/);

  assert.equal(itemByStage(view, 'publish').length, 0);
  assert.equal(stageRow(view, 'publish').emptyText, '无到期待发');
  // 动作唯一：同一版本同一阻塞只在创作端生成一条。
  const actions = view.rows.flatMap((row) => row.items).filter((item) => item.action.contentId === 'video');
  assert.equal(actions.length, 1);
});

test('目标有缺口且候选可覆盖时去策划；候选不足才转发现', () => {
  const goal = { unit: 'platform-post', target: 3, periodStart: '2026-12-14', periodEnd: '2026-12-20', slotsPerIdea: 1 };
  const planned = doc('commute', '通勤噪音自救指南', [
    variant({ specId: 'xiaohongshu/image', platform: 'xiaohongshu', format: 'image', status: 'draft' }),
  ]);
  const candidates = [
    { id: 'a', title: '候选一', status: 'pending', note: '', source: '', source_url: '', created: 0, updated: 0, position: 0, scheduled: '', schedule_id: '' },
    { id: 'b', title: '候选二', status: 'shortlisted', note: '', source: '', source_url: '', created: 0, updated: 0, position: 0, scheduled: '', schedule_id: '' },
  ];
  const data = makeData({
    goal,
    contents: ready([planned]),
    schedule: ready([
      schedule('s-plan', '通勤噪音自救指南', '2026-12-14', 'scheduled', { content_id: 'commute', specId: 'xiaohongshu/image' }),
    ]),
    ideas: ready(candidates),
  });
  const view = model.buildWorkbench(data);

  assert.equal(view.goal.gap, 2);
  assert.equal(view.goal.sufficient, true);
  assert.equal(view.goal.planned, 1);
  assert.equal(itemByStage(view, 'discover').length, 0);
  const plan = itemByStage(view, 'plan');
  assert.equal(plan.length, 1);
  assert.equal(plan[0].action.kind, 'open-ideas');
  assert.match(plan[0].reason, /先筛已有候选/);
  assert.equal(view.current.stage, 'plan');

  // 候选消耗完：同一个缺口转成发现。
  const emptyView = model.buildWorkbench(makeData({
    goal,
    contents: ready([planned]),
    schedule: data.schedule,
    ideas: ready([]),
  }));
  assert.equal(emptyView.goal.sufficient, false);
  assert.equal(itemByStage(emptyView, 'plan').length, 0);
  const discover = itemByStage(emptyView, 'discover');
  assert.equal(discover.length, 1);
  assert.equal(discover[0].action.kind, 'open-trends');
  assert.equal(emptyView.current.stage, 'discover');
});

test('未设置候选覆盖时不硬判“够/不够”，也不冒充发现欠账', () => {
  const goal = { unit: 'platform-post', target: 3, periodStart: '2026-12-14', periodEnd: '2026-12-20' };
  const data = makeData({
    goal,
    ideas: ready([{ id: 'a', title: '候选一', status: 'pending', note: '', source: '', source_url: '', created: 0, updated: 0, position: 0, scheduled: '', schedule_id: '' }]),
  });
  const view = model.buildWorkbench(data);
  assert.equal(view.goal.gap, 3);
  assert.equal(view.goal.sufficient, null);
  assert.equal(view.goal.candidateCapacity, null);
  assert.equal(itemByStage(view, 'discover').length, 0);
  const plan = itemByStage(view, 'plan');
  assert.equal(plan.length, 1);
  assert.match(plan[0].fact, /覆盖稿位未设置/);
  assert.equal(plan[0].topEligible, false);
  assert.equal(view.current, null);
});

test('撤销目标后收起缺口判断，只保留候选事实', () => {
  const data = makeData({
    goal: null,
    ideas: ready([{ id: 'a', title: '候选一', status: 'pending', note: '', source: '', source_url: '', created: 0, updated: 0, position: 0, scheduled: '', schedule_id: '' }]),
  });
  const view = model.buildWorkbench(data);
  assert.equal(view.goal, null);
  assert.equal(itemByStage(view, 'discover').length, 0);
  assert.equal(itemByStage(view, 'plan').length, 0);
  assert.match(stageRow(view, 'discover').emptyText, /未设周目标/);
  assert.match(stageRow(view, 'plan').emptyText, /1 条待筛/);
  assert.equal(view.current, null);
});

test('已发布记录只在复盘周期到且本轮未完成时进入复盘', () => {
  const published = doc('p', '地铁上的噪音', [
    variant({ specId: 'xiaohongshu/image', platform: 'xiaohongshu', format: 'image', status: 'published' }),
  ], [publication('pub-1', 'xiaohongshu', 'xiaohongshu/image', localSec('2026-12-03', 20), '地铁上的噪音')]);
  const rules = [{ id: 'r', platform: 'xiaohongshu', periodDays: 7 }];

  // 12/03 发布，12/10 正好第 7 天到期。
  const dueView = model.buildWorkbench(makeData({
    contents: ready([published]), reviewRules: rules, reviewState: 'ready',
  }));
  assert.equal(dueView.reviewItems.length, 1);
  assert.equal(dueView.reviewItems[0].dueDate, '2026-12-10');
  assert.equal(itemByStage(dueView, 'review').length, 1);
  assert.equal(dueView.current.stage, 'review');
  assert.equal(dueView.current.action.kind, 'expand-review');

  // 还在周期内：不进复盘。
  const early = doc('early', '昨天才发', [
    variant({ specId: 'xiaohongshu/image', platform: 'xiaohongshu', format: 'image', status: 'published' }),
  ], [publication('pub-early', 'xiaohongshu', 'xiaohongshu/image', localSec('2026-12-09', 20), '昨天才发')]);
  const earlyView = model.buildWorkbench(makeData({
    contents: ready([early]), reviewRules: rules, reviewState: 'ready',
  }));
  assert.equal(earlyView.reviewItems.length, 0);
  assert.equal(itemByStage(earlyView, 'review').length, 0);

  // 第 1 轮已完成：不重复提醒；下一轮到期后再进入。
  const completedView = model.buildWorkbench(makeData({
    contents: ready([published]),
    reviewRules: rules,
    reviewState: 'ready',
    reviewCompletions: [{ publicationId: 'pub-1', contentId: 'p', specId: 'xiaohongshu/image', periodIndex: 1, completedAt: '2026-12-10' }],
  }));
  assert.equal(completedView.reviewItems.length, 0);

  const nextCycle = model.buildWorkbench(makeData({
    contents: ready([
      doc('p2', '旧作品', [
        variant({ specId: 'xiaohongshu/image', platform: 'xiaohongshu', format: 'image', status: 'published' }),
      ], [publication('pub-2', 'xiaohongshu', 'xiaohongshu/image', localSec('2026-11-20', 20), '旧作品')]),
    ]),
    reviewRules: rules,
    reviewState: 'ready',
    reviewCompletions: [{ publicationId: 'pub-2', contentId: 'p2', specId: 'xiaohongshu/image', periodIndex: 1, completedAt: '2026-11-28' }],
  }));
  assert.equal(nextCycle.reviewItems.length, 1);
  assert.equal(nextCycle.reviewItems[0].periodIndex, 2);
});

test('未设复盘规则时只报已记录的发布数，不推断今天该复盘', () => {
  const published = doc('p', '已发布作品', [
    variant({ specId: 'xiaohongshu/image', platform: 'xiaohongshu', format: 'image', status: 'published' }),
  ], [publication('pub-1', 'xiaohongshu', 'xiaohongshu/image', localSec('2026-11-01', 20), '已发布作品')]);
  const view = model.buildWorkbench(makeData({ contents: ready([published]) }));
  assert.equal(view.reviewItems.length, 0);
  assert.equal(itemByStage(view, 'review').length, 0);
  assert.match(stageRow(view, 'review').emptyText, /未设复盘规则/);
  assert.match(stageRow(view, 'review').emptyText, /1 条发布/);
});

test('同名不同 ID 不按标题拼关联：草稿仍按自己的计划日判断', () => {
  const draft = doc('draft-id', '同一个标题', [
    variant({ specId: 'xiaohongshu/image', platform: 'xiaohongshu', format: 'image', status: 'draft', title: '同一个标题' }),
  ]);
  const published = doc('published-id', '同一个标题', [
    variant({ specId: 'xiaohongshu/image', platform: 'xiaohongshu', format: 'image', status: 'published', title: '同一个标题' }),
  ], [publication('pub-old', 'xiaohongshu', 'xiaohongshu/image', localSec('2026-12-07', 20), '同一个标题')]);
  const data = makeData({
    contents: ready([draft, published]),
    schedule: ready([
      schedule('s-draft', '同一个标题', TODAY, 'draft', { content_id: 'draft-id', specId: 'xiaohongshu/image' }),
    ]),
  });
  const view = model.buildWorkbench(data);
  const create = itemByStage(view, 'create');
  assert.equal(create.length, 1);
  assert.equal(create[0].action.contentId, 'draft-id');
  // 旧发布记录不能把这篇草稿标成已发，也不能因此免掉今天的计划。
  assert.equal(view.current.stage, 'create');
  assert.equal(view.current.action.contentId, 'draft-id');
});

test('历史日历里没有关联稿件的过期待办不抢首项，也不冒充欠账', () => {
  const data = makeData({
    schedule: ready([
      schedule('s-old', '一条只有标题的旧计划', '2026-12-07', 'draft'),
    ]),
  });
  const view = model.buildWorkbench(data);
  assert.equal(view.current, null);
  assert.equal(view.days.some((day) => day.date === '2026-12-07'), false); // 七天窗口从今天起
  assert.equal(view.allClear, true);
});

test('同一内容同一天多平台合并成一行，平台和版本仍可分别操作', () => {
  const multi = doc('multi', '周末去哪儿', [
    variant({ specId: 'xiaohongshu/image', platform: 'xiaohongshu', format: 'image', status: 'ready', scheduledAt: localSec('2026-12-12', 18), scheduledStatus: 'pending' }),
    variant({ specId: 'douyin/video', platform: 'douyin', format: 'video', status: 'ready', scheduledAt: localSec('2026-12-12', 18), scheduledStatus: 'pending' }),
  ]);
  const view = model.buildWorkbench(makeData({ contents: ready([multi]) }));
  const day = view.days.find((item) => item.date === '2026-12-12');
  assert.equal(day.groups.length, 1);
  assert.match(day.groups[0].platformSummary, /小红书/);
  assert.match(day.groups[0].platformSummary, /抖音/);
  assert.equal(day.groups[0].entries.length, 2);
  assert.deepEqual([...day.groups[0].entries.map((entry) => entry.specId)], ['xiaohongshu/image', 'douyin/video']);
});

test('七天窗口左闭右开：今天和第六天在内，第七天在外', () => {
  const data = makeData({
    schedule: ready([
      schedule('s-today', '今天', TODAY, 'scheduled'),
      schedule('s-last', '第六天', '2026-12-16', 'scheduled'),
      schedule('s-out', '第七天', '2026-12-17', 'scheduled'),
    ]),
  });
  const view = model.buildWorkbench(data);
  assert.equal(view.days.length, 7);
  assert.equal(view.days[0].date, '2026-12-10');
  assert.equal(view.days[6].date, '2026-12-16');
  assert.ok(view.days[0].groups.some((group) => group.title === '今天'));
  assert.ok(view.days[6].groups.some((group) => group.title === '第六天'));
  assert.equal(view.days.some((day) => day.groups.some((group) => group.title === '第七天')), false);
});

test('近期失败任务进发布；之后发布成功则失败不再当待办', () => {
  const failed = doc('failed', '失败任务', [
    variant({
      specId: 'xiaohongshu/image', platform: 'xiaohongshu', format: 'image', status: 'ready',
      scheduledAt: localSec('2026-12-09', 20), scheduledStatus: 'failed', scheduledMessage: '账号未登录',
    }),
  ]);
  const view = model.buildWorkbench(makeData({ contents: ready([failed]) }));
  assert.equal(view.current.stage, 'publish');
  assert.match(view.current.fact, /投放失败/);
  assert.equal(view.current.action.kind, 'open-publish');

  const resolved = doc('resolved', '失败后补发', [
    variant({
      specId: 'xiaohongshu/image', platform: 'xiaohongshu', format: 'image', status: 'published',
      scheduledAt: localSec('2026-12-09', 20), scheduledStatus: 'failed', scheduledMessage: '账号未登录',
    }),
  ], [publication('pub-new', 'xiaohongshu', 'xiaohongshu/image', localSec('2026-12-10', 9), '失败后补发')]);
  const resolvedView = model.buildWorkbench(makeData({ contents: ready([resolved]) }));
  assert.equal(itemByStage(resolvedView, 'publish').length, 0);
});

test('陈年失败不霸占首页：超过 14 天的失败只保留原记录', () => {
  const old = doc('old', '很久以前失败', [
    variant({
      specId: 'xiaohongshu/image', platform: 'xiaohongshu', format: 'image', status: 'ready',
      scheduledAt: localSec('2026-11-01', 20), scheduledStatus: 'failed', scheduledMessage: '旧失败',
    }),
  ]);
  const view = model.buildWorkbench(makeData({ contents: ready([old]) }));
  assert.equal(itemByStage(view, 'publish').length, 0);
});

test('来源失败时该行明确未核实，不显示 0 或“一切完成”', () => {
  const data = makeData({
    ideas: { records: [], availability: 'unavailable', asOf: null, error: '超时' },
    contents: { records: [], availability: 'unavailable', asOf: null, error: '超时' },
    schedule: { records: [], availability: 'unavailable', asOf: null, error: '超时' },
  });
  const view = model.buildWorkbench(data);
  assert.equal(stageRow(view, 'discover').state, 'unavailable');
  assert.match(stageRow(view, 'discover').emptyText, /未核实/);
  assert.equal(stageRow(view, 'create').state, 'unavailable');
  assert.match(stageRow(view, 'create').emptyText, /未核实/);
  assert.equal(view.partial, true);
  assert.equal(view.allClear, false);
  assert.equal(view.current, null);
  assert.match(view.currentNote, /未核实/);
});

test('各来源已核实且无待办时，明确说今天没有到期事项', () => {
  const view = model.buildWorkbench(makeData());
  assert.equal(view.current, null);
  assert.equal(view.allClear, true);
  assert.equal(view.partial, false);
  assert.match(view.currentNote, /没有到期/);
  assert.equal(view.days.every((day) => day.groups.length === 0), true);
});

test('继续上次编辑只在没有到期事项时兜底，并直接打开最近草稿', () => {
  const older = doc('older', '旧草稿', [
    variant({ specId: 'xiaohongshu/image', platform: 'xiaohongshu', format: 'image', status: 'draft', title: '旧草稿' }),
  ], [], { updated: localSec('2026-12-08', 10) });
  const latest = doc('latest', '最近草稿', [
    variant({ specId: 'xiaohongshu/image', platform: 'xiaohongshu', format: 'image', status: 'draft', title: '最近草稿' }),
  ], [], { updated: localSec('2026-12-09', 18) });
  const view = model.buildWorkbench(makeData({ contents: ready([older, latest]) }));
  assert.equal(view.current.stage, 'create');
  assert.equal(view.current.tier, 5);
  assert.equal(view.current.action.contentId, 'latest');
  assert.equal(view.current.action.kind, 'open-content');
});

// ---- 隔离样本 -------------------------------------------------------------

test('目标态样本：发布、创作、复盘、储备四类事实同时存在且各自可执行', () => {
  const view = model.buildWorkbench(fixtures.loadFixture('target', NOW));
  assert.equal(view.current.stage, 'publish');
  assert.equal(view.goal.gap, 2);
  assert.equal(view.goal.sufficient, true);
  assert.equal(itemByStage(view, 'plan').length, 1);
  assert.equal(itemByStage(view, 'discover').length, 0);
  assert.equal(itemByStage(view, 'create').length, 1);
  const publish = itemByStage(view, 'publish');
  assert.equal(publish.length, 3); // 今天待发 + 周六两条已安排（只是可查任务，不抢首项）
  assert.equal(publish[0].action.kind, 'open-publish');
  assert.equal(publish.filter((item) => item.fact.includes('已安排')).every((item) => item.topEligible === false), true);
  assert.equal(view.reviewItems.length, 2);
  assert.equal(itemByStage(view, 'review').length, 1);
  const day = view.days.find((item) => item.date === '2026-12-12');
  assert.equal(day.groups.length, 1);
  assert.equal(day.groups[0].entries.length, 2);
});

test('发现样本：候选不足时首项转去热点雷达', () => {
  const view = model.buildWorkbench(fixtures.loadFixture('discover', NOW));
  assert.equal(view.current.stage, 'discover');
  assert.equal(view.current.action.kind, 'open-trends');
  assert.equal(itemByStage(view, 'plan').length, 0);
});

test('缺成片样本：发布端为空，首项落在内容编辑器', () => {
  const view = model.buildWorkbench(fixtures.loadFixture('publish-missing', NOW));
  assert.equal(view.current.stage, 'create');
  assert.equal(view.current.action.kind, 'open-content');
  assert.equal(itemByStage(view, 'publish').length, 0);
  assert.equal(stageRow(view, 'publish').emptyText, '无到期待发');
});

test('空样本：各来源已核实且没有任何待办', () => {
  const view = model.buildWorkbench(fixtures.loadFixture('empty', NOW));
  assert.equal(view.current, null);
  assert.equal(view.allClear, true);
  assert.equal(view.partial, false);
  assert.equal(view.days.every((day) => day.groups.length === 0), true);
});

test('部分来源失败样本：已确认的发布仍显示，但明确标出未核实范围', () => {
  const view = model.buildWorkbench(fixtures.loadFixture('partial', NOW));
  assert.equal(view.partial, true);
  assert.equal(view.current.stage, 'publish');
  assert.ok(view.failedSources.includes('ideas'));
  assert.equal(stageRow(view, 'discover').state, 'unavailable');
  assert.match(view.currentNote, /部分来源未核实/);
});

test('样本只从 URL 显式打开，生产路径不会自动展开', () => {
  const sources = readFileSync(new URL('../../web/frontend/src/lib/workbench/sources.ts', import.meta.url), 'utf8');
  assert.match(sources, /new URLSearchParams\(window\.location\.search\)\.get\('workbench'\)/);
  assert.match(sources, /FIXTURE_NAMES as readonly string\[\]\)\.includes\(value\)/);
  assert.match(sources, /if \(fixture\) return loadFixture\(fixture, now\);/);
  assert.match(sources, /goal: null,\n      goalState: 'not_configured',\n      reviewRules: null,\n      reviewState: 'not_configured',/);
});

test('工作台只调用只读接口，不写入发布或运营数据', () => {
  const sources = readFileSync(new URL('../../web/frontend/src/lib/workbench/sources.ts', import.meta.url), 'utf8');
  const imports = sources.split('\n').filter((line) => line.includes("from '../api'"));
  assert.ok(imports.length > 0);
  for (const forbidden of [
    'createIdea', 'updateIdea', 'deleteIdea',
    'createSchedule', 'updateSchedule', 'deleteSchedule',
    'saveContent', 'createContent', 'recordContentPublication',
    'setContentSchedule', 'setPublishQueueExclusion',
    'publishPlatform', 'startPublish',
  ]) {
    assert.equal(sources.includes(forbidden), false, `工作台不应调用写接口 ${forbidden}`);
  }
});

test('侧栏只保留一个工作台入口，两个实验工作台已合并进内容与发布中心', () => {
  const sidebar = readFileSync(new URL('../../web/frontend/src/components/Sidebar.tsx', import.meta.url), 'utf8');
  assert.equal((sidebar.match(/page: 'dashboard'/g) || []).length, 1);
  assert.doesNotMatch(sidebar, /作品工作台（实验版）/);
  assert.doesNotMatch(sidebar, /发布工作台（实验版）/);
  assert.match(sidebar, /const NAV: NavEntry\[\] = \[\n  \/\/[^\n]*\n  \{ page: 'dashboard'/);
});

test('工作台使用全局版式与设计令牌，不写死页宽', () => {
  const page = readFileSync(new URL('../../web/frontend/src/components/WorkbenchPage.tsx', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../../web/frontend/src/components/Workbench.module.css', import.meta.url), 'utf8');
  const cssWithoutMedia = css.replace(/@media[^{]*\{/g, '{');
  assert.match(page, /page-scroll page-canvas/);
  assert.doesNotMatch(page, /page-wide|page-read/);
  assert.doesNotMatch(cssWithoutMedia, /max-width:\s*(1100|1120|1160|1180|1320|1400)px/);
  // 颜色只从令牌取：模块里不出现十六进制色值。
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b/);
});

test('已排期且正常执行显示「已安排」，可查任务但不抢首项', () => {
  const scheduled = doc('scheduled', '周末去哪儿', [
    variant({
      specId: 'xiaohongshu/image', platform: 'xiaohongshu', format: 'image', status: 'ready',
      scheduledAt: localSec('2026-12-12', 18), scheduledStatus: 'pending',
    }),
  ]);
  const view = model.buildWorkbench(makeData({ contents: ready([scheduled]) }));
  const publish = itemByStage(view, 'publish');
  assert.equal(publish.length, 1);
  assert.match(publish[0].fact, /已安排/);
  assert.equal(publish[0].topEligible, false);
  assert.equal(view.current, null);
});

test('本轮复盘完成且下一轮未到时，行内显示下次日期而不是重复提醒', () => {
  const published = doc('p', '刚复盘完的作品', [
    variant({ specId: 'xiaohongshu/image', platform: 'xiaohongshu', format: 'image', status: 'published' }),
  ], [publication('pub-1', 'xiaohongshu', 'xiaohongshu/image', localSec('2026-12-08', 20), '刚复盘完的作品')]);
  const view = model.buildWorkbench(makeData({
    contents: ready([published]),
    reviewRules: [{ id: 'r', platform: 'xiaohongshu', periodDays: 7 }],
    reviewState: 'ready',
    reviewCompletions: [{ publicationId: 'pub-1', contentId: 'p', specId: 'xiaohongshu/image', periodIndex: 1, completedAt: '2026-12-10' }],
  }));
  assert.equal(itemByStage(view, 'review').length, 0);
  assert.match(stageRow(view, 'review').emptyText, /下次 12月22日/);
});

test('今天稍晚才执行的定时任务算「已安排」，不到点未完成只按当前时刻判断', () => {
  const scheduled = doc('scheduled-today', '今晚八点发', [
    variant({
      specId: 'xiaohongshu/image', platform: 'xiaohongshu', format: 'image', status: 'ready',
      scheduledAt: localSec('2026-12-10', 20), scheduledStatus: 'pending',
    }),
  ]);
  const view = model.buildWorkbench(makeData({ contents: ready([scheduled]) }));
  const publish = itemByStage(view, 'publish');
  assert.equal(publish.length, 1);
  assert.match(publish[0].fact, /已安排/);
  assert.equal(publish[0].topEligible, false);

  // 同一任务如果已过执行时间，才提示核对；这里把时钟拨到 21:00。
  const later = model.buildWorkbench({
    ...makeData({ contents: ready([scheduled]) }),
    now: new Date(2026, 11, 10, 21, 0, 0),
  });
  const overdue = itemByStage(later, 'publish');
  assert.equal(overdue.length, 1);
  assert.match(overdue[0].fact, /到点仍未完成/);
  assert.equal(overdue[0].topEligible, true);
});

test('任务完成但没有发布记录时不报“已发布”', () => {
  const done = doc('done', '任务跑完待核对', [
    variant({
      specId: 'xiaohongshu/image', platform: 'xiaohongshu', format: 'image', status: 'ready',
      scheduledAt: localSec('2026-12-10', 9), scheduledStatus: 'done',
    }),
  ]);
  const view = model.buildWorkbench(makeData({ contents: ready([done]) }));
  const day = view.days.find((item) => item.date === '2026-12-10');
  assert.equal(day.groups.length, 1);
  assert.equal(day.groups[0].statusLabel, '任务完成');
  assert.equal(day.groups[0].statusLabel.includes('已发布'), false);
});

test('旧稿缺状态：有明确计划日时只提示核对，不算已定稿也不生成发布任务', () => {
  const unknown = doc('unknown', '状态未核实的旧稿', [
    variant({
      specId: 'xiaohongshu/image', platform: 'xiaohongshu', format: 'image',
      status: 'unknown', title: '状态未核实的旧稿', media: [],
    }),
  ]);
  const view = model.buildWorkbench(makeData({
    contents: ready([unknown]),
    schedule: ready([schedule('s-unknown', '状态未核实的旧稿', TODAY, 'draft', { content_id: 'unknown', specId: 'xiaohongshu/image' })]),
  }));
  const create = itemByStage(view, 'create');
  assert.equal(create.length, 1);
  assert.match(create[0].fact, /状态未核实/);
  assert.equal(create[0].action.kind, 'open-content');
  assert.equal(itemByStage(view, 'publish').length, 0);
});

test('旧缓存可用时仍显示已确认事实，但明确标出未核实范围', () => {
  const readyDoc = doc('cached', '缓存里待发的稿子', [
    variant({ specId: 'xiaohongshu/image', platform: 'xiaohongshu', format: 'image', status: 'ready', title: '缓存里待发的稿子' }),
  ]);
  const view = model.buildWorkbench(makeData({
    ideas: { records: [], availability: 'stale', asOf: NOW.getTime() - 3600_000 },
    contents: { records: [readyDoc], availability: 'stale', asOf: NOW.getTime() - 3600_000 },
    schedule: { records: [schedule('s-cached', '缓存里待发的稿子', TODAY, 'draft', { content_id: 'cached', specId: 'xiaohongshu/image' })], availability: 'stale', asOf: NOW.getTime() - 3600_000 },
  }));
  assert.equal(view.partial, true);
  assert.equal(view.current.stage, 'publish');
  assert.match(view.currentNote, /部分来源未核实/);
  assert.equal(view.stale, true);
});

test('同档同截止时按稳定对象 ID 排序，刷新不抖动', () => {
  const a = doc('a-doc', 'A 稿', [
    variant({ specId: 'xiaohongshu/image', platform: 'xiaohongshu', format: 'image', status: 'ready', title: 'A 稿' }),
  ]);
  const b = doc('b-doc', 'B 稿', [
    variant({ specId: 'xiaohongshu/image', platform: 'xiaohongshu', format: 'image', status: 'ready', title: 'B 稿' }),
  ]);
  const scheduleA = schedule('s-a', 'A 稿', TODAY, 'draft', { content_id: 'a-doc', specId: 'xiaohongshu/image' });
  const scheduleB = schedule('s-b', 'B 稿', TODAY, 'draft', { content_id: 'b-doc', specId: 'xiaohongshu/image' });
  const first = model.buildWorkbench(makeData({ contents: ready([a, b]), schedule: ready([scheduleB, scheduleA]) }));
  const second = model.buildWorkbench(makeData({ contents: ready([b, a]), schedule: ready([scheduleA, scheduleB]) }));
  assert.equal(first.current.action.contentId, 'a-doc');
  assert.equal(second.current.action.contentId, 'a-doc');
  assert.deepEqual([...itemByStage(first, 'publish').map((item) => item.action.contentId)], ['a-doc', 'b-doc']);
});
