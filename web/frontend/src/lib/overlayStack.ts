/**
 * 浮层栈：决定 Esc 该关掉哪一层。
 *
 * 问题背景：Modal 与 Drawer 都在 document 上监听 Escape。当抽屉里再开一个弹窗时，
 * 一次 Esc 会被两个监听同时收到，抽屉和弹窗一起关掉——用户以为只关了一层。
 * 这里维护一个后进先出的浮层栈，只有栈顶那层响应 Esc。
 *
 * 只解决「谁关」；焦点归还、滚动锁定仍由各自组件负责。
 */

let stack: string[] = [];
let counter = 0;

export function nextOverlayId(): string {
  counter += 1;
  return `overlay-${counter}`;
}

export function pushOverlay(id: string): void {
  stack = stack.filter((item) => item !== id);
  stack.push(id);
}

export function popOverlay(id: string): void {
  stack = stack.filter((item) => item !== id);
}

/** 只有最上层浮层应处理 Esc。 */
export function isTopOverlay(id: string): boolean {
  return stack.length > 0 && stack[stack.length - 1] === id;
}

/** 测试与调试：当前栈快照。 */
export function overlayStackSnapshot(): string[] {
  return [...stack];
}

export function resetOverlayStack(): void {
  stack = [];
}
