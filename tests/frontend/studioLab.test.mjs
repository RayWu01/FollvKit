import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';

/**
 * 作品工作台（实验版）的纯逻辑回归。
 *
 * 重点不是「页面能渲染」，而是实验库的四条硬口径：
 * 1. 接收策划幂等、母稿确认才推进基线、平台稿各自独立；
 * 2. 视频缺成片、单图缺选中图时不能定稿/交付；
 * 3. 交付按「项目 + 规格 + 定稿修订」幂等，旧回执不随新稿变化；
 * 4. 实验存储与正式内容/发布链隔离，旧 v1 键只读。
 */

const require = createRequire(new URL('../../web/frontend/package.json', import.meta.url));
const ts = require('typescript');

const specs = [
  {
    key: 'xiaohongshu', id: 'xiaohongshu/image', platform: '小红书',
    format: 'image', label: '小红书 · 图文', titleLimit: 20, bodyLimit: 1000,
    imageRange: [1, 18], aspect: '3:4', mediaRequired: true, videoOnly: false,
    officialUrl: 'https://creator.xiaohongshu.com/', hint: '标题 20 字内',
  },
  {
    key: 'douyin', id: 'douyin/video', platform: '抖音',
    format: 'video', label: '抖音 · 视频', titleLimit: 55, bodyLimit: 55,
    aspect: '9:16', mediaRequired: true, videoOnly: true,
    officialUrl: 'https://creator.douyin.com/', hint: '必须附竖版视频',
  },
  {
    key: 'zhihu', id: 'zhihu/article', platform: '知乎',
    format: 'article', label: '知乎 · 文章', titleLimit: null, bodyLimit: 5000,
    aspect: '16:9', mediaRequired: false, videoOnly: false,
    officialUrl: 'https://zhuanlan.zhihu.com/', hint: '长文',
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

const lab = loadTs('lib/studioLab.ts');
const sample = loadTs('lib/studioLabSample.ts', { './studioLab': lab });

const NOW = '2026-12-10T04:00:00.000Z';
const NOW2 = '2026-12-10T05:00:00.000Z';

const plan = {
  topicId: 'topic-test-1',
  name: '看房时怎么判断房间吵不吵',
  title: '看房时怎么判断房间吵不吵',
  summary: '开窗、关窗、走廊三步判断噪声。',
  targetSpecs: ['xiaohongshu/image', 'douyin/video'],
  origin: 'sample',
  upstream: 'sample',
};

function stateWithProject() {
  return lab.receivePlan(lab.emptyState(NOW), plan, NOW).state;
}

function projectOf(state) {
  return state.projects[0];
}

function imageAsset(id, name = `${id}.svg`) {
  return {
    id, kind: 'sample', url: `/static/studio-lab/${id}.svg`, name,
    mediaKind: 'image', aspect: '3:4', sourceLabel: '示例素材', bytes: 100,
  };
}

function videoAsset(id = 'cut') {
  return {
    id, kind: 'sample', url: `/static/studio-lab/${id}.mp4`, name: `${id}.mp4`,
    mediaKind: 'video', aspect: '9:16', sourceLabel: '示例素材', bytes: 100,
  };
}

function readyVariant(specId, patch = {}) {
  const state = stateWithProject();
  const started = lab.createVariant(projectOf(state), specId, undefined, NOW);
  const project = started.project;
  const variant = project.variants.find((item) => item.id === started.variantId);
  const finalVariant = {
    ...variant,
    title: '看房先听一分钟',
    body: '开窗、关窗、走廊三步。',
    tags: '租房,看房',
    ...patch,
  };
  const withVariant = { ...project, variants: project.variants.map((item) => (item.id === variant.id ? finalVariant : item)) };
  const focused = { ...withVariant, master: withVariant.master };
  const { project: confirmed } = lab.confirmMaster(focused, NOW);
  const finalized = lab.finalizeVariant(confirmed, variant.id, NOW);
  return { project: finalized.project, variant: finalized.project.variants.find((item) => item.id === variant.id), issues: finalized.issues };
}

test('接收策划：按来源 ID 幂等，保留已有编辑', () => {
  const first = lab.receivePlan(lab.emptyState(NOW), plan, NOW);
  assert.equal(first.created, true);
  assert.equal(first.state.projects.length, 1);
  const edited = {
    ...first.state,
    projects: first.state.projects.map((project) => ({
      ...project,
      master: { ...project.master, draft: { ...project.master.draft, title: '用户改过的标题' } },
    })),
  };
  const again = lab.receivePlan(edited, { ...plan, summary: '第二次接收的新摘要' }, NOW2);
  assert.equal(again.created, false);
  assert.equal(again.projectId, first.projectId);
  assert.equal(again.state.projects[0].master.draft.title, '用户改过的标题');
  assert.equal(again.state.projects[0].source.summary, plan.summary, '再次接收不覆盖原摘要');
});

test('接收策划：计划版本与已开工版本区分，重复建同规格回原稿', () => {
  const state = stateWithProject();
  let project = projectOf(state);
  assert.equal(project.variants.length, 2);
  assert.ok(project.variants.every((variant) => variant.status === 'planned'));
  const started = lab.createVariant(project, 'xiaohongshu/image', 'graphic', NOW);
  project = started.project;
  assert.equal(started.created, true);
  assert.equal(project.variants.find((item) => item.id === started.variantId).status, 'draft');
  assert.equal(project.variants.find((item) => item.specId === 'xiaohongshu/image').basedOn, 0);

  const again = lab.createVariant(project, 'xiaohongshu/image', 'single', NOW2);
  assert.equal(again.created, false);
  assert.equal(again.existing, true);
  assert.equal(again.variantId, started.variantId);
  assert.equal(again.project.variants.filter((item) => item.specId === 'xiaohongshu/image').length, 1);
});

test('母稿确认：只有内容变化才推进版本，已有平台稿标记复核而不覆盖', () => {
  const state = stateWithProject();
  let project = projectOf(state);
  const started = lab.createVariant(project, 'xiaohongshu/image', 'graphic', NOW);
  project = {
    ...started.project,
    master: {
      ...started.project.master,
      draft: { ...started.project.master.draft, title: '母稿标题', body: '母稿正文' },
    },
    variants: started.project.variants.map((item) => (
      item.id === started.variantId ? { ...item, title: '平台标题', body: '平台正文' } : item
    )),
  };
  const first = lab.confirmMaster(project, NOW);
  assert.equal(first.changed, true);
  assert.equal(first.version, 1);
  assert.equal(first.affected.length, 1);
  const variant = first.project.variants.find((item) => item.id === started.variantId);
  assert.equal(variant.title, '平台标题', '确认母稿不能覆盖平台稿');
  assert.equal(variant.needsReview, true);

  const same = lab.confirmMaster(first.project, NOW2);
  assert.equal(same.changed, false);
  assert.equal(same.version, 1);

  const edited = {
    ...first.project,
    master: { ...first.project.master, draft: { ...first.project.master.draft, body: '母稿正文改了' } },
  };
  const second = lab.confirmMaster(edited, NOW2);
  assert.equal(second.changed, true);
  assert.equal(second.version, 2);
  assert.equal(second.affected.length, 1);
});

test('复核：采纳母稿会覆盖本稿，保留现稿只记录复核结果', () => {
  const state = stateWithProject();
  let project = projectOf(state);
  let started = lab.createVariant(project, 'xiaohongshu/image', 'graphic', NOW);
  project = {
    ...started.project,
    master: {
      ...started.project.master,
      draft: { ...started.project.master.draft, title: '母稿 v1', body: '母稿正文 v1' },
    },
    variants: started.project.variants.map((item) => (
      item.id === started.variantId ? { ...item, title: '精修标题', body: '精修正文' } : item
    )),
  };
  project = lab.confirmMaster(project, NOW).project;
  const adopted = lab.adoptMasterIntoVariant(project, started.variantId, NOW2);
  const adoptedVariant = adopted.variants.find((item) => item.id === started.variantId);
  assert.equal(adoptedVariant.title, '母稿 v1');
  assert.equal(adoptedVariant.body, '母稿正文 v1');
  assert.equal(adoptedVariant.needsReview, false);
  assert.equal(adoptedVariant.basedOn, 1);

  const kept = lab.keepVariantAfterReview(project, started.variantId, NOW2);
  const keptVariant = kept.variants.find((item) => item.id === started.variantId);
  assert.equal(keptVariant.title, '精修标题');
  assert.equal(keptVariant.body, '精修正文');
  assert.equal(keptVariant.needsReview, false);
  assert.equal(keptVariant.reviewedAt, NOW2);
});

test('定稿检查：视频缺成片、单图缺选中图都会拦下', () => {
  const specVideo = platformSpecs.SPEC_BY_ID['douyin/video'];
  const specImage = platformSpecs.SPEC_BY_ID['xiaohongshu/image'];
  const state = stateWithProject();
  const project = projectOf(state);
  const videoStarted = lab.createVariant(project, 'douyin/video', 'video', NOW).project;
  const video = videoStarted.variants.find((item) => item.specId === 'douyin/video');
  const videoWithText = { ...video, title: '标题', body: '短文案', tags: '标签' };
  const videoIssues = lab.variantIssues(specVideo, videoWithText);
  assert.ok(videoIssues.some((issue) => issue.key === 'final-cut-missing' && issue.blocking));

  const videoWithCut = { ...videoWithText, finalCut: videoAsset(), cover: imageAsset('cover') };
  assert.equal(lab.blockingIssues(lab.variantIssues(specVideo, videoWithCut)).length, 0);

  const single = {
    ...videoWithText,
    mode: 'single',
    title: '',
    posterText: '大字',
    posterCandidates: [imageAsset('a'), imageAsset('b')],
    posterSelected: null,
  };
  const singleIssues = lab.variantIssues(specImage, single);
  assert.ok(singleIssues.some((issue) => issue.key === 'poster-missing' && issue.blocking));
  assert.ok(!singleIssues.some((issue) => issue.key === 'title-empty'), '单图不使用平台标题');
  const singleReady = { ...single, posterSelected: imageAsset('a') };
  assert.equal(lab.blockingIssues(lab.variantIssues(specImage, singleReady)).length, 0);
});

test('项目进度：交付一版不会把整个项目标成完成', () => {
  const state = stateWithProject();
  let project = projectOf(state);
  const started = lab.createVariant(project, 'xiaohongshu/image', 'graphic', NOW);
  project = started.project;
  const xhsId = started.variantId;
  const videoStarted = lab.createVariant(project, 'douyin/video', 'video', NOW);
  project = videoStarted.project;
  project = {
    ...project,
    master: { ...project.master, draft: { ...project.master.draft, title: '标题', body: '正文' } },
  };
  project = lab.confirmMaster(project, NOW).project;
  project = {
    ...project,
    variants: project.variants.map((item) => (
      item.id === xhsId
        ? { ...item, title: '标题', body: '正文', media: [imageAsset('a')], status: 'ready', finalizedRevision: item.revision, basedOn: 1, needsReview: false }
        : { ...item, basedOn: 1, needsReview: false }
    )),
  };
  const delivered = lab.deliverVariant(
    project,
    xhsId,
    [{ id: 'f1', name: 'a.svg', mediaKind: 'image', contentId: 'sample:a@100' }],
    {
      specId: 'xiaohongshu/image', platform: 'xiaohongshu', format: 'image',
      title: '标题', body: '正文', tags: '', media: ['sample:a@100'], cover: 'sample:a@100',
    },
    NOW2,
  );
  project = delivered.project;
  assert.equal(delivered.created, true);

  const progress = lab.projectProgress(project);
  assert.equal(progress.phase, 'working', '视频还在制作中，项目不能显示已交付');
  assert.match(progress.mixed, /图文已交付/);
  assert.match(progress.mixed, /视频制作中/);
  assert.equal(project.receipts.length, 1);

  // 同一修订重复交付不产生重复回执
  const again = lab.deliverVariant(project, xhsId, [], {
    specId: 'xiaohongshu/image', platform: 'xiaohongshu', format: 'image',
    title: '标题', body: '正文', tags: '', media: [], cover: '',
  }, NOW2);
  assert.equal(again.created, false);
  assert.equal(again.project.receipts.length, 1);
});

test('交付：新修订生成新回执，旧回执的内容不被改动', () => {
  const ready = readyVariant('xiaohongshu/image', {
    media: [imageAsset('a')],
    body: '第一版正文',
  });
  const files = [{ id: 'f1', name: 'a.svg', mediaKind: 'image', contentId: 'sample:a@100' }];
  const payload = {
    specId: 'xiaohongshu/image', platform: 'xiaohongshu', format: 'image',
    title: ready.variant.title, body: ready.variant.body, tags: ready.variant.tags,
    media: ['sample:a@100'], cover: 'sample:a@100',
  };
  const first = lab.deliverVariant(ready.project, ready.variant.id, files, payload, NOW2);
  assert.equal(first.created, true);
  const firstReceipt = first.receipt;
  const edited = lab.patchVariant(first.project, ready.variant.id, { body: '第二版正文' }, NOW2);
  assert.equal(edited.variants.find((item) => item.id === ready.variant.id).status, 'draft');
  const refinalized = lab.finalizeVariant(edited, ready.variant.id, NOW2).project;
  const second = lab.deliverVariant(refinalized, ready.variant.id, files, { ...payload, body: '第二版正文' }, NOW2);
  assert.equal(second.created, true);
  assert.notEqual(second.receipt.id, firstReceipt.id);
  assert.equal(second.project.receipts.length, 2);
  assert.equal(second.project.receipts.find((item) => item.id === firstReceipt.id).snapshot.body, '第一版正文');
});

test('旧 v1 草稿迁移：逐条保留字段、去重、类型不推断平台', () => {
  const drafts = [
    { id: 'old-1', kind: '视频', title: '旧视频稿', brief: '旧摘要', body: '旧正文', visuals: ['镜头说明 A'] },
    { id: 'old-2', kind: '单图', title: '', brief: '', body: '单图正文', visuals: [] },
  ];
  const parsed = lab.parseV1Drafts(JSON.stringify(drafts));
  assert.equal(parsed.drafts.length, 2);
  let state = lab.emptyState(NOW);
  const first = lab.migrateV1Drafts(state, parsed.drafts, NOW);
  state = first.state;
  assert.equal(first.imported, 2);
  assert.equal(state.projects.length, 2);
  const old = state.projects.find((project) => project.legacy?.v1Id === 'old-1');
  assert.equal(old.name, '旧视频稿');
  assert.equal(old.source.origin, 'v1');
  assert.equal(old.master.draft.body, '旧正文');
  assert.equal(old.master.draft.visualNotes.join('|'), '镜头说明 A');
  assert.equal(old.variants.length, 0, '类型不能推断平台');
  assert.equal(old.source.targetSpecs.length, 0);

  const second = lab.migrateV1Drafts(state, parsed.drafts, NOW2);
  assert.equal(second.imported, 0);
  assert.equal(second.skipped, 2);
  assert.equal(second.state.projects.length, 2);

  const broken = lab.parseV1Drafts('{not json');
  assert.ok(broken.error);
  assert.equal(broken.drafts.length, 0);
});

test('技能结果：绑定发起目标，不能采用到另一版；输入变化提示过时', () => {
  const state = stateWithProject();
  let project = projectOf(state);
  const xhs = lab.createVariant(project, 'xiaohongshu/image', 'graphic', NOW);
  project = xhs.project;
  const video = lab.createVariant(project, 'douyin/video', 'video', NOW);
  project = video.project;
  const xhsVariant = project.variants.find((item) => item.id === xhs.variantId);
  const videoVariant = project.variants.find((item) => item.id === video.variantId);

  const run = lab.createSkillRun({
    actionKey: 'variant-rewrite',
    actionLabel: '按平台改写',
    skill: 'text-polisher',
    tier: 'demo',
    target: { projectId: project.id, zone: 'copy', variantId: xhsVariant.id },
    inputRevision: lab.variantInputRevision(xhsVariant),
    inputSummary: 'rev 1',
  }, NOW);
  assert.equal(lab.canAdoptRunFor(run, project.id, xhsVariant.id), false, '运行中不能采用');

  const done = { ...run, status: 'done', candidate: { kind: 'copy', label: '候选', notes: [], copy: { title: '新标题', body: '新正文', tags: '标签' } } };
  assert.equal(lab.canAdoptRunFor(done, project.id, xhsVariant.id), true);
  assert.equal(lab.canAdoptRunFor(done, project.id, videoVariant.id), false);
  project = { ...project, skillRuns: [done] };
  const adopted = lab.adoptSkillRun(project, run.id, NOW2);
  assert.ok(!adopted.error);
  assert.equal(adopted.project.variants.find((item) => item.id === xhsVariant.id).title, '新标题');
  assert.equal(adopted.project.variants.find((item) => item.id === videoVariant.id).title, videoVariant.title);
  assert.equal(adopted.project.skillRuns[0].status, 'adopted');

  // 输入指纹只对「待采用」的结果有意义：已采用的结果不再提示过时。
  const staleRun = { ...done, id: 'run-2', status: 'done' };
  const withStaleRun = { ...adopted.project, skillRuns: [staleRun] };
  const changed = lab.patchVariant(withStaleRun, xhsVariant.id, { body: '手改后的正文' }, NOW2);
  assert.equal(lab.runInputStale(changed, changed.skillRuns[0]), true);
});

test('只读导入正式副本：保留平台稿文字，不写回正式稿', () => {
  const project = lab.projectFromContent({
    id: 'content-1',
    title: '正式稿标题',
    body: '正式稿正文',
    tags: '正式,标签',
    revision: 9,
    master: { title: '正式母稿', body: '正式母稿正文', tags: 'a,b', version: 3 },
    variants: [
      {
        specId: 'xiaohongshu/image', platform: 'xiaohongshu', format: 'image',
        title: '平台标题', body: '平台正文', tags: 'x', status: 'ready',
        media: ['content-1/assets/a.png', 'content-1/assets/b.png'],
        needsReview: true,
      },
      { specId: 'unknown/spec', platform: 'unknown', format: 'image', title: '', body: '', tags: '', status: 'draft' },
    ],
    overrides: { xiaohongshu: '覆盖正文' },
    removedVariants: [{ specId: 'zhihu/article' }],
    publications: [{ id: 'pub-1' }],
    missing_media: ['content-1/assets/gone.png'],
  }, NOW);
  assert.equal(project.source.origin, 'imported');
  assert.equal(project.importedFrom.contentId, 'content-1');
  assert.equal(project.master.draft.title, '正式母稿');
  assert.equal(project.variants.length, 1, '未知规格不硬塞成平台版本');
  assert.equal(project.variants[0].title, '平台标题');
  assert.equal(project.variants[0].legacyKind, 'ready');
  assert.equal(project.variants[0].media.length, 2, '媒体以只读引用保留');
  assert.equal(project.variants[0].media[0].kind, 'library');
  assert.match(project.variants[0].media[0].path, /content-1\/assets\/a\.png/);
  assert.equal(project.variants[0].needsReview, true, '原稿待复核要保留成待确认');
  assert.equal(project.importedFrom.removedVariants, 1);
  assert.equal(project.importedFrom.publications, 1);
  assert.equal(project.importedFrom.missingMedia.length, 1);
  assert.equal(project.importedFrom.legacyOverrides.xiaohongshu, '覆盖正文');
});

test('版式与隔离：实验页使用 page-canvas，且不调用正式写入接口', () => {
  const src = readFileSync(new URL('../../web/frontend/src/pages/StudioLab.tsx', import.meta.url), 'utf8');
  assert.match(src, /page-scroll page-canvas/, '页面根必须使用 1360 版式的 page-canvas');
  assert.doesNotMatch(src, /studio-lab-inner|max-width:\s*860px/, '不应保留旧的 860px 自定义容器');

  const css = readFileSync(new URL('../../web/frontend/src/pages/StudioLab.module.css', import.meta.url), 'utf8')
    .replace(/@media[^{]*\{/g, '{');
  assert.doesNotMatch(css, /max-width:\s*(860|900|1000|1100|1120|1160|1180|1320|1400)px/, '页面模块不得写死页宽');

  const files = ['pages/StudioLab.tsx', 'pages/studioLab/MasterTab.tsx', 'pages/studioLab/VariantWorkbench.tsx'];
  const forbidden = /saveContent|createContent|publishNow|setContentSchedule|recordContentPublication|uploadContentMedia|recordSkillRun|archiveContent|executeSkill|runAgent/;
  for (const file of files) {
    const code = readFileSync(new URL(`../../web/frontend/src/${file}`, import.meta.url), 'utf8');
    assert.doesNotMatch(code, forbidden, `${file} 不应调用正式写入/发布/付费技能接口`);
  }

  const store = readFileSync(new URL('../../web/frontend/src/lib/useStudioLabStore.ts', import.meta.url), 'utf8');
  assert.match(store, /STUDIO_LAB_V1_KEY/, '需要读旧 v1 键');
  assert.doesNotMatch(store, /setItem\(STUDIO_LAB_V1_KEY/, '旧 v1 键只读，不能回写');
  assert.match(store, /storageRevision/, '跨标签页冲突守卫应保留');
});

test('样例：能一键建立主样例与单图样例，且重复点击不多建', () => {
  const empty = lab.emptyState(NOW);
  const first = sample.seedMainSample(empty, NOW);
  assert.equal(first.state.projects.length, 1);
  const project = first.state.projects[0];
  assert.equal(project.master.draft.title, '看房时怎么判断房间吵不吵');
  assert.equal(project.variants.length, 2);
  const again = sample.seedMainSample(first.state, NOW2);
  assert.equal(again.state.projects.length, 1);
  assert.equal(again.projectId, first.projectId);

  const poster = sample.seedPosterSample(first.state, NOW2);
  assert.equal(poster.state.projects.length, 2);
  const posterProject = poster.state.projects.find((item) => item.id === poster.projectId);
  assert.equal(posterProject.variants.length, 1);
  assert.equal(posterProject.variants[0].mode, 'single');
  assert.equal(posterProject.variants[0].posterCandidates.length, 2);
  assert.equal(posterProject.variants[0].posterSelected, null);
});
