import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';
import { passthroughStyles } from './componentHelpers.mjs';

/**
 * RI-007 回归测试：作品工作台（studioLab）平台化预览。
 *
 * 覆盖：
 * 1. 标签解析与多平台 Tab 构造（studioLabPreview.ts）；
 * 2. ContentPreview 轮播（左右箭头 / 圆点 / 键盘方向键 / 指针拖动）、多平台 Tab 切换、空态占位、破图兜底与 resetKey 重置；
 * 3. VariantWorkbench 的 PreviewColumn 直接复用 ContentPreview，校验多图数量一致、无图占位、图文↔视频切换及单图模式。
 */

const require = createRequire(new URL('../../web/frontend/package.json', import.meta.url));
const ts = require('typescript');

const FRAGMENT = Symbol('Fragment');
const jsxRuntime = {
  Fragment: FRAGMENT,
  jsx: (type, props) => ({ type, props: props ?? {} }),
  jsxs: (type, props) => ({ type, props: props ?? {} }),
};

const SPECS = [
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
    key: 'kuaishou', id: 'kuaishou/image', platform: '快手',
    format: 'image', label: '快手 · 图文', titleLimit: 30, bodyLimit: 1000,
    imageRange: [1, 9], aspect: '3:4', mediaRequired: true, videoOnly: false,
    officialUrl: 'https://cp.kuaishou.com/', hint: '标题 30 字内',
  },
  {
    key: 'zhihu', id: 'zhihu/article', platform: '知乎',
    format: 'article', label: '知乎 · 文章', titleLimit: null, bodyLimit: 5000,
    aspect: '16:9', mediaRequired: false, videoOnly: false,
    officialUrl: 'https://zhuanlan.zhihu.com/', hint: '长文',
  },
];

const platformSpecsModule = {
  PLATFORM_SPECS: SPECS,
  SPEC_BY_ID: Object.fromEntries(SPECS.map((item) => [item.id, item])),
};

function depsChanged(prev, next) {
  if (!prev || !next) return true;
  if (prev.length !== next.length) return true;
  for (let i = 0; i < prev.length; i += 1) {
    if (!Object.is(prev[i], next[i])) return true;
  }
  return false;
}

/** 轻量级同步 Hook 运行器，支持单组件多轮渲染、状态更新与依赖清理。 */
function createHookHost() {
  const slots = [];
  const pendingEffects = [];
  let cursor = 0;

  const react = {
    Fragment: FRAGMENT,
    useState(initial) {
      const idx = cursor++;
      if (!(idx in slots)) {
        slots[idx] = typeof initial === 'function' ? initial() : initial;
      }
      const setState = (update) => {
        slots[idx] = typeof update === 'function' ? update(slots[idx]) : update;
      };
      return [slots[idx], setState];
    },
    useRef(initial) {
      const idx = cursor++;
      if (!(idx in slots)) slots[idx] = { current: initial };
      return slots[idx];
    },
    useMemo(factory, deps) {
      const idx = cursor++;
      const prev = slots[idx];
      if (!prev || depsChanged(prev.deps, deps)) {
        slots[idx] = { value: factory(), deps };
      }
      return slots[idx].value;
    },
    useCallback(fn, deps) {
      return react.useMemo(() => fn, deps);
    },
    useEffect(effect, deps) {
      const idx = cursor++;
      const prev = slots[idx];
      if (!prev || depsChanged(prev.deps, deps)) {
        pendingEffects.push({ idx, effect, deps, prevCleanup: prev?.cleanup });
      }
    },
  };

  function render(Component, props) {
    cursor = 0;
    pendingEffects.length = 0;
    let tree = Component(props);
    // 若 effect 中有同步 setState（如 activePlatform/resetKey 同步），跑一轮稳定渲染。
    let passes = 0;
    while (pendingEffects.length > 0 && passes < 4) {
      const effects = pendingEffects.splice(0, pendingEffects.length);
      for (const item of effects) {
        if (typeof item.prevCleanup === 'function') item.prevCleanup();
        const cleanup = item.effect();
        slots[item.idx] = { deps: item.deps, cleanup };
      }
      cursor = 0;
      tree = Component(props);
      passes += 1;
    }
    return tree;
  }

  return { react, render };
}

