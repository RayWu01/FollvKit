import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';

/**
 * RI-031 + RI-033 主链路回归：
 * 1) 热点雷达 / 选题库「做成内容」不再新开 Chat 会话转发，直接带入标题、角度/备注、来源、画像、
 *    平台、项目/栏目上下文建稿进内容页，并打开已预填的编辑区（不是空表单）；
 * 2) React StrictMode 反复挂载下，建稿 Promise 幂等复用，pendingTopicDraft 只在结果落定后清空；
 * 3) 顶部展示「来自选题：xxx」轻提示条，可直接点「用 Skill 辅助创作」一键起草；
 * 4) 内容页空状态改为页内直接触发「用 Skill 起草」。
 */

const read = (rel) => readFileSync(new URL(`../../web/frontend/src/${rel}`, import.meta.url), 'utf8');
const require = createRequire(new URL('../../web/frontend/package.json', import.meta.url));
const ts = require('typescript');
const plain = (value) => JSON.parse(JSON.stringify(value));

function loadTs(rel, globals = {}) {
  const source = read(rel);
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  runInNewContext(outputText, { exports, URL, ...globals });
  return exports;
}

function fakeSessionStorage() {
  const store = new Map();
  return {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => { store.set(String(key), String(value)); },
    removeItem: (key) => { store.delete(key); },
  };
}

const helper = loadTs('lib/topicToContent.ts');

const baseDoc = {
  id: 'content-abc123def456',
  title: '未命名内容',
  body: '',
  tags: '',
  platforms: [],
  media: [],
  overrides: {},
  status: 'draft',
  revision: 0,
  updated: 100,
  publications: [],
  master: { title: '未命名内容', body: '', tags: '', media: [], version: 0 },
  variants: [],
};

test('normalizePlatformKey 将来源平台标签/范围归一到支持的平台 key', () => {
  assert.equal(helper.normalizePlatformKey('zhihu'), 'zhihu');
  assert.equal(helper.normalizePlatformKey('抖音'), 'douyin');
  assert.equal(helper.normalizePlatformKey('小红书 · 小 R'), 'xiaohongshu');
  assert.equal(helper.normalizePlatformKey('B站'), 'bilibili');
  assert.equal(helper.normalizePlatformKey('公众号'), 'wechat-oa');
  assert.equal(helper.normalizePlatformKey('未知来源'), 'xiaohongshu');
  assert.equal(helper.normalizePlatformKey(''), 'xiaohongshu');
});

test('defaultVariantSpecForPlatform 与 config/platforms.json 的默认形式一致', () => {
  assert.deepEqual(plain(helper.defaultVariantSpecForPlatform('xiaohongshu')), {
    platform: 'xiaohongshu', format: 'image', specId: 'xiaohongshu/image',
  });
  assert.deepEqual(plain(helper.defaultVariantSpecForPlatform('抖音')), {
    platform: 'douyin', format: 'video', specId: 'douyin/video',
  });
  assert.deepEqual(plain(helper.defaultVariantSpecForPlatform('知乎')), {
    platform: 'zhihu', format: 'article', specId: 'zhihu/article',
  });
  assert.deepEqual(plain(helper.defaultVariantSpecForPlatform('公众号')), {
    platform: 'wechat-oa', format: 'article', specId: 'wechat-oa/article',
  });
  assert.deepEqual(plain(helper.defaultVariantSpecForPlatform('twitter-x')), {
    platform: 'twitter-x', format: 'post', specId: 'twitter-x/post',
  });
});

