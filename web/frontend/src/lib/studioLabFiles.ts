/**
 * 实验文件区（IndexedDB）。
 *
 * localStorage 只存素材元数据与稳定引用；图片/视频的字节放在这里：
 * - 用户上传的素材；刷新后按 fileId 重新取 blob 生成临时 URL（不持久化 blob URL）；
 * - 交付时生成的不可变副本（copyId），保证旧回执不会跟着新稿变化。
 *
 * 打不开 IndexedDB（隐私模式、配额满）时抛错，由界面给出具体说明并保留可重试入口，
 * 不把失败吞掉、不生成假的「已保存」。
 */

import { STUDIO_LAB_FILES_DB } from './studioLab';

export interface LabStoredFile {
  id: string;
  name: string;
  mime: string;
  bytes: number;
  blob: Blob;
  createdAt: string;
  origin: 'upload' | 'delivery-copy';
}

interface StoredRow extends LabStoredFile {
  createdAt: string;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  const created: Promise<IDBDatabase> = new Promise<IDBDatabase>((resolve, reject) => {
    const factory = typeof indexedDB === 'undefined' ? null : indexedDB;
    if (!factory) {
      reject(new Error('当前浏览器不支持 IndexedDB，无法保存实验素材'));
      return;
    }
    const request = factory.open(STUDIO_LAB_FILES_DB, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('files')) db.createObjectStore('files', { keyPath: 'id' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error(`打不开实验文件区：${request.error?.message ?? '未知错误'}`));
    request.onblocked = () => reject(new Error('实验文件区被另一个页面占用，请关闭其它标签页后重试'));
  }).catch((error: unknown) => {
    dbPromise = null;
    throw error instanceof Error ? error : new Error(String(error));
  });
  dbPromise = created;
  return created;
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(new Error(tx.error?.message ?? '实验文件区写入失败'));
    tx.onabort = () => reject(new Error(tx.error?.message ?? '实验文件区写入被取消'));
  });
}

function makeFileId(prefix: string): string {
  const cryptoApi = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (cryptoApi?.randomUUID) return `${prefix}_${cryptoApi.randomUUID()}`;
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export async function putLabBlob(input: {
  name: string;
  mime: string;
  blob: Blob;
  origin: LabStoredFile['origin'];
  id?: string;
}): Promise<LabStoredFile> {
  const db = await openDb();
  const id = input.id ?? makeFileId(input.origin === 'delivery-copy' ? 'copy' : 'file');
  const row: StoredRow = {
    id,
    name: input.name,
    mime: input.mime || input.blob.type || 'application/octet-stream',
    bytes: input.blob.size,
    blob: input.blob,
    createdAt: new Date().toISOString(),
    origin: input.origin,
  };
  const tx = db.transaction('files', 'readwrite');
  tx.objectStore('files').put(row);
  await txDone(tx);
  return row;
}

export async function putUploadFile(file: File): Promise<LabStoredFile> {
  return putLabBlob({ name: file.name, mime: file.type, blob: file, origin: 'upload' });
}

export async function getLabFile(id: string): Promise<LabStoredFile | null> {
  const db = await openDb();
  const tx = db.transaction('files', 'readonly');
  const request = tx.objectStore('files').get(id);
  const value = await new Promise<LabStoredFile | undefined>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result as LabStoredFile | undefined);
    request.onerror = () => reject(new Error(request.error?.message ?? '读取实验文件失败'));
  });
  return value ?? null;
}

export async function deleteLabFile(id: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction('files', 'readwrite');
  tx.objectStore('files').delete(id);
  await txDone(tx);
}

export async function listLabFileIds(): Promise<string[]> {
  const db = await openDb();
  const tx = db.transaction('files', 'readonly');
  const request = tx.objectStore('files').getAllKeys();
  const keys = await new Promise<IDBValidKey[]>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error(request.error?.message ?? '读取实验文件索引失败'));
  });
  return keys.map(String);
}

/** 把只读样例文件复制成回执副本；失败时返回具体原因，不伪造副本。 */
export async function copyUrlIntoStore(url: string, name: string, mime: string, id: string): Promise<LabStoredFile> {
  let response: Response;
  try {
    response = await fetch(url);
  } catch {
    throw new Error(`读取示例文件失败（${name}）：网络不可用或文件已移动`);
  }
  if (!response.ok) throw new Error(`读取示例文件失败（${name}）：HTTP ${response.status}`);
  const blob = await response.blob();
  return putLabBlob({ id, name, mime: mime || blob.type, blob, origin: 'delivery-copy' });
}

/** 已存在的文件 id 集合；用于识别「素材记录还在、文件没了」的失效引用。 */
export async function existingFileIds(ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  try {
    const db = await openDb();
    const tx = db.transaction('files', 'readonly');
    const store = tx.objectStore('files');
    const found = await Promise.all(ids.map((id) => new Promise<string | null>((resolve) => {
      const request = store.getKey(id);
      request.onsuccess = () => resolve(request.result === undefined ? null : id);
      request.onerror = () => resolve(null);
    })));
    return new Set(found.filter((id): id is string => !!id));
  } catch {
    return new Set();
  }
}