function compileModule(relativePath, modules) {
  const source = readFileSync(new URL(`../../web/frontend/src/${relativePath}`, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
    },
  });
  const exports = {};
  const sandboxRequire = (id) => {
    if (id.endsWith('.module.css')) return { __esModule: true, default: passthroughStyles };
    if (id in modules) return modules[id];
    if (id.includes('platform-spec')) return platformSpecsModule;
    throw new Error(`测试沙箱未提供模块（${relativePath} -> ${id}）`);
  };
  runInNewContext(outputText, {
    exports,
    module: { exports },
    require: sandboxRequire,
    URL,
  });
  return exports;
}

function collectNodes(node) {
  if (Array.isArray(node)) return node.flatMap(collectNodes);
  if (!node || typeof node !== 'object') return [];
  return [node, ...collectNodes(node.props?.children)];
}

function textOf(node) {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (typeof node === 'object') return textOf(node.props?.children);
  return '';
}

function makeAsset(id, kind = 'sample', extra = {}) {
  if (kind === 'library') {
    return {
      id,
      kind: 'library',
      path: `demo/${id}.png`,
      name: `${id}.png`,
      mediaKind: 'image',
      aspect: '3:4',
      sourceLabel: '正式媒体库（只读）',
      ...extra,
    };
  }
  if (kind === 'upload') {
    return {
      id,
      kind: 'upload',
      fileId: `file_${id}`,
      mime: 'image/png',
      name: `${id}.png`,
      mediaKind: 'image',
      aspect: '3:4',
      sourceLabel: '本次上传',
      ...extra,
    };
  }
  return {
    id,
    kind: 'sample',
    url: `/static/studio-lab/${id}.svg`,
    name: `${id}.svg`,
    mediaKind: 'image',
    aspect: '3:4',
    sourceLabel: '示例素材',
    ...extra,
  };
}

function makeVideoAsset(id = 'cut') {
  return {
    id,
    kind: 'sample',
    url: `/static/studio-lab/${id}.mp4`,
    name: `${id}.mp4`,
    mediaKind: 'video',
    aspect: '9:16',
    sourceLabel: '示例素材',
  };
}

const labModule = compileModule('lib/studioLab.ts', {});
const sampleModule = compileModule('lib/studioLabSample.ts', { './studioLab': labModule });
const previewHelper = compileModule('lib/studioLabPreview.ts', { './studioLab': labModule });

function loadContentPreview(react) {
  return compileModule('components/ui/ContentPreview.tsx', {
    react,
    'react/jsx-runtime': jsxRuntime,
  }).default;
}