test('normalizeTopicDraft 完整保留标题、角度/备注、来源、项目/栏目与目标平台', () => {
  const payload = helper.normalizeTopicDraft('  AI 时代独立开发者的 3 个选题套路  ', {
    source: '知乎热榜',
    sourceUrl: 'https://www.zhihu.com/question/123',
    note: '强调低成本起号\n补充第二行角度',
    platform: '知乎',
    persona: '独立开发者',
    scopeLabel: '项目 A',
    projectId: 'proj_1',
    projectName: '项目 A',
    seriesName: 'AI 栏目',
    ideaId: 'idea_1',
  });
  assert.equal(payload.title, 'AI 时代独立开发者的 3 个选题套路');
  assert.equal(payload.source, '知乎热榜');
  assert.equal(payload.sourceUrl, 'https://www.zhihu.com/question/123');
  assert.equal(payload.note, '强调低成本起号\n补充第二行角度');
  assert.equal(payload.platform, 'zhihu');
  assert.equal(payload.persona, '独立开发者');
  assert.equal(payload.scopeLabel, '项目 A');
  assert.equal(payload.projectId, 'proj_1');
  assert.equal(payload.projectName, '项目 A');
  assert.equal(payload.seriesName, 'AI 栏目');
  assert.equal(payload.ideaId, 'idea_1');
  // 默认不自动弹出 Skill 抽屉：先去预填好的编辑区，由顶部提示条上的按钮触发起草。
  assert.equal(payload.autoOpenSkill, false);
  assert.ok(payload.draftKey, '每次点击应生成稳定的建稿幂等键');
  assert.equal(
    helper.normalizeTopicDraft('另一个选题', { autoOpenSkill: true }).autoOpenSkill,
    true,
  );
  const second = helper.normalizeTopicDraft('AI 时代独立开发者的 3 个选题套路', { platform: 'zhihu' });
  assert.notEqual(payload.draftKey, second.draftKey, '不同点击应使用不同的 draftKey');
});

