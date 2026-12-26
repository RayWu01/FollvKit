import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';

/**
 * 热点快照的回归保护。
 *
 * 背景：以前每次进热点雷达都要重新采集，误点一次也得等。现在改成「先给上次的，
 * 想看新的才点刷新」。这份测试钉住三件事：
 *   1. 快照能存能读，且读回来仍然经过 parseTrends 校验；
 *   2. 坏数据 / 过期 / 时钟异常一律当作「没有缓存」，绝不渲染出去；
 *   3. 「够新」的判定跟着数据源自己的 refresh 窗口走。
 */

const require = createRequire(new URL('../../web/frontend/package.json', import.meta.url));
const ts = require('typescript');

/** 一个最小 localStorage：只实现测试用到的两个方法。 */
function memoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    _map: map,
  };
}

function loadTrendCache(storage = memoryStorage()) {
  const modules = {};
  for (const name of ['trendValidation']) {
    const src = readFileSync(new URL(`../../web/frontend/src/lib/${name}.ts`, import.meta.url), 'utf8');
    const { outputText } = ts.transpileModule(src, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    });
    const exports = {};
    runInNewContext(outputText, { exports, require: (id) => modules[id] ?? {} });
    modules[`./${name}`] = exports;
  }
  const src = readFileSync(new URL('../../web/frontend/src/lib/trendCache.ts', import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  runInNewContext(outputText, { exports, require: (id) => modules[id] ?? {}, localStorage: storage, Date, JSON, Math });
  return exports;
}

/** 一份合法的 v1 热点响应。 */
function payload(minutesAgo = 1, now = Date.now()) {
  return {
    version: 1,
    trends: [{
      platform: 'weibo', label: '微博', ok: true, status: 'fresh', stale: false,
      fetched_at: new Date(now - minutesAgo * 60_000).toISOString(),
      last_attempt_at: 0, error: null,
      items: [{ id: 'a', title: '测试热点', url: '', published_at: null, hot: '42',
        heat: { value: null, text: '42', unit: '' } }],
    }],
    updated: 0,
    warnings: [],
  };
}

test('快照写进去能原样读回来，并带上自己的新鲜度窗口', () => {
  const storage = memoryStorage();
  const cache = loadTrendCache(storage);
  const now = Date.now();
  cache.writeTrendSnapshot(['weibo', 'douyin'], payload(1, now), 300_000, now);

  const snapshot = cache.readTrendSnapshot(['douyin', 'weibo'], now);
  assert.ok(snapshot, '顺序不同但集合相同，应当命中同一份快照');
  assert.equal(snapshot.groups.length, 1);
  assert.equal(snapshot.groups[0].items[0].title, '测试热点');
  assert.equal(snapshot.freshMs, 300_000);
  // 首页不关心来源组合，也能拿到最近一次。
  assert.ok(cache.readLatestTrendSnapshot(now));
});

test('全部来源都失败的空结果不写快照，下次进来仍会重新尝试', () => {
  const storage = memoryStorage();
  const cache = loadTrendCache(storage);
  const now = Date.now();
  const empty = { version: 1, updated: 0, warnings: [], trends: [] };
  cache.writeTrendSnapshot(['weibo'], empty, 300_000, now);
  assert.equal(storage.getItem('follvkit_trends:weibo'), null, '空列表不该被存起来');
  // 有错误但要是有条目（比如只有一个来源失败），仍然照存。
  const failedRow = { ...payload(1, now).trends[0], ok: false, status: 'error', items: [] };
  cache.writeTrendSnapshot(['weibo'], { ...empty, trends: [failedRow] }, 300_000, now);
  assert.equal(storage.getItem('follvkit_trends:weibo'), null, '没有任何条目的结果也不该存');
});

test('超过 24 小时的快照作废，不至于展示前天的热榜', () => {
  const storage = memoryStorage();
  const cache = loadTrendCache(storage);
  const now = Date.now();
  cache.writeTrendSnapshot(['weibo'], payload(1, now), 300_000, now - 25 * 3600_000);
  assert.equal(cache.readTrendSnapshot(['weibo'], now), null);
});

test('坏缓存、版本不符、被手改的响应一律当作没有缓存', () => {
  const storage = memoryStorage();
  const cache = loadTrendCache(storage);
  const now = Date.now();
  const key = 'follvkit_trends:weibo';
  for (const junk of [
    '{', '[]', 'null', '{"v":2,"savedAt":1,"payload":{}}',
    JSON.stringify({ v: 1, savedAt: now, payload: { version: 1, trends: 'not-a-list' } }),
    JSON.stringify({ v: 1, savedAt: now, payload: { version: 1, trends: [] } }),
    JSON.stringify({ v: 1, savedAt: now + 10 * 60_000, payload: payload(0, now) }),
  ]) {
    storage.setItem(key, junk);
    assert.equal(cache.readTrendSnapshot(['weibo'], now), null, `应拒绝：${junk.slice(0, 40)}`);
  }
});

test('「够新」跟着数据源自己的 refresh 窗口走', () => {
  const cache = loadTrendCache();
  const now = Date.now();
  const fresh = { groups: [], updated: 0, warnings: [], savedAt: now, freshMs: 300_000 };
  // 采集于 1 分钟前、窗口 5 分钟 → 够新，不该再请求。
  fresh.groups = [payload(1, now).trends[0]];
  assert.equal(cache.isSnapshotFresh(fresh, now), true);
  // 采集于 10 分钟前 → 过了窗口，需要请求一次（但仍然是「先显示再更新」）。
  fresh.groups = [payload(10, now).trends[0]];
  assert.equal(cache.isSnapshotFresh(fresh, now), false);
  // 没有采集时间时不敢下结论，当作不新鲜。
  fresh.groups = [{ ...payload(1, now).trends[0], fetched_at: null }];
  assert.equal(cache.isSnapshotFresh(fresh, now), false);
});

test('相对时间文案与窗口计算', () => {
  const cache = loadTrendCache();
  assert.equal(cache.formatAge(20_000), '刚刚');
  assert.equal(cache.formatAge(5 * 60_000), '5 分钟前');
  assert.equal(cache.formatAge(3 * 3600_000), '3 小时前');
  assert.equal(cache.formatAge(50 * 3600_000), '2 天前');
  // 取最小值：混合来源时以最频繁的那个为准，避免拿慢源拖住所有快源。
  assert.equal(cache.freshWindowMs([900, 300, 600]), 300_000);
  assert.equal(cache.freshWindowMs([]), 300_000);
  assert.equal(cache.freshWindowMs([0, -1, NaN]), 300_000);
});
