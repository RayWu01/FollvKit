import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';

const require = createRequire(new URL('../../web/frontend/package.json', import.meta.url));
const ts = require('typescript');
const source = readFileSync(new URL('../../web/frontend/src/lib/browserStorageMigration.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
});

class FakeStorage {
  constructor(entries = {}) { this.entries = new Map(Object.entries(entries)); this.failWrites = false; }
  get length() { return this.entries.size; }
  key(index) { return [...this.entries.keys()][index] ?? null; }
  getItem(key) { return this.entries.has(key) ? this.entries.get(key) : null; }
  setItem(key, value) {
    if (this.failWrites) throw new Error('QuotaExceededError');
    this.entries.set(key, String(value));
  }
  removeItem(key) { this.entries.delete(key); }
}

function load({ local = {}, session = {} } = {}) {
  const localStorage = new FakeStorage(local);
  const sessionStorage = new FakeStorage(session);
  const exports = {};
  runInNewContext(outputText, {
    exports,
    Date,
    JSON,
    String,
    window: { localStorage, sessionStorage },
  });
  return { exports, localStorage, sessionStorage };
}

const NOW = Date.UTC(2026, 11, 25);

test('only legacy keys are copied to the new prefix and removed', () => {
  const view = load({ local: { rilooo_theme: 'dark', easel_sessions: '{"a":1}' } });
  const result = view.exports.migrateLegacyBrowserStorage(NOW);
  assert.deepEqual([...result.migrated].sort(), ['easel_sessions', 'rilooo_theme']);
  assert.equal(view.localStorage.getItem('follvkit_theme'), 'dark');
  assert.equal(view.localStorage.getItem('follvkit_sessions'), '{"a":1}');
  assert.equal(view.localStorage.getItem('rilooo_theme'), null);
  assert.equal(view.localStorage.getItem('easel_sessions'), null);
});

test('only new keys are left untouched', () => {
  const view = load({ local: { follvkit_theme: 'light' } });
  const result = view.exports.migrateLegacyBrowserStorage(NOW);
  assert.deepEqual([...result.migrated], []);
  assert.equal(view.localStorage.getItem('follvkit_theme'), 'light');
});

test('identical old and new values dedupe the legacy key', () => {
  const view = load({ local: { easel_page: 'content', follvkit_page: 'content' } });
  const result = view.exports.migrateLegacyBrowserStorage(NOW);
  assert.deepEqual([...result.deduped], ['easel_page']);
  assert.equal(view.localStorage.getItem('follvkit_page'), 'content');
  assert.equal(view.localStorage.getItem('easel_page'), null);
});

test('different old and new values keep the new value, keep the old as recovery, and report a conflict', () => {
  const view = load({ local: { rilooo_page: 'content', follvkit_page: 'library' } });
  const result = view.exports.migrateLegacyBrowserStorage(NOW);
  assert.equal(result.conflicts.length, 1);
  assert.equal(view.localStorage.getItem('follvkit_page'), 'library');
  assert.equal(view.localStorage.getItem('rilooo_page'), 'content');
});

test('identical values from both legacy prefixes are merged into the new key', () => {
  const view = load({ local: { rilooo_page: 'content', easel_page: 'content' } });
  const result = view.exports.migrateLegacyBrowserStorage(NOW);
  assert.deepEqual([...result.migrated], ['rilooo_page']);
  assert.deepEqual([...result.deduped], ['easel_page']);
  assert.deepEqual([...result.conflicts], []);
  assert.equal(view.localStorage.getItem('follvkit_page'), 'content');
  assert.equal(view.localStorage.getItem('rilooo_page'), null);
  assert.equal(view.localStorage.getItem('easel_page'), null);
});