function loadPreviewColumn(react, ContentPreviewStub, sharedOverrides = {}) {
  const iconStub = (name) => (props) => ({ type: `icon:${name}`, props });
  const sharedStub = {
    AssetThumb: 'AssetThumb',
    IssueList: 'IssueList',
    MediaPickerDrawer: 'MediaPickerDrawer',
    PlayableVideo: 'PlayableVideo',
    SaveStatusLine: 'SaveStatusLine',
    SkillPanel: 'SkillPanel',
    useResolvedUrl: (asset) => {
      if (!asset) return { url: null, missing: false };
      if (asset.kind === 'sample') return { url: asset.url, missing: false };
      if (asset.kind === 'library') return { url: `/api/media/${asset.path}`, missing: false };
      return { url: `blob:upload/${asset.fileId}`, missing: false };
    },
    useResolvedAssets: (assets) => assets.map((asset) => {
      if (asset.kind === 'sample') return { asset, url: asset.url, loading: false, missing: false };
      if (asset.kind === 'library') return { asset, url: `/api/media/${asset.path}`, loading: false, missing: false };
      return { asset, url: `blob:upload/${asset.fileId}`, loading: false, missing: false };
    }),
    ...sharedOverrides,
  };

  return compileModule('pages/studioLab/VariantWorkbench.tsx', {
    react,
    'react/jsx-runtime': jsxRuntime,
    '../../components/ui/Badge': { __esModule: true, default: 'Badge' },
    '../../components/ui/Button': { __esModule: true, default: 'Button' },
    '../../components/ui/ContentPreview': { __esModule: true, default: ContentPreviewStub },
    '../../components/ui/Drawer': { __esModule: true, default: 'Drawer' },
    '../../components/ui/EmptyState': { __esModule: true, default: 'EmptyState' },
    '../../components/ui/Modal': { __esModule: true, default: 'Modal' },
    '../../components/icons': {
      IconAlert: iconStub('alert'),
      IconCheck: iconStub('check'),
      IconImage: iconStub('image'),
      IconPlus: iconStub('plus'),
      IconTrash: iconStub('trash'),
      IconVideo: iconStub('video'),
    },
    '../../lib/studioLab': labModule,
    '../../lib/studioLabSample': sampleModule,
    '../../lib/studioLabPreview': previewHelper,
    './Shared': sharedStub,
    './useResolvedAssets': {
      useResolvedUrl: sharedStub.useResolvedUrl,
      useResolvedAssets: sharedStub.useResolvedAssets,
    },
  }).PreviewColumn;
}

test('纯逻辑：标签解析与多平台预览 Tab 构造', () => {
  assert.deepEqual([...previewHelper.parsePreviewTags('租房, 看房，#噪声 #租房避坑')], ['租房', '看房', '噪声', '租房避坑']);
  assert.deepEqual([...previewHelper.parsePreviewTags('')], []);

  const xhsSpec = platformSpecsModule.SPEC_BY_ID['xiaohongshu/image'];
  const ksSpec = platformSpecsModule.SPEC_BY_ID['kuaishou/image'];
  const tabsForXhs = previewHelper.buildStudioPreviewPlatforms(
    xhsSpec,
    [{ specId: 'xiaohongshu/image' }, { specId: 'douyin/video' }],
    platformSpecsModule.SPEC_BY_ID,
  );
  assert.deepEqual([...tabsForXhs].map((p) => p.key), ['xiaohongshu', 'wechat-oa', 'douyin', 'zhihu']);
  assert.equal(tabsForXhs.find((p) => p.key === 'xiaohongshu').titleLimit, 20);
  assert.equal(tabsForXhs.find((p) => p.key === 'douyin').bodyLimit, 55);

  const tabsForKs = previewHelper.buildStudioPreviewPlatforms(
    ksSpec,
    [{ specId: 'kuaishou/image' }],
    platformSpecsModule.SPEC_BY_ID,
  );
  assert.ok(tabsForKs.some((p) => p.key === 'kuaishou' && p.label === '快手' && p.titleLimit === 30));
  assert.equal(new Set(tabsForKs.map((p) => p.key)).size, tabsForKs.length, '平台 Tab 不应重复');
});

