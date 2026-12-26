import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';

/**
 * 浮层输入与 Esc 的回归保护。
 *
 * 背景：`ui/Modal` 的 effect 依赖 `[open, onClose]`，而调用方几乎都传内联箭头函数。
 * 弹窗里每敲一个字都会让父组件重渲染 → onClose 变新函数 → effect 重跑并
 * `panelRef.focus()` → 输入框失焦。中文输入法表现为「只能输一个字母」，
 * 删除也「只能删一个字符」。Drawer 早已用 onCloseRef 规避。
 *
 * 这里做两类核对：
 * 1) Modal / Drawer 的键盘 effect 不得依赖 onClose，且 Esc 只关栈顶；
 * 2) overlayStack 的后进先出行为。
 */

const read = (rel) => readFileSync(new URL(`../../web/frontend/src/${rel}`, import.meta.url), 'utf8');
const require = createRequire(new URL('../../web/frontend/package.json', import.meta.url));
const ts = require('typescript');

function keyboardEffectBody(source, name) {
  // 取组件里监听 keydown 的那个 useEffect 的依赖数组
  const match = source.match(/useEffect\(\(\) => \{[\s\S]*?addEventListener\('keydown'[\s\S]*?\}, \[([^\]]*)\]\);/);
  assert.ok(match, `${name} 应存在监听 keydown 的 useEffect`);
  return match[1].replace(/\s+/g, ' ').trim();
}

test('Modal 的键盘 effect 只依赖 open，不能依赖 onClose', () => {
  const src = read('components/ui/Modal.tsx');
  assert.match(src, /onCloseRef\.current = onClose/, 'Modal 必须用 ref 保存最新 onClose');
  assert.match(src, /onCloseRef\.current\(\)/, 'Esc 应调用 ref 而不是闭包里的 onClose');
  const deps = keyboardEffectBody(src, 'Modal');
  assert.equal(deps, 'open', `Modal 的 effect 依赖应为 [open]，实际为 [${deps}]（依赖 onClose 会让每次输入都抢焦点）`);
});

test('Drawer 的键盘 effect 同样只依赖 open', () => {
  const src = read('components/ui/Drawer.tsx');
  assert.match(src, /onCloseRef\.current = onClose/);
  const deps = keyboardEffectBody(src, 'Drawer');
  assert.equal(deps, 'open', `Drawer 的 effect 依赖应为 [open]，实际为 [${deps}]`);
});

test('Modal 与 Drawer 都不在输入时抢焦点：focus 只在打开时执行一次', () => {
  for (const rel of ['components/ui/Modal.tsx', 'components/ui/Drawer.tsx']) {
    const src = read(rel);
    const calls = [...src.matchAll(/panelRef\.current\?\.focus\(\)/g)].length;
    assert.equal(calls, 1, `${rel} 只应有一处打开时的 focus`);
    // focus 必须位于依赖 [open] 的 effect 内；依赖里出现 onClose 就是回归
    const deps = keyboardEffectBody(src, rel);
    assert.ok(!deps.includes('onClose'), `${rel} 的 effect 不能依赖 onClose`);
  }
});

test('Esc 只关闭栈顶浮层（Modal / Drawer / 选题库自建弹窗）', () => {
  for (const rel of ['components/ui/Modal.tsx', 'components/ui/Drawer.tsx']) {
    const src = read(rel);
    assert.match(src, /pushOverlay\(id\)/, `${rel} 打开时应入栈`);
    assert.match(src, /popOverlay\(id\)/, `${rel} 关闭时应出栈`);
    assert.match(src, /!isTopOverlay\(id\)/, `${rel} 只能在栈顶时响应 Esc`);
  }
  const ideas = read('components/IdeasPage.tsx');
  assert.match(ideas, /isTopOverlay\(id\)/, '选题库自建弹窗也要按栈顶响应 Esc');
  assert.match(ideas, /state\.closeCreate\(\)/, '选题库新建弹窗 Esc 应关闭');
  assert.match(ideas, /setSched\(null\)/, '选题库排期弹窗 Esc 应关闭');
  assert.match(ideas, /back\?\.isConnected\) back\.focus\(\)/, '关闭后应归还焦点');
});

test('overlayStack 后进先出：只有最新一层是顶层', () => {
  const source = read('lib/overlayStack.ts');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  runInNewContext(outputText, { exports });
  const { pushOverlay, popOverlay, isTopOverlay, nextOverlayId, resetOverlayStack, overlayStackSnapshot } = exports;

  resetOverlayStack();
  const drawer = nextOverlayId();
  const modal = nextOverlayId();
  assert.notEqual(drawer, modal, '浮层 id 应唯一');

  pushOverlay(drawer);
  assert.equal(isTopOverlay(drawer), true);

  pushOverlay(modal);
  assert.equal(isTopOverlay(modal), true);
  assert.equal(isTopOverlay(drawer), false, '抽屉在下层时不能响应 Esc');

  popOverlay(modal);
  assert.equal(isTopOverlay(drawer), true, '上层关闭后，下层重新成为栈顶');

  popOverlay(drawer);
  assert.equal(isTopOverlay(drawer), false);
  assert.deepEqual(JSON.parse(JSON.stringify(overlayStackSnapshot())), []);

  // 重复 push 不应该堆积同一个 id
  pushOverlay(drawer);
  pushOverlay(drawer);
  assert.deepEqual(JSON.parse(JSON.stringify(overlayStackSnapshot())), [drawer]);
});