test('the newer rilooo prefix wins and a differing easel value stays as a conflict', () => {
  const view = load({ local: { rilooo_page: 'newer', easel_page: 'older' } });
  const result = view.exports.migrateLegacyBrowserStorage(NOW);
  assert.deepEqual([...result.migrated], ['rilooo_page']);
  assert.deepEqual([...result.conflicts], ['easel_page -> follvkit_page']);
  assert.equal(view.localStorage.getItem('follvkit_page'), 'newer');
  assert.equal(view.localStorage.getItem('rilooo_page'), null);
  assert.equal(view.localStorage.getItem('easel_page'), 'older');
});

test('corrupt JSON is copied but the legacy key is retained for recovery', () => {
  const view = load({ local: { rilooo_sessions: '{broken' } });
  const result = view.exports.migrateLegacyBrowserStorage(NOW);
  assert.deepEqual([...result.invalid], ['rilooo_sessions']);
  assert.equal(view.localStorage.getItem('follvkit_sessions'), '{broken');
  assert.equal(view.localStorage.getItem('rilooo_sessions'), '{broken');
});

test('corrupt JSON from easel is copied but the legacy key is retained for recovery', () => {
  const view = load({ local: { easel_sessions: '[broken' } });
  const result = view.exports.migrateLegacyBrowserStorage(NOW);
  assert.deepEqual([...result.invalid], ['easel_sessions']);
  assert.equal(view.localStorage.getItem('follvkit_sessions'), '[broken');
  assert.equal(view.localStorage.getItem('easel_sessions'), '[broken');
});

test('sessionStorage keys are migrated too', () => {
  const view = load({ session: { 'rilooo_pending_turn:1': 't1', 'easel-content-active': 'doc1' } });
  view.exports.migrateLegacyBrowserStorage(NOW);
  assert.equal(view.sessionStorage.getItem('follvkit_pending_turn:1'), 't1');
  assert.equal(view.sessionStorage.getItem('follvkit-content-active'), 'doc1');
  assert.equal(view.sessionStorage.getItem('rilooo_pending_turn:1'), null);
  assert.equal(view.sessionStorage.getItem('easel-content-active'), null);
});

test('expired migration is a no-op', () => {
  const view = load({ local: { rilooo_theme: 'dark', easel_theme: 'dark' } });
  const result = view.exports.migrateLegacyBrowserStorage(Date.UTC(2028, 0, 1));
  assert.equal(result.skipped, true);
  assert.equal(view.localStorage.getItem('rilooo_theme'), 'dark');
  assert.equal(view.localStorage.getItem('easel_theme'), 'dark');
  assert.equal(view.localStorage.getItem('follvkit_theme'), null);
  assert.equal(view.localStorage.getItem('follvkit_browser_migrated_v2'), null);
});

test('running twice is idempotent', () => {
  const view = load({ local: { rilooo_theme: 'dark' } });
  view.exports.migrateLegacyBrowserStorage(NOW);
  const second = view.exports.migrateLegacyBrowserStorage(NOW);
  assert.deepEqual([...second.migrated], []);
  assert.equal(view.localStorage.getItem('follvkit_theme'), 'dark');
});

test('write failures keep the legacy value and do not throw', () => {
  const view = load({ local: { rilooo_theme: 'dark' } });
  view.localStorage.failWrites = true;
  const result = view.exports.migrateLegacyBrowserStorage(NOW);
  assert.deepEqual([...result.migrated], []);
  assert.equal(view.localStorage.getItem('rilooo_theme'), 'dark');
});

test('migration writes the v2 marker and report under the new prefix', () => {
  const view = load({ local: { rilooo_theme: 'dark' } });
  view.exports.migrateLegacyBrowserStorage(NOW);
  assert.equal(view.localStorage.getItem('follvkit_browser_migrated_v2'), String(NOW));
  const report = JSON.parse(view.localStorage.getItem('follvkit_browser_migration_report'));
  assert.equal(report.migrated, 1);
  assert.equal(report.deduped, 0);
  assert.deepEqual(report.conflicts, []);
  assert.deepEqual(report.invalid, []);
});
