import { useCallback, useEffect, useRef, useState } from 'react';
import { renderMarkdown } from '../lib/sanitize';
import {
  deleteBreakdown, fetchBreakdown, fetchBreakdowns, saveBreakdownToIdeas,
} from '../lib/api';
import type { BreakdownDetail, BreakdownItem, BreakdownState } from '../lib/api';
import { cx } from './breakdownStudioShared';
import {
  IconAlert, IconArchive, IconCheck, IconCopy, IconIdea, IconRefresh, IconTrash,
} from './icons';

interface Props {
  showToast: (text: string, error?: boolean) => void;
}

const STATE_LABEL: Record<BreakdownState, string> = {
  running: '旧版拆解中',
  done: '完成',
  failed: '失败',
  interrupted: '已中断',
};

function fmtTime(ts: number): string {
  const d = new Date(ts * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * RI-021：旧「爆款拆解」历史记录只读存档。
 * 只提供查看、删除、送入选题库；不再新建旧式拆解，也不提供旧版 AI 重跑。
 */
export default function BreakdownLegacyArchive({ showToast }: Props) {
  const [items, setItems] = useState<BreakdownItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<BreakdownDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const alive = useRef(true);

  useEffect(() => () => { alive.current = false; }, []);

  const loadList = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await fetchBreakdowns();
      if (!alive.current) return;
      const next = res.items || [];
      setItems(next);
      setLoadError('');
      setSelectedId((current) => current ?? next[0]?.id ?? null);
    } catch (error) {
      if (!alive.current) return;
      setLoadError(error instanceof Error ? error.message : '旧版拆解列表加载失败');
    } finally {
      if (alive.current && !silent) setLoading(false);
    }
  }, []);

  useEffect(() => { void loadList(); }, [loadList]);

  const loadDetail = useCallback(async (id: string) => {
    setDetailLoading(true);
    setDetailError('');
    try {
      const d = await fetchBreakdown(id);
      if (!alive.current) return;
      setDetail(d);
    } catch (error) {
      if (!alive.current) return;
      setDetail(null);
      setDetailError(error instanceof Error ? error.message : '旧版拆解详情加载失败');
    } finally {
      if (alive.current) setDetailLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!selectedId) { setDetail(null); return; }
    void loadDetail(selectedId);
  }, [selectedId, loadDetail]);

  const remove = async (id: string) => {
    const item = items.find((row) => row.id === id);
    if (!window.confirm(`确定删除旧版拆解「${item?.title || '未命名拆解'}」？\n已存入选题库的那份不受影响。`)) return;
    setBusyId(id);
    try {
      await deleteBreakdown(id);
      if (selectedId === id) {
        setSelectedId(null);
        setDetail(null);
      }
      await loadList(true);
      showToast('旧版拆解已删除');
    } catch (error) {
      if (alive.current) showToast(error instanceof Error ? error.message : '删除失败', true);
    } finally {
      if (alive.current) setBusyId(null);
    }
  };

  const saveToIdeas = async (id: string) => {
    setBusyId(id);
    try {
      const res = await saveBreakdownToIdeas(id);
      await loadList(true);
      if (selectedId === id) await loadDetail(id);
      showToast(res.already ? '这条之前已经存过了' : '已存入选题库');
    } catch (error) {
      if (alive.current) showToast(error instanceof Error ? error.message : '存入选题库失败', true);
    } finally {
      if (alive.current) setBusyId(null);
    }
  };

  const copyResult = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      showToast('已复制旧版拆解全文');
    } catch {
      showToast('复制失败，请手动选中', true);
    }
  };

  const detailReady = detail && selectedId && detail.id === selectedId;

  return (
    <div className={cx('legacyWrap')}>
      <div className={cx('legacyNotice')}>
        <IconArchive size={16} />
        <div>
          <strong>历史旧版拆解 · 只读存档</strong>
          <p>
            原「爆款拆解」历史记录保留在这里，仅支持查看、删除、送入选题库；
            旧接口只读兼容，不再新建或重跑旧式拆解。新建拆解请使用「新建拆解」。
          </p>
        </div>
      </div>

      <div className={cx('legacyGrid')}>
        <aside className={cx('legacySide')} aria-label="旧版拆解历史列表">
          <div className={cx('legacySideHead')}>
            <span className={cx('sectionLabel')}>旧版记录 <span className={cx('miniBadge')}>{items.length}</span></span>
            <button className={cx('btn btn-sm btn-ghost')} onClick={() => void loadList()}>
              <IconRefresh size={12} /> 刷新
            </button>
          </div>
          {loading && <div className={cx('centerState small')}><div className={cx('spinner')} /> 加载旧版记录…</div>}
          {!loading && loadError && (
            <div className={cx('noticeError')}>
              <IconAlert size={14} /> {loadError}
              <button className={cx('btn btn-sm')} onClick={() => void loadList()}>重试</button>
            </div>
          )}
          {!loading && !loadError && items.length === 0 && (
            <div className={cx('emptyBox small')}>
              <IconArchive size={22} />
              <p>没有旧版拆解历史记录。</p>
            </div>
          )}
          {!loading && !loadError && items.length > 0 && (
            <ul className={cx('legacyList')}>
              {items.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    className={cx('legacyItem', selectedId === item.id && 'isActive')}
                    onClick={() => setSelectedId(item.id)}
                    aria-current={selectedId === item.id ? 'true' : undefined}
                  >
                    <strong>{item.title || '未命名拆解'}</strong>
                    <span>
                      {STATE_LABEL[item.state] || item.state} · {fmtTime(item.created)} · {item.result_len} 字
                    </span>
                    <span className={cx('legacyTag')}>{item.recovered ? '历史回填 · 只读' : '只读存档'}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </aside>

        <section className={cx('legacyMain')} aria-label="旧版拆解详情">
          {!selectedId && !loading && (
            <div className={cx('emptyBox')}>
              <IconArchive size={26} />
              <p>从左侧选择一条旧版拆解记录查看。</p>
            </div>
          )}
          {detailLoading && <div className={cx('centerState')}><div className={cx('spinner')} /> 加载旧版拆解…</div>}
          {!detailLoading && detailError && (
            <div className={cx('noticeError')}>
              <IconAlert size={14} /> {detailError}
              <button className={cx('btn btn-sm')} onClick={() => selectedId && void loadDetail(selectedId)}>重试</button>
            </div>
          )}
          {!detailLoading && !detailError && detailReady && detail && (
            <article className={cx('legacyDetail')}>
              <header className={cx('legacyDetailHead')}>
                <div>
                  <h3>{detail.title || '未命名拆解'}</h3>
                  <p className={cx('mutedText')}>
                    {STATE_LABEL[detail.state] || detail.state} · {fmtTime(detail.created)}
                    {detail.persona ? ` · 画像 ${detail.persona}` : ''}
                    {detail.recovered ? ' · 历史回填记录' : ''}
                  </p>
                </div>
                <span className={cx('miniBadge')}>只读存档</span>
              </header>
              {detail.recovered && (
                <p className={cx('miniNotice')}>早期拆解，原始输入没有保存；结果全文已完整保留，仅供查看与转存。</p>
              )}
              {(detail.state === 'failed' || detail.state === 'interrupted') && (
                <div className={cx('noticeError')}>
                  <IconAlert size={14} />
                  <div>
                    <strong>{detail.state === 'failed' ? '这次旧版拆解失败了' : '这次旧版拆解被中断'}</strong>
                    <p>{detail.error || '没有拿到具体原因'}</p>
                  </div>
                </div>
              )}
              {detail.state === 'done' && (
                <>
                  <div
                    className={cx('legacyMd prose')}
                    dangerouslySetInnerHTML={{ __html: renderMarkdown(detail.result) }}
                  />
                  <div className={cx('legacyActions')}>
                    <button
                      className={cx('btn btn-sm', detail.idea_id && 'btn-ghost')}
                      disabled={busyId === detail.id}
                      onClick={() => void saveToIdeas(detail.id)}
                    >
                      <IconIdea size={14} /> {detail.idea_id ? '已存入选题库' : '送入选题库'}
                    </button>
                    <button className={cx('btn btn-sm btn-ghost')} onClick={() => void copyResult(detail.result)}>
                      <IconCopy size={13} /> 复制全文
                    </button>
                    <span className={cx('legacyActionGap')} />
                    <button className={cx('btn btn-sm btn-danger')} disabled={busyId === detail.id}
                      onClick={() => void remove(detail.id)}>
                      <IconTrash size={13} /> 删除
                    </button>
                  </div>
                  <p className={cx('hintText')}>只读兼容：旧版记录不再提供重跑或新建旧式拆解。</p>
                </>
              )}
              {detail.state !== 'done' && (
                <div className={cx('legacyActions')}>
                  <span className={cx('hintText')}>旧版记录只读保留；如需新拆解，请回到「新建拆解」。</span>
                  <span className={cx('legacyActionGap')} />
                  <button className={cx('btn btn-sm btn-danger')} disabled={busyId === detail.id}
                    onClick={() => void remove(detail.id)}>
                    <IconTrash size={13} /> 删除
                  </button>
                </div>
              )}
              {detail.state === 'done' && busyId === detail.id && (
                <p className={cx('hintText')} role="status"><IconCheck size={12} /> 处理中…</p>
              )}
            </article>
          )}
        </section>
      </div>
    </div>
  );
}
