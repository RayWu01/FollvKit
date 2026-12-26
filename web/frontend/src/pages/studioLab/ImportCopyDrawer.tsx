/**
 * 从正式内容库只读导入一份副本，用于并排验收。
 *
 * 只调用 GET /api/contents；导入的是副本，实验里的保存不会写回正式稿件，
 * 也不复制正式媒体文件（只保留标题、正文、标签和平台稿文字）。
 */

import { useEffect, useMemo, useState } from 'react';
import Button from '../../components/ui/Button';
import Drawer from '../../components/ui/Drawer';
import { IconAlert, IconRefresh } from '../../components/icons';
import { fetchContents } from '../../lib/api';
import type { ContentDocument } from '../../lib/api';
import styles from '../StudioLab.module.css';

export interface ImportCopyDrawerProps {
  open: boolean;
  onClose: () => void;
  onImport: (doc: ContentDocument) => void;
}

export default function ImportCopyDrawer({ open, onClose, onImport }: ImportCopyDrawerProps) {
  const [data, setData] = useState<{ loading: boolean; error: string; docs: ContentDocument[] }>({
    loading: false, error: '', docs: [],
  });
  const [query, setQuery] = useState('');

  const load = () => {
    setData({ loading: true, error: '', docs: [] });
    fetchContents()
      .then((docs) => setData({ loading: false, error: '', docs }))
      .catch((reason: unknown) => setData({
        loading: false,
        error: `读取正式内容库失败：${reason instanceof Error ? reason.message : String(reason)}。没有改写任何正式稿件。`,
        docs: [],
      }));
  };

  useEffect(() => {
    if (!open) return;
    setQuery('');
    load();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const filtered = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    if (!keyword) return data.docs;
    return data.docs.filter((doc) => `${doc.title} ${doc.id}`.toLowerCase().includes(keyword));
  }, [data.docs, query]);

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title="只读导入正式稿件副本"
      description="复制标题、正文、标签和平台稿文字用于并排比对；媒体按原路径只读引用，不复制、不写回原稿，也不带发布记录或定时任务。"
      width={600}
      footer={(
        <div className={styles.drawerFooter}>
          <span className={styles.muted}>共 {data.docs.length} 篇正式稿件</span>
          <span className={styles.spacer} />
          <Button variant="secondary" onClick={onClose}>关闭</Button>
        </div>
      )}
    >
      <div className={styles.toolbarInline}>
        <input className={styles.input} value={query} placeholder="按标题或内容 ID 搜索" aria-label="搜索正式稿件"
          onChange={(event) => setQuery(event.target.value)} />
        <Button size="sm" variant="ghost" icon={<IconRefresh size={13} />} onClick={load}>刷新</Button>
      </div>
      {data.loading && <p className={styles.muted} role="status">正在读取正式内容库…</p>}
      {data.error && (
        <div className={styles.inlineError} role="alert">
          <IconAlert size={14} /> {data.error}
          <Button size="sm" variant="ghost" onClick={load}>重试</Button>
        </div>
      )}
      {!data.loading && !data.error && filtered.length === 0 && (
        <p className={styles.muted}>没有可导入的正式稿件。</p>
      )}
      <ul className={styles.copyList}>
        {filtered.map((doc) => {
          const variants = doc.variants?.filter((item) => item.status !== 'empty') ?? [];
          return (
            <li key={doc.id}>
              <div className={styles.copyMain}>
                <b>{doc.title || '未命名稿件'}</b>
                <span className={styles.muted}>
                  {doc.id} · rev {doc.revision} · {variants.length} 个平台稿
                  {doc.missing_media?.length ? ` · ${doc.missing_media.length} 个缺失媒体` : ''}
                </span>
                <span className={styles.copyVariants}>
                  {variants.slice(0, 4).map((variant) => (
                    <span key={variant.specId} className={styles.copyChip}>{variant.specId}</span>
                  ))}
                  {(doc.variants?.length ?? 0) > 4 && <span className={styles.copyChip}>+{(doc.variants?.length ?? 0) - 4}</span>}
                </span>
              </div>
              <Button size="sm" variant="secondary" onClick={() => { onImport(doc); onClose(); }}>导入副本</Button>
            </li>
          );
        })}
      </ul>
      <p className={styles.capabilityNote}>
        正式内容库里的发布记录、定时任务和账号状态不会复制。已移除的平台稿、legacy overrides 和缺失媒体会在副本里记录数量，供替换前核对；
        原稿的删除、归档、发布状态不受实验操作影响。
      </p>
    </Drawer>
  );
}
