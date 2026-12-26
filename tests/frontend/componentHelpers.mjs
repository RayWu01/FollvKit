import { readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * 迁移到 CSS Modules 后，组件里多了两样测试沙箱不认识的东西：
 *
 * 1. `import styles from './X.module.css'` —— 整体加载组件的测试用 require 的桩，
 *    返回 `{ default: 类名替身 }` 即可。
 * 2. 模块级的 `const cx = ... styles[t] ?? t` —— 那些只从文件里「抠出单个函数」
 *    来跑的测试不会带上它，需要把这段源码一起拼进去，并在沙箱里给 `styles`。
 *
 * 两样都保持「类名原样返回」的语义，因此 `cx('btn btn-sm')` 仍然产出 `btn btn-sm`，
 * 测试里原有的类名断言不需要改写。
 */

/** 任意取用的样式对象：`styles.foo` → 'foo'，与 cx 的兜底行为一致。 */
export const passthroughStyles = new Proxy({}, { get: (_target, key) => (typeof key === 'string' ? key : undefined) });

/** 给 require 桩用：把 `*.module.css` 变成 Vite 风格的默认导出。 */
export const cssModuleExport = { __esModule: true, default: passthroughStyles };

/** require 包装：样式模块返回上面的默认导出，其余原样透传。 */
export function withCssModules(load) {
  return (name) => (typeof name === 'string' && name.endsWith('.module.css') ? cssModuleExport : load(name));
}

/** 从组件源码里取出模块级 `const cx = ...` 的文本，供只截取函数的测试拼接。 */
export function cxSourceOf(componentPath) {
  const source = readFileSync(decodeURIComponent(componentPath), 'utf8');
  const m = source.match(/^const cx = [\s\S]*?\.join\(' '\);$/m);
  if (!m) throw new Error(`未找到 cx 定义：${componentPath}`);
  return m[0];
}

/** 默认的组件目录，便于测试用相对名定位。 */
export const COMPONENTS_DIR = path.resolve(decodeURIComponent(new URL('../../web/frontend/src/components/', import.meta.url).pathname));