test('buildContentFromTopic 把标题、角度/正文、来源、平台、项目/栏目预填进母版与平台稿', () => {
  const payload = helper.normalizeTopicDraft('AI 时代独立开发者的 3 个选题套路', {
    source: '知乎热榜',
    sourceUrl: 'https://www.zhihu.com/question/123',
    note: '强调低成本起号\n补充第二行角度',
    platform: '知乎',
    persona: '独立开发者',
    scopeLabel: '知乎 · 主号',
    projectId: 'proj_1',
    projectName: '项目 A',
    seriesName: 'AI 栏目',
    ideaId: 'idea_1',
  });
  const built = plain(helper.buildContentFromTopic(baseDoc, payload));

  // 标题：母版、旧字段、平台稿三处都要带上
  assert.equal(built.title, 'AI 时代独立开发者的 3 个选题套路');
  assert.equal(built.master.title, built.title);
  assert.equal(built.variants.length, 1);
  assert.equal(built.variants[0].title, built.title);
  assert.equal(built.variants[0].specId, 'zhihu/article');
  assert.equal(built.variants[0].platform, 'zhihu');
  assert.equal(built.variants[0].format, 'article');

  // 正文：来源链接、栏目、项目/范围、画像、目标平台、多行角度都要真正写进去
  assert.match(built.body, /选题来源：知乎热榜（https:\/\/www\.zhihu\.com\/question\/123）/);
  assert.match(built.body, /所属栏目：AI 栏目/);
  assert.match(built.body, /所属项目\/范围：项目 A/);
  assert.match(built.body, /账号画像：独立开发者/);
  assert.match(built.body, /目标平台：知乎/);
  assert.match(built.body, /### 核心角度 \/ 备注\n强调低成本起号\n补充第二行角度/);
  assert.ok(built.body.length > 0, '正文不能为空');
  assert.equal(built.master.body, built.body);
  assert.equal(built.variants[0].body, built.body);
  assert.deepEqual(built.platforms, ['zhihu']);
});

test('createOrReuseTopicDraft 在 StrictMode 双挂载下只建一次稿且结果不被丢弃', async () => {
  const payload = helper.normalizeTopicDraft('StrictMode 下的选题', {
    source: '选题库',
    sourceUrl: 'https://example.com/topic',
    note: '核心角度',
    platform: 'xiaohongshu',
  });
  const inflight = new Map();
  let createCalls = 0;
  let saveCalls = 0;
  const deps = {
    createContent: async () => {
      createCalls += 1;
      await Promise.resolve();
      return plain(baseDoc);
    },
    saveContent: async (doc) => {
      saveCalls += 1;
      await Promise.resolve();
      return { ...plain(doc), revision: 1, updated: 200 };
    },
  };

  // 模拟 React StrictMode：第一次 effect 启动后立即 cleanup，再重挂第二次 effect。
  const first = helper.createOrReuseTopicDraft(payload, deps, inflight);
  const second = helper.createOrReuseTopicDraft(payload, deps, inflight);
  assert.equal(first, second, '同一 draftKey 在挂载-清理-重挂周期应复用同一条 Promise');
  assert.equal(inflight.size, 1);

  const [a, b] = await Promise.all([first, second]);
  assert.equal(createCalls, 1, 'StrictMode 下不能重复 POST 创建两份草稿');
  assert.equal(saveCalls, 1, 'StrictMode 下不能重复保存');
  assert.equal(a.doc.id, 'content-abc123def456');
  assert.equal(b.doc.title, 'StrictMode 下的选题');
  assert.equal(b.specId, 'xiaohongshu/image');
  assert.match(b.doc.body, /核心角度/);
  assert.match(b.doc.body, /选题来源：选题库（https:\/\/example\.com\/topic）/);
  assert.equal(inflight.size, 1, '成功结果应由消费方处理完后显式释放');
  helper.clearTopicDraftInflight(payload.draftKey, inflight);
  assert.equal(inflight.size, 0);

  // 创建进行中用户切走页面（首次挂载 cleanup 丢弃结果），回到内容页仍复用同一篇草稿。
  const pendingInflight = new Map();
  let pendingCreates = 0;
  let releaseCreate;
  const gate = new Promise((resolve) => { releaseCreate = resolve; });
  const slow = {
    createContent: async () => {
      pendingCreates += 1;
      await gate;
      return plain(baseDoc);
    },
    saveContent: async (doc) => plain(doc),
  };
  const unmounted = helper.createOrReuseTopicDraft(payload, slow, pendingInflight);
  releaseCreate();
  await unmounted;
  const remounted = helper.createOrReuseTopicDraft(payload, slow, pendingInflight);
  assert.equal(remounted, unmounted, '重新挂载应复用已创建的草稿');
  assert.equal((await remounted).doc.title, 'StrictMode 下的选题');
  assert.equal(pendingCreates, 1, '切走再回来不应重复建稿');
  helper.clearTopicDraftInflight(payload.draftKey, pendingInflight);

  // 失败后也应释放，允许用户重试。
  let attempts = 0;
  const retryInflight = new Map();
  const flaky = {
    createContent: async () => plain(baseDoc),
    saveContent: async (doc) => {
      attempts += 1;
      await Promise.resolve();
      if (attempts === 1) throw new Error('network down');
      return plain(doc);
    },
  };
  const failed = helper.createOrReuseTopicDraft(payload, flaky, retryInflight);
  await assert.rejects(failed, /network down/);
  assert.equal(retryInflight.size, 0);
  const retried = await helper.createOrReuseTopicDraft(payload, flaky, retryInflight);
  assert.equal(retried.doc.title, 'StrictMode 下的选题');
  assert.equal(attempts, 2);
  helper.clearTopicDraftInflight(payload.draftKey, retryInflight);
});

test('选题提示条上下文可持久化读回，且只接受安全的 http(s) 来源链接', () => {
  const storage = fakeSessionStorage();
  const h = loadTs('lib/topicToContent.ts', { sessionStorage: storage });
  const payload = h.normalizeTopicDraft('带提示条的选题', {
    source: '热点雷达',
    sourceUrl: 'https://example.com/hot/1',
    note: '角度',
    platform: 'douyin',
    persona: '测试画像',
    projectName: '项目 B',
    seriesName: '栏目 B',
  });
  h.saveTopicBannerContext('content-1', payload);
  const restored = h.readTopicBannerContext('content-1');
  assert.equal(restored.title, '带提示条的选题');
  assert.equal(restored.source, '热点雷达');
  assert.equal(restored.sourceUrl, 'https://example.com/hot/1');
  assert.equal(restored.platform, 'douyin');
  assert.equal(restored.projectName, '项目 B');
  assert.equal(restored.seriesName, '栏目 B');
  h.clearTopicBannerContext('content-1');
  assert.equal(h.readTopicBannerContext('content-1'), null);

  assert.equal(h.safeTopicSourceUrl('https://example.com/a?b=1'), 'https://example.com/a?b=1');
  assert.equal(h.safeTopicSourceUrl('http://example.com'), 'http://example.com');
  assert.equal(h.safeTopicSourceUrl('javascript:alert(1)'), '');
  assert.equal(h.safeTopicSourceUrl('https://user:pass@example.com'), '');
  assert.equal(h.safeTopicSourceUrl('https://example.com/a b'), '');
  assert.equal(h.safeTopicSourceUrl(''), '');
});

test('RI-031：App.handleUseTopic 直接进入内容页建稿，不再新开 Chat 会话或发 prompt', () => {
  const app = read('App.tsx');
  const fn = app.match(/const handleUseTopic = useCallback\(([\s\S]*?)\n  \}, \[/);
  assert.ok(fn, 'App.tsx 应存在 handleUseTopic');
  assert.match(fn[1], /normalizeTopicDraft/, '应构造选题上下文 payload');
  assert.match(fn[1], /setPendingTopicDraft/, '应把选题上下文交给内容页');
  assert.match(fn[1], /setCurrentPage\('outputs'\)/, '应直接切到内容页（outputs）');
  assert.match(fn[1], /projectName/, '应把所属项目名带过去');
  assert.match(fn[1], /planningOverview\?\.projects/, '项目名应从规划概览解析');
  assert.match(fn[1], /platform/, '平台缺失时应从当前账号/项目补默认平台');
  assert.doesNotMatch(fn[1], /setCurrentPage\('chat'\)/, '不得再跳转到对话页');
  assert.doesNotMatch(fn[1], /createSession|sendUserAndStream/, '不得再新开 Chat 会话转发 prompt');
});

test('IdeasPage / TrendsPage 的「做内容」把角度、来源链接、平台、项目/栏目交给内容页', () => {
  const ideas = read('components/IdeasPage.tsx');
  assert.match(ideas, /note: it\.note/, '选题卡片应带备注/角度');
  assert.match(ideas, /sourceUrl: it\.source_url/, '选题卡片应带来源链接');
  assert.match(ideas, /projectId: it\.project_id/, '选题卡片应带所属项目');
  assert.match(ideas, /seriesName: series\?\.name/, '选题卡片应带所属栏目');
  assert.match(ideas, /platform: series\?\.accounts\?\.\[0\]\?\.platform/, '选题卡片应带栏目的目标平台');
  assert.match(ideas, /note: detailDraft\.note \|\| detail\.note/, '详情抽屉应带编辑后的角度');
  assert.match(ideas, /sourceUrl: detailDraft\.source_url \|\| detail\.source_url/, '详情抽屉应带编辑后的来源链接');

  const trends = read('components/TrendsPage.tsx');
  assert.match(trends, /source: g\.label/, '热点雷达应带来源名');
  assert.match(trends, /sourceUrl: it\.url/, '热点雷达应带来源链接');
  assert.match(trends, /platform: g\.platform/, '热点雷达应带目标平台');
  assert.match(trends, /persona,/, '热点雷达应带当前画像');
});

test('ContentWorkspace 在 StrictMode 下不清空 pendingTopicDraft，并带预填草稿直接打开编辑区', () => {
  const workspace = read('components/ContentWorkspace.tsx');
  assert.doesNotMatch(workspace, /在对话里让 AI 起草/, '空状态不应再引导去对话页起草');
  assert.match(workspace, /用 Skill 起草/, '空状态应提供页内「用 Skill 起草」按钮');
  assert.match(workspace, /pendingTopicDraft/, 'ContentWorkspace 应接收并消费 pendingTopicDraft');
  assert.match(workspace, /createOrReuseTopicDraft/, '应通过 StrictMode 幂等建稿器创建预填草稿');
  assert.match(workspace, /<MediaLibraryPage/, '媒体库应下沉到内容页内');
  assert.match(workspace, /<StudioLab\s+embedded/, '作品工作台（实验版）应合并到内容页内');

  assert.match(workspace, /if \(pendingTopicDraft\) return null;/, '带入新选题时应跳过旧草稿恢复，避免先闪旧稿');

  const effectStart = workspace.indexOf('if (!pendingTopicDraft) return;');
  assert.ok(effectStart > 0, '应存在消费 pendingTopicDraft 的 effect');
  const effectEnd = workspace.indexOf('}, [pendingTopicDraft, onTopicDraftHandled, legacyEditor, setStudioTarget]);', effectStart);
  assert.ok(effectEnd > effectStart, '应能定位 pendingTopicDraft effect 的结尾');
  const effect = workspace.slice(effectStart, effectEnd);
  const createIndex = effect.indexOf('createOrReuseTopicDraft');
  assert.ok(createIndex > 0, 'effect 应调用 createOrReuseTopicDraft');
  assert.ok(
    effect.indexOf('onTopicDraftHandled?.()') > createIndex,
    'pendingTopicDraft 只能在异步建稿落定（then/catch）后清空，不能同步清空导致结果被 cleanup 丢弃',
  );
  const thenBlock = effect.slice(effect.indexOf('.then('), effect.indexOf('.catch('));
  assert.match(thenBlock, /if \(!active\) return;/, '只有当前存活挂载才处理建稿结果');
  assert.match(thenBlock, /setStudioInitialDoc\(saved\)/, '应把预填草稿直接交给编辑器');
  assert.match(thenBlock, /setStudioTopicContext\(topic\)/, '应把选题上下文交给顶部提示条');
  assert.match(thenBlock, /setStudioTarget\(\{ contentId: saved\.id, specId \}\)/, '应打开新草稿对应的平台稿');
  assert.match(thenBlock, /saveTopicBannerContext\(saved\.id, topic\)/, '应持久化顶部提示条上下文');

  assert.match(workspace, /initialDoc=\{studioInitialDoc/, 'StoryBoardStudioPage 应收到首帧预填草稿');
  assert.match(workspace, /initialTopicContext=\{studioTopicContext\}/, 'StoryBoardStudioPage 应收到选题上下文');
  assert.match(workspace, /来自选题：/, '顶部应展示「来自选题：xxx」轻提示条');
  assert.match(workspace, /用 Skill 辅助创作/, '提示条应提供「用 Skill 辅助创作」按钮');
  assert.match(workspace, /readTopicBannerContext/, '重新打开稿件时应能恢复选题提示条');
});

test('StoryBoardStudioPage 首帧渲染预填草稿，顶部展示「来自选题」提示条并可一键用 Skill 起草', () => {
  const studio = read('pages/StoryBoardStudioPage.tsx');
  assert.match(studio, /initialDoc\?: ContentDocument \| null;/, '编辑器应支持接收预填草稿');
  assert.match(studio, /initialTopicContext\?: TopicDraftPayload \| null;/, '编辑器应支持接收选题上下文');
  assert.match(studio, /function normalizeContentDocument\(/, '应抽出纯函数整理草稿，供首帧初始化使用');
  assert.match(studio, /const initialNormalized = initialDoc && initialContentId && initialDoc\.id === initialContentId/, '挂载前应校验并整理预填草稿');
  assert.match(studio, /useState<ContentDocument \| null>\(\(\) => \(initialNormalized \? initialDoc : null\)\)/, 'doc 应以预填草稿初始化，避免空表单闪烁');
  assert.match(studio, /useState<ContentMaster>\(\(\) => initialNormalized\?\.master \?\? EMPTY_MASTER\)/, '母版应以预填内容初始化');
  assert.match(studio, /useState<ContentVariant\[\]>\(\(\) => initialNormalized\?\.variants \?\? \[\]\)/, '平台稿应以预填内容初始化');
  assert.match(studio, /useState\(\(\) => !initialNormalized\)/, '有预填草稿时不应显示加载占位');
  assert.match(studio, /initialSkillStage/, '编辑器应支持建稿后直接打开用 Skill 抽屉');
  assert.match(studio, /mediaDrawerOpen/, '编辑页顶部应提供媒体库轻入口抽屉');
  assert.match(studio, /<MediaLibraryPage/, '编辑页抽屉应挂载媒体库视图');
  assert.match(studio, /来自选题：\{topicContext\.title\}/, '顶部应展示「来自选题：xxx」轻提示条');
  assert.match(studio, /openSkillDrawer\('content', 'create'\)/, '提示条按钮应直接打开用 Skill 起草');
  assert.match(studio, /topicContext\.sourceUrl/, '提示条应带来源链接');
  assert.match(studio, /platformDisplayName\(topicContext\.platform\)/, '提示条应展示目标平台');
  assert.match(studio, /clearTopicBannerContext/, '关闭提示条时应清理持久化上下文');
});

test('RI-031 / RI-033：内容页空状态直连「用 Skill 起草」，且页内包含媒体库与作品工作台轻入口', () => {
  const outputs = read('components/OutputsPage.tsx');
  assert.doesNotMatch(outputs, /去对话/, '文件视图空状态不应再引导去对话');
});
