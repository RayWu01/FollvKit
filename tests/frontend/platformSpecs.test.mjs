import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

/**
 * 平台规格唯一真相的回归。
 *
 * 背景：平台限制曾经在四个地方各写一遍——CONTENT_PLATFORMS（名称）、
 * PLATFORM_SPECS（完整规格）、ContentWorkspace 里的三元表达式（只覆盖 4 个平台）、
 * 后端两个 set（哪些平台必须有图/只能发视频）。改一条规则要改四处，还经常漏。
 *
 * 现在真相在 config/platforms.json，这里守住三件事：
 *   1. JSON 自身完整、可用
 *   2. 代码里的平台键与 JSON 完全一致（防止加平台时只改一边）
 *   3. 每条规格的 id 与 key/format 自洽
 */

const read = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');
const specsFile = JSON.parse(read('config/platforms.json'));

const SPECS = specsFile.specs;
const KEYS_IN_JSON = [...new Set(SPECS.map((s) => s.key))].sort();

/** 从 content.ts 里取 PLATFORM_KEYS 的键列表（类型需要字面量，所以键留在代码里）。 */
function keysInCode() {
  const src = read('web/frontend/src/types/content.ts');
  const block = src.match(/const PLATFORM_KEYS = \[([\s\S]*?)\] as const;/);
  assert.ok(block, 'content.ts 里应存在 PLATFORM_KEYS');
  return [...block[1].matchAll(/'([^']+)'/g)].map((m) => m[1]).sort();
}

test('平台规格文件可解析且非空', () => {
  assert.ok(Array.isArray(SPECS), 'specs 应为数组');
  assert.ok(SPECS.length >= 10, `规格条数偏少：${SPECS.length}`);
});

test('代码里的平台键与 JSON 完全一致', () => {
  assert.deepEqual(
    keysInCode(),
    KEYS_IN_JSON,
    '加了平台却只改一边：content.ts 的 PLATFORM_KEYS 与 platforms.json 的 specs 必须同步',
  );
});

test('每条规格的 id、名称、限制都自洽', () => {
  const seen = new Set();
  for (const spec of SPECS) {
    assert.equal(spec.id, `${spec.key}/${spec.format}`, `id 应等于 key/format：${spec.id}`);
    assert.ok(!seen.has(spec.id), `规格 id 重复：${spec.id}`);
    seen.add(spec.id);

    assert.ok(['image', 'video', 'article', 'post'].includes(spec.format), `未知 format：${spec.format}`);
    assert.equal(typeof spec.mediaRequired, 'boolean', `${spec.id} 缺 mediaRequired`);
    assert.equal(typeof spec.videoOnly, 'boolean', `${spec.id} 缺 videoOnly`);
    assert.ok(typeof spec.hint === 'string' && spec.hint.length > 0, `${spec.id} 缺 hint`);

    // titleLimit 允许为 null（不设上限），但不允许 undefined（漏写）
    assert.ok('titleLimit' in spec, `${spec.id} 缺 titleLimit（不设上限请显式写 null）`);
    assert.ok(spec.titleLimit === null || Number.isInteger(spec.titleLimit), `${spec.id} 的 titleLimit 非整数`);
    assert.ok(Number.isInteger(spec.bodyLimit) && spec.bodyLimit > 0, `${spec.id} 的 bodyLimit 无效`);

    if (spec.aspect !== undefined) {
      assert.match(spec.aspect, /^\d+:\d+$/, `${spec.id} 的 aspect 应形如 3:4`);
    }
    if (spec.imageRange !== undefined) {
      const [min, max] = spec.imageRange;
      assert.ok(Number.isInteger(min) && Number.isInteger(max) && min >= 1 && max >= min,
        `${spec.id} 的 imageRange 无效`);
    }
  }
});

test('默认形态与短名覆盖所有平台', () => {
  for (const key of KEYS_IN_JSON) {
    assert.ok(specsFile.defaultFormats?.[key], `defaultFormats 缺 ${key}`);
    assert.ok(specsFile.shortLabels?.[key], `shortLabels 缺 ${key}`);

    const formats = SPECS.filter((s) => s.key === key).map((s) => s.format);
    assert.ok(formats.includes(specsFile.defaultFormats[key]),
      `${key} 的默认形态 ${specsFile.defaultFormats[key]} 不在它的规格里（${formats.join('/')}）`);
  }
});

test('仅视频平台必须是「所有形态都只发视频」', () => {
  // 小红书和快手都有图文形态，因此不能被当成只发视频的平台——
  // 这条曾经是会写错的地方，所以固定下来。
  const videoOnlyPlatforms = KEYS_IN_JSON.filter((key) =>
    SPECS.filter((s) => s.key === key).every((s) => s.videoOnly));

  assert.ok(videoOnlyPlatforms.includes('douyin'), '抖音应只发视频');
  assert.ok(!videoOnlyPlatforms.includes('xiaohongshu'), '小红书有图文形态，不能算只发视频');
  assert.ok(!videoOnlyPlatforms.includes('kuaishou'), '快手有图文形态，不能算只发视频');
});
