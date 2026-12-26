import { readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * 给以 `runInNewContext` 方式加载 TSX 的测试用：把 `import styles from './X.module.css'`
 * 解析成 `{ 类名: 类名 }`，与 Vite 在开发下的行为一致（本地名保持不变）。
 *
 * 迁移到 CSS Modules 之后，组件里的 `styles.foo` 在测试沙箱中如果没有这个桩，
 * 就会抛 `Cannot read properties of undefined (reading 'foo')`；提供真实 CSS 里的类名
 * 既能跑通，也让 `cx('a b')` 这类裸 token 保持可断言。
 *
 * 用法：
 *   import { cssModuleStub } from './cssModuleStub.mjs';
 *   const modules = { ...other, ...cssModuleStub(import.meta.url, {
 *     './RunRecovery.module.css': '../../web/frontend/src/components/RunRecovery.module.css',
 *   }) };
 */
export function cssModuleStub(testFileUrl, mapping) {
  const out = {};
  for (const [specifier, rel] of Object.entries(mapping)) {
    const abs = path.resolve(new URL(rel, testFileUrl).pathname);
    out[specifier] = readCssModuleClasses(abs);
  }
  return out;
}

/** 直接读一个 .module.css，返回 { 类名: 类名 }。 */
export function readCssModuleClasses(absPath) {
  const css = readFileSync(decodeURIComponent(absPath), 'utf8')
    // 去掉注释，避免把注里的单词当成类名
    .replace(/\/\*[\s\S]*?\*\//g, '');
  const names = new Set();
  for (const m of css.matchAll(/([^{}]+)\{/g)) {
    const selector = m[1];
    if (selector.trim().startsWith('@')) continue;
    for (const c of selector.matchAll(/\.([a-zA-Z][\w-]*)/g)) names.add(c[1]);
  }
  const out = {};
  for (const n of names) out[n] = n;
  return out;
}

/**
 * 兜底：任何未显式登记的 `*.module.css` 都当作空对象。
 * 用于组件只 import 了样式但测试不关心具体类名的场景，避免 MODULE_NOT_FOUND。
 */
export function fallbackCssModule(modules, testFileUrl, defaultDir) {
  return new Proxy(modules, {
    get(target, prop) {
      if (prop in target) return target[prop];
      if (typeof prop === 'string' && prop.endsWith('.module.css')) {
        const abs = path.resolve(new URL(path.join(defaultDir, prop), testFileUrl).pathname);
        try {
          return readCssModuleClasses(abs);
        } catch {
          return {};
        }
      }
      return undefined;
    },
  });
}
