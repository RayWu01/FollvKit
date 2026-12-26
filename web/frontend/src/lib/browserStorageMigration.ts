/**
 * 一次性浏览器存储迁移：旧前缀 `easel` / `rilooo` → `follvkit`。
 *
 * 背景：项目先后从 `easel` 改名为 `rilooo`，再改名为 FollvKit（`follvkit`）。
 * 如果直接换键，老用户会看到主题、页面、会话、缓存「突然清空」。本模块在应用
 * 启动、React 渲染之前运行一次：
 *   - 目标键不存在：复制旧值 → 校验 → 删除旧键（损坏 JSON 除外）；
 *   - 目标键已存在且值相同：删除旧键；
 *   - 目标键已存在且值不同：保留新值，保留旧键作为恢复副本，并记录冲突；
 *   - 旧值是损坏 JSON：照原样复制一份，但保留旧键，并记录为 invalid 供恢复。
 *   - 两个旧前缀映射到同一目标键时，较新的 `rilooo` 先迁移；`easel` 若值相同则
 *     去重，值不同则保留旧键并记录冲突，不静默覆盖。
 *
 * 边界：只读/写 localStorage 与 sessionStorage；不碰 IndexedDB、cookie、
 * service worker（本项目没有这些持久化用户数据）。到截止日期后模块自动失效，
 * 保留 `scripts/browser_storage_migration.js` 作为手动恢复工具。
 *
 * 旧前缀字串只允许出现在本模块、index.html 的主题预加载一次性兼容段与迁移测试中。
 */

export const BROWSER_MIGRATION_DEADLINE = Date.UTC(2027, 5, 30); // 2027-06-30T00:00:00Z
export const BROWSER_MIGRATION_MARKER = 'follvkit_browser_migrated_v2';
export const BROWSER_MIGRATION_REPORT = 'follvkit_browser_migration_report';

const TARGET_PREFIX = 'follvkit';
// 顺序即优先级：较新的旧前缀先处理，避免旧的 easel 值覆盖较新的 rilooo 值。
const LEGACY_PREFIXES = ['rilooo', 'easel'];

type StorageLike = Pick<Storage, 'length' | 'key' | 'getItem' | 'setItem' | 'removeItem'>;

export interface BrowserMigrationResult {
  skipped: boolean;
  migrated: string[];
  deduped: string[];
  conflicts: string[];
  invalid: string[];
}

function legacyPrefixOf(key: string): string | null {
  for (const prefix of LEGACY_PREFIXES) {
    if (key.startsWith(prefix)) return prefix;
  }
  return null;
}

function targetKey(key: string, prefix: string): string {
  return TARGET_PREFIX + key.slice(prefix.length);
}

function looksLikeJson(value: string): boolean {
  const trimmed = value.trimStart();
  return trimmed.startsWith('{') || trimmed.startsWith('[');
}

function isValidJson(value: string): boolean {
  try { JSON.parse(value); return true; } catch { return false; }
}

function migrateStorage(storage: StorageLike): Pick<BrowserMigrationResult, 'migrated' | 'deduped' | 'conflicts' | 'invalid'> {
  const result = { migrated: [] as string[], deduped: [] as string[], conflicts: [] as string[], invalid: [] as string[] };
  const keys: string[] = [];
  try {
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (key) keys.push(key);
    }
  } catch {
    return result;
  }
  const legacyKeys = keys
    .map((key, index) => ({ key, index, prefix: legacyPrefixOf(key) }))
    .filter((entry): entry is { key: string; index: number; prefix: string } => entry.prefix !== null)
    .sort((left, right) => {
      const priority = LEGACY_PREFIXES.indexOf(left.prefix) - LEGACY_PREFIXES.indexOf(right.prefix);
      return priority !== 0 ? priority : left.index - right.index;
    });
  for (const entry of legacyKeys) {
    const key = entry.key;
    let oldValue: string | null = null;
    try { oldValue = storage.getItem(key); } catch { continue; }
    if (oldValue == null) continue;
    const target = targetKey(key, entry.prefix);
    let newValue: string | null = null;
    try { newValue = storage.getItem(target); } catch { continue; }

    if (newValue != null) {
      if (newValue === oldValue) {
        try { storage.removeItem(key); } catch { /* keep old copy */ }
        result.deduped.push(key);
      } else {
        // 目标键已有值：保留新值，旧键留作恢复副本，不静默选边。
        result.conflicts.push(`${key} -> ${target}`);
      }
      continue;
    }

    const invalid = looksLikeJson(oldValue) && !isValidJson(oldValue);
    try {
      storage.setItem(target, oldValue);
      if (storage.getItem(target) === oldValue) {
        if (!invalid) storage.removeItem(key);
        (invalid ? result.invalid : result.migrated).push(key);
      }
    } catch { /* 配额或隐私模式：保留旧键，下次再试 */ }
  }
  return result;
}

/**
 * 运行一次性迁移。时间参数只用于测试与可重复验证；生产调用不传。
 */
export function migrateLegacyBrowserStorage(now: number = Date.now()): BrowserMigrationResult {
  const empty: BrowserMigrationResult = { skipped: true, migrated: [], deduped: [], conflicts: [], invalid: [] };
  if (typeof window === 'undefined' || now > BROWSER_MIGRATION_DEADLINE) return empty;
  const result: BrowserMigrationResult = { skipped: false, migrated: [], deduped: [], conflicts: [], invalid: [] };
  const storages: StorageLike[] = [];
  try { storages.push(window.localStorage); } catch { /* unavailable */ }
  try { storages.push(window.sessionStorage); } catch { /* unavailable */ }
  for (const storage of storages) {
    const partial = migrateStorage(storage);
    result.migrated.push(...partial.migrated);
    result.deduped.push(...partial.deduped);
    result.conflicts.push(...partial.conflicts);
    result.invalid.push(...partial.invalid);
  }
  try {
    window.localStorage.setItem(BROWSER_MIGRATION_MARKER, String(now));
    window.localStorage.setItem(BROWSER_MIGRATION_REPORT, JSON.stringify({
      at: new Date(now).toISOString(),
      migrated: result.migrated.length,
      deduped: result.deduped.length,
      conflicts: result.conflicts,
      invalid: result.invalid,
    }));
  } catch { /* 忽略配额 */ }
  return result;
}
