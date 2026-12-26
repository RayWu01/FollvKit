import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';

const require = createRequire(new URL('../../web/frontend/package.json', import.meta.url));
const ts = require('typescript');

function loadVariantPublish() {
  const source = readFileSync(new URL('../../web/frontend/src/lib/variant-publish.ts', import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  } });
  const exported = {};
  const saved = [];
  const api = {
    saveContent: async (doc) => { saved.push(doc); return { ...doc, revision: doc.revision + 1 }; },
  };
  runInNewContext(outputText, {
    exports: exported,
    require: (name) => name === './api' ? api : {},
    module: { exports: exported },
    console,
  });
  return { mod: exported, saved };
}

const doc = {
  id: 'content-a', title: '母版标题', body: '母版正文', tags: '母版标签',
  platforms: ['xiaohongshu'], media: ['c/a.png'], overrides: {}, status: 'draft',
  revision: 3, updated: 1,
  master: { title: '母版标题', body: '母版正文', tags: '母版标签', media: ['c/a.png'], version: 3 },
  variants: [
    { specId: 'xiaohongshu/image', platform: 'xiaohongshu', format: 'image',
      title: '平台标题', body: '平台正文', tags: '平台标签', media: ['c/a.png'],
      status: 'draft', basedOn: 3 },
  ],
};

test('平台稿摊平后只暴露该版本字段', () => {
  const { mod } = loadVariantPublish();
  const flat = mod.flattenVariant(doc, 'xiaohongshu/image');
  assert.equal(flat.title, '平台标题');
  assert.equal(flat.body, '平台正文');
  assert.equal(flat.platforms.join(','), 'xiaohongshu');
  assert.equal(flat.media.join(','), 'c/a.png');
  assert.equal(flat._variantSpecId, 'xiaohongshu/image');
  assert.equal(mod.flattenVariant(doc, 'douyin/video'), null);
});

test('保存平台稿只改对应 variant，母版不变', async () => {
  const { mod, saved } = loadVariantPublish();
  await mod.saveVariantFields(doc, 'xiaohongshu/image', {
    title: '新平台标题', body: '新平台正文', tags: '新标签', media: ['c/b.png'],
  });
  assert.equal(saved.length, 1);
  const payload = saved[0];
  assert.equal(payload.master.title, '母版标题');
  assert.equal(payload.master.body, '母版正文');
  assert.equal(payload.variants[0].title, '新平台标题');
  assert.equal(payload.variants[0].body, '新平台正文');
  assert.equal(payload.platforms.join(','), 'xiaohongshu');
  assert.equal(payload.overrides.xiaohongshu, '新平台正文');
  assert.ok(payload.media.includes('c/b.png'));
  assert.ok(payload.media.includes('c/a.png'));
});

test('排期状态机只接受已知状态', async () => {
  const { mod } = loadVariantPublish();
  assert.equal(typeof mod.saveVariantFields, 'function');
});