test('ContentPreview：多图轮播支持箭头、圆点、键盘方向键与拖动，且可看全所有图', () => {
  const host = createHookHost();
  const ContentPreview = loadContentPreview(host.react);
  const props = {
    title: '看房先听一分钟',
    body: '第一段正文。\n\n第二段正文。',
    tags: ['租房', '看房'],
    images: ['/img/1.svg', '/img/2.svg', '/img/3.svg'],
    activePlatform: 'xiaohongshu',
    resetKey: 'v1:graphic',
  };

  let tree = host.render(ContentPreview, props);
  const inspect = () => {
    const all = collectNodes(tree);
    return {
      all,
      carousel: all.find((n) => n.props?.className === 'carousel'),
      track: all.find((n) => n.props?.className === 'track'),
      slides: all.filter((n) => n.props?.className === 'slide'),
      imgs: all.filter((n) => n.type === 'img'),
      prevBtn: all.find((n) => n.props?.['aria-label'] === '上一张'),
      nextBtn: all.find((n) => n.props?.['aria-label'] === '下一张'),
      counter: all.find((n) => n.props?.className === 'counter'),
      dots: all.filter((n) => n.type === 'button' && /^第 \d+ 张$/.test(n.props?.['aria-label'] ?? '')),
    };
  };

  let state = inspect();
  assert.equal(state.slides.length, 3);
  assert.equal(state.imgs.length, 3);
  assert.equal(state.dots.length, 3);
  assert.equal(textOf(state.counter), '1/3');
  assert.equal(state.track.props.style.transform, 'translateX(-0%)');
  assert.equal(state.dots[0].props['aria-current'], true);
  assert.match(textOf(tree), /小红书手机版/);
  assert.match(textOf(tree), /#租房/);
  assert.match(textOf(tree), /#看房/);

  // 1) 右箭头依次看全 1 -> 2 -> 3 -> 1
  state.nextBtn.props.onClick();
  tree = host.render(ContentPreview, props);
  state = inspect();
  assert.equal(textOf(state.counter), '2/3');
  assert.equal(state.track.props.style.transform, 'translateX(-100%)');

  state.nextBtn.props.onClick();
  tree = host.render(ContentPreview, props);
  state = inspect();
  assert.equal(textOf(state.counter), '3/3');
  assert.equal(state.track.props.style.transform, 'translateX(-200%)');

  state.nextBtn.props.onClick();
  tree = host.render(ContentPreview, props);
  state = inspect();
  assert.equal(textOf(state.counter), '1/3', '超过尾图后循环回第 1 张');

  // 左箭头循环到第 3 张
  state.prevBtn.props.onClick();
  tree = host.render(ContentPreview, props);
  state = inspect();
  assert.equal(textOf(state.counter), '3/3');

  // 2) 圆点直达第 2 张
  state.dots[1].props.onClick();
  tree = host.render(ContentPreview, props);
  state = inspect();
  assert.equal(textOf(state.counter), '2/3');
  assert.equal(state.dots[1].props['aria-current'], true);

  // 3) 键盘方向键切换
  let prevented = false;
  state.carousel.props.onKeyDown({ key: 'ArrowRight', preventDefault() { prevented = true; } });
  tree = host.render(ContentPreview, props);
  state = inspect();
  assert.equal(prevented, true);
  assert.equal(textOf(state.counter), '3/3');

  state.carousel.props.onKeyDown({ key: 'ArrowLeft', preventDefault() {} });
  tree = host.render(ContentPreview, props);
  state = inspect();
  assert.equal(textOf(state.counter), '2/3');

  // 4) 指针左拖/右拖切换（短点击不误切）
  state.carousel.props.onPointerDown({ button: 0, clientX: 200, target: {} });
  state.carousel.props.onPointerUp({ clientX: 190 });
  tree = host.render(ContentPreview, props);
  state = inspect();
  assert.equal(textOf(state.counter), '2/3', '位移不足阈值不应切换');

  state.carousel.props.onPointerDown({ button: 0, clientX: 200, target: {} });
  state.carousel.props.onPointerUp({ clientX: 140 });
  tree = host.render(ContentPreview, props);
  state = inspect();
  assert.equal(textOf(state.counter), '3/3', '向左拖动超过阈值切下一张');

  state.carousel.props.onPointerDown({ button: 0, clientX: 100, target: {} });
  state.carousel.props.onPointerUp({ clientX: 170 });
  tree = host.render(ContentPreview, props);
  state = inspect();
  assert.equal(textOf(state.counter), '2/3', '向右拖动超过阈值切上一张');
});

test('ContentPreview：多平台 Tab 切换同步更新平台样式说明与字数限制', () => {
  const host = createHookHost();
  const ContentPreview = loadContentPreview(host.react);
  const props = {
    title: '这是一个超过二十个字的小红书测试标题用来验证超限提示',
    body: '这是一段正常长度的测试正文。',
    tags: ['测试'],
    images: ['/img/1.svg'],
  };

  let tree = host.render(ContentPreview, props);
  let all = collectNodes(tree);
  assert.match(textOf(tree), /小红书手机版/);
  assert.match(textOf(tree), /标题超出 小红书 上限 20 字/);

  const wechatTab = all.find((n) => n.props?.role === 'tab' && textOf(n) === '公众号');
  assert.ok(wechatTab, '应包含公众号预览 Tab');
  wechatTab.props.onClick();

  tree = host.render(ContentPreview, props);
  all = collectNodes(tree);
  const selectedTab = all.find((n) => n.props?.role === 'tab' && n.props?.['aria-selected'] === true);
  assert.equal(textOf(selectedTab), '公众号');
  assert.match(textOf(tree), /公众号预览/);
  assert.doesNotMatch(textOf(tree), /标题超出/, '切到公众号（上限 64 字）后不再误报超限');
});

test('ContentPreview：无图占位、破图兜底与 resetKey 重置', () => {
  const host = createHookHost();
  const ContentPreview = loadContentPreview(host.react);

  // 无图时渲染占位而不是空白或破图
  const emptyTree = host.render(ContentPreview, {
    title: '无图草稿',
    body: '正文',
    tags: [],
    images: [],
    emptyMediaText: '还没有配图，添加后会在这里轮播预览',
  });
  const emptyNodes = collectNodes(emptyTree);
  const placeholder = emptyNodes.find((n) => n.props?.className === 'mediaEmpty');
  assert.ok(placeholder, '无图时应渲染 mediaEmpty 占位');
  assert.match(textOf(placeholder), /还没有配图/);
  assert.equal(emptyNodes.filter((n) => n.type === 'img').length, 0, '无图时不应渲染空 img');
  assert.equal(emptyNodes.filter((n) => n.props?.['aria-label'] === '下一张').length, 0);

  // 破图 onError 后该页显示占位，且总图数不变；切 resetKey 后恢复第 1 张并清除旧破图标记
  const brokenCalls = [];
  const multiProps = {
    title: '三图草稿',
    body: '正文',
    tags: [],
    images: ['/img/a.svg', '/img/b.svg', '/img/c.svg'],
    resetKey: 'v1:graphic',
    onImageError: (idx, item) => brokenCalls.push([idx, item]),
  };
  let tree = host.render(ContentPreview, multiProps);
  let all = collectNodes(tree);
  all.find((n) => n.props?.['aria-label'] === '下一张').props.onClick();
  tree = host.render(ContentPreview, multiProps);
  all = collectNodes(tree);
  assert.equal(textOf(all.find((n) => n.props?.className === 'counter')), '2/3');

  const imgs = all.filter((n) => n.type === 'img');
  imgs[1].props.onError();
  tree = host.render(ContentPreview, multiProps);
  all = collectNodes(tree);
  assert.equal(brokenCalls.length, 1);
  assert.equal(brokenCalls[0][0], 1);
  assert.equal(all.filter((n) => n.props?.className === 'slide').length, 3, '破图不能吞掉图片计数');
  assert.equal(all.filter((n) => n.props?.className === 'slidePlaceholder').length, 1, '破图位置应显示占位');
  assert.equal(all.filter((n) => n.type === 'img').length, 2);

  tree = host.render(ContentPreview, { ...multiProps, resetKey: 'v2:graphic' });
  all = collectNodes(tree);
  assert.equal(textOf(all.find((n) => n.props?.className === 'counter')), '1/3', '切换版本后轮播归零');
  assert.equal(all.filter((n) => n.props?.className === 'slidePlaceholder').length, 0, '切换版本后清空旧破图状态');
});

test('PreviewColumn：图文复用 ContentPreview，多图数量一致、空态占位且支持图文↔视频切换', () => {
  const columnHost = createHookHost();
  const previewHost = createHookHost();
  const ContentPreview = loadContentPreview(previewHost.react);
  const brokenAssets = [];
  const PreviewColumn = loadPreviewColumn(columnHost.react, ContentPreview);

  const project = {
    id: 'proj-1',
    name: '看房噪声测试',
    master: { version: 2 },
    variants: [
      { id: 'v-xhs', specId: 'xiaohongshu/image', mode: 'graphic' },
      { id: 'v-dy', specId: 'douyin/video', mode: 'video' },
    ],
  };

  const graphicVariant = {
    id: 'v-xhs',
    specId: 'xiaohongshu/image',
    platform: 'xiaohongshu',
    format: 'image',
    mode: 'graphic',
    title: '看房先听一分钟',
    body: '开窗听车流，关窗听余音。',
    tags: '租房,看房,噪声',
    media: [
      makeAsset('window-open', 'sample'),
      makeAsset('lib-photo', 'library'),
      makeAsset('local-shot', 'upload'),
      makeAsset('corridor', 'sample'),
    ],
    cover: null,
    shots: [],
    finalCut: null,
    posterText: '',
    posterCandidates: [],
    posterSelected: null,
    templateId: 'xhs-checklist',
    revision: 3,
  };

  const videoVariantWithCut = {
    ...graphicVariant,
    id: 'v-dy',
    specId: 'douyin/video',
    platform: 'douyin',
    format: 'video',
    mode: 'video',
    title: '看房听声三步法',
    body: '开窗 10 秒、关窗 10 秒、走廊听电梯，带耳机看。',
    tags: '租房避坑,看房',
    media: [],
    cover: makeAsset('cover-a', 'sample'),
    finalCut: makeVideoAsset('corridor-cut'),
    shots: [
      { id: 's1', spoken: '第一步开窗听临街车流', visual: '窗边手持', assets: [] },
      { id: 's2', spoken: '第二步关窗听余音', visual: '贴近窗框', assets: [] },
    ],
    templateId: 'video-3shot',
    revision: 1,
  };

  const renderComposed = (variant, specId) => {
    const colTree = columnHost.render(PreviewColumn, {
      variant,
      project,
      spec: platformSpecsModule.SPEC_BY_ID[specId],
      onAssetBroken: (id) => brokenAssets.push(id),
    });
    assert.equal(colTree.type, ContentPreview, 'PreviewColumn 必须直接复用 ContentPreview');
    return {
      colProps: colTree.props,
      previewTree: previewHost.render(ContentPreview, colTree.props),
    };
  };

  // 1) 图文小红书 4 图（含 sample / library / upload）：数量准确、平台样式、无旧缩略图栏
  let res = renderComposed(graphicVariant, 'xiaohongshu/image');
  assert.equal(res.colProps.embedded, true);
  assert.equal(res.colProps.activePlatform, 'xiaohongshu');
  assert.equal(res.colProps.images.length, 4, '多图数量必须等于作品实际图片数');
  assert.deepEqual([...res.colProps.tags], ['租房', '看房', '噪声']);
  let nodes = collectNodes(res.previewTree);
  assert.equal(nodes.filter((n) => n.props?.className === 'slide').length, 4);
  assert.equal(textOf(nodes.find((n) => n.props?.className === 'counter')), '1/4');
  assert.equal(nodes.filter((n) => n.props?.className === 'previewGallery').length, 0, '不应再保留旧缩略图条');

  // 切到第 2 张后触发破图回调，校验回传正确的 asset.id
  nodes.find((n) => n.props?.['aria-label'] === '下一张').props.onClick();
  res = renderComposed(graphicVariant, 'xiaohongshu/image');
  nodes = collectNodes(res.previewTree);
  assert.equal(textOf(nodes.find((n) => n.props?.className === 'counter')), '2/4');
  nodes.filter((n) => n.type === 'img')[1].props.onError();
  assert.deepEqual(brokenAssets, ['lib-photo']);

  // 2) 图文无图空态：显示占位而不是空白或破图
  res = renderComposed({ ...graphicVariant, media: [] }, 'xiaohongshu/image');
  nodes = collectNodes(res.previewTree);
  assert.equal(res.colProps.images.length, 0);
  assert.ok(nodes.find((n) => n.props?.className === 'mediaEmpty'), '图文无图时必须显示占位');
  assert.equal(nodes.filter((n) => n.type === 'img').length, 0);

  // 3) 切到视频版本（有成片）：切换为视频预览与抖音平台，移除轮播
  res = renderComposed(videoVariantWithCut, 'douyin/video');
  assert.equal(res.colProps.activePlatform, 'douyin');
  nodes = collectNodes(res.previewTree);
  assert.ok(nodes.some((n) => n.type === 'PlayableVideo'), '视频版本有成片时应展示可播放视频');
  assert.equal(nodes.filter((n) => n.props?.className === 'carousel').length, 0, '视频版本不应残留图片轮播');
  assert.match(textOf(res.previewTree), /抖音预览/);
  assert.match(textOf(res.previewTree), /镜头 1/);
  assert.match(textOf(res.previewTree), /镜头 2/);

  // 4) 视频版本无成片：展示清晰占位与封面兜底，不出现破视频
  res = renderComposed({ ...videoVariantWithCut, finalCut: null }, 'douyin/video');
  nodes = collectNodes(res.previewTree);
  assert.equal(nodes.filter((n) => n.type === 'PlayableVideo').length, 0);
  assert.match(textOf(res.previewTree), /还没有可播放的成片/);
  assert.match(textOf(res.previewTree), /未接成片 · 仅展示封面/);

  // 5) 从视频切回小红书图文：恢复平台 Tab 与 4 图轮播，并重置到第 1 张
  res = renderComposed(graphicVariant, 'xiaohongshu/image');
  nodes = collectNodes(res.previewTree);
  assert.equal(res.colProps.activePlatform, 'xiaohongshu');
  assert.equal(nodes.filter((n) => n.type === 'PlayableVideo').length, 0);
  assert.equal(textOf(nodes.find((n) => n.props?.className === 'counter')), '1/4', '从视频切回图文后应恢复轮播并重置为 1/4');
  assert.match(textOf(res.previewTree), /小红书手机版/);
});

test('PreviewColumn：单图海报模式保持成图占位与叠加文字，且不暴露旧品牌字串', () => {
  const columnHost = createHookHost();
  const previewHost = createHookHost();
  const ContentPreview = loadContentPreview(previewHost.react);
  const PreviewColumn = loadPreviewColumn(columnHost.react, ContentPreview);

  const project = {
    id: 'proj-poster',
    name: '单图样例',
    master: { version: 1 },
    variants: [{ id: 'v-single', specId: 'xiaohongshu/image', mode: 'single' }],
  };

  const singleEmpty = {
    id: 'v-single',
    specId: 'xiaohongshu/image',
    platform: 'xiaohongshu',
    format: 'image',
    mode: 'single',
    title: '',
    body: '配文内容',
    tags: '租房,看房',
    media: [],
    cover: null,
    shots: [],
    finalCut: null,
    posterText: '先听 1 分钟',
    posterCandidates: [makeAsset('poster-a')],
    posterSelected: null,
    templateId: 'poster-clean',
    revision: 1,
  };

  const emptyCol = columnHost.render(PreviewColumn, {
    variant: singleEmpty,
    project,
    spec: platformSpecsModule.SPEC_BY_ID['xiaohongshu/image'],
    onAssetBroken: () => {},
  });
  assert.equal(emptyCol.props.hideTitle, true);
  const emptyTree = previewHost.render(ContentPreview, emptyCol.props);
  assert.match(textOf(emptyTree), /选一张成图后，这里显示最终海报/);

  const selectedCol = columnHost.render(PreviewColumn, {
    variant: { ...singleEmpty, posterSelected: makeAsset('poster-a') },
    project,
    spec: platformSpecsModule.SPEC_BY_ID['xiaohongshu/image'],
    onAssetBroken: () => {},
  });
  const selectedTree = previewHost.render(ContentPreview, selectedCol.props);
  const selectedNodes = collectNodes(selectedTree);
  assert.ok(selectedNodes.some((n) => n.type === 'AssetThumb'));
  assert.match(textOf(selectedTree), /先听 1 分钟/);
  const avatar = selectedNodes.find((n) => n.props?.className === 'avatar');
  assert.equal(textOf(avatar), '我', '无 author 时默认头像应为中性中文占位');
});
