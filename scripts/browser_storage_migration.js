/*
 * FollvKit 浏览器存储恢复工具（独立，不随应用打包）
 *
 * 用途：如果应用内置的一次性迁移已在 2027-06-30 截止，或某次写入被浏览器隐私模式
 * 阻止，可在 FollvKit 同源页面（http://localhost:7860/）的开发者工具 Console 里
 * 粘贴本文件全部内容并回车，手动把旧前缀 `easel` / `rilooo` 的键搬到 `follvkit`。
 *
 * 规则与 web/frontend/src/lib/browserStorageMigration.ts 一致：
 *   - 目标键不存在 → 复制并校验后删除旧键（损坏 JSON 保留旧键）；
 *   - 目标键已存在且相同 → 删除旧键；
 *   - 目标键已存在且不同 → 保留新键与旧键，打印冲突；
 *   - 旧值是损坏 JSON → 照拷但保留旧键。
 *   - 两个旧前缀映射到同一目标键时，较新的 `rilooo` 先处理；`easel` 值不同则保留旧键并报告冲突。
 *
 * 本文件是唯一允许在正常运行包之外保留旧前缀字串的位置之一，属于迁移工具。
 */
(function follvkitBrowserStorageRecovery() {
  var TARGET_PREFIX = 'follvkit';
  var LEGACY_PREFIXES = ['rilooo', 'easel'];
  var report = { migrated: [], deduped: [], conflicts: [], invalid: [] };

  function legacyPrefixOf(key) {
    for (var index = 0; index < LEGACY_PREFIXES.length; index += 1) {
      if (key.indexOf(LEGACY_PREFIXES[index]) === 0) return LEGACY_PREFIXES[index];
    }
    return null;
  }

  function targetKey(key, prefix) {
    return TARGET_PREFIX + key.slice(prefix.length);
  }

  function looksLikeJson(value) {
    var trimmed = value.replace(/^\s+/, '');
    return trimmed.charAt(0) === '{' || trimmed.charAt(0) === '[';
  }

  function isValidJson(value) {
    try { JSON.parse(value); return true; } catch (error) { return false; }
  }

  function migrate(storage) {
    var entries = [];
    for (var index = 0; index < storage.length; index += 1) {
      var key = storage.key(index);
      if (!key) continue;
      var prefix = legacyPrefixOf(key);
      if (prefix !== null) entries.push({ key: key, index: index, prefix: prefix });
    }
    entries.sort(function (left, right) {
      var priority = LEGACY_PREFIXES.indexOf(left.prefix) - LEGACY_PREFIXES.indexOf(right.prefix);
      return priority !== 0 ? priority : left.index - right.index;
    });
    entries.forEach(function (entry) {
      var key = entry.key;
      var oldValue = storage.getItem(key);
      if (oldValue == null) return;
      var target = targetKey(key, entry.prefix);
      var newValue = storage.getItem(target);
      if (newValue != null) {
        if (newValue === oldValue) {
          storage.removeItem(key);
          report.deduped.push(key);
        } else {
          report.conflicts.push(key + ' -> ' + target);
        }
        return;
      }
      var invalid = looksLikeJson(oldValue) && !isValidJson(oldValue);
      storage.setItem(target, oldValue);
      if (storage.getItem(target) === oldValue && !invalid) storage.removeItem(key);
      (invalid ? report.invalid : report.migrated).push(key);
    });
  }

  try { migrate(window.localStorage); } catch (error) { report.localStorageError = String(error); }
  try { migrate(window.sessionStorage); } catch (error) { report.sessionStorageError = String(error); }

  try {
    localStorage.setItem('follvkit_browser_migrated_v2', String(Date.now()));
    localStorage.setItem('follvkit_browser_migration_report', JSON.stringify({
      at: new Date().toISOString(), manual: true,
      migrated: report.migrated.length, deduped: report.deduped.length,
      conflicts: report.conflicts, invalid: report.invalid,
    }));
  } catch (error) { /* quota */ }

  console.log('[FollvKit] browser storage recovery', report);
  return report;
})();
