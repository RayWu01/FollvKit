import { useCallback, useEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import BreakdownStudioNew from './BreakdownStudioNew';
import BreakdownStudioArchive from './BreakdownStudioArchive';
import BreakdownStudioPlans from './BreakdownStudioPlans';
import BreakdownLegacyArchive from './BreakdownLegacyArchive';
import { IconCheck, IconAlert, IconChart, IconPlus } from './icons';
import { parsePageRoute } from '../lib/pageRoute';
import { cx } from './breakdownStudioShared';

type Tab = 'new' | 'archive' | 'legacy' | 'plans';

const TAB_KEY = 'follvkit_bs_tab_v1';

interface PageProps {
  persona: string;
  onOpenIdeas: () => void;
  onOpenSkills?: () => void;
}

function tabFromHash(): Tab {
  const route = parsePageRoute(window.location.hash);
  if (route?.page === 'breakdown' && route.rest.startsWith('work/')) return 'archive';
  if (route?.page === 'breakdown' && route.rest.startsWith('legacy')) return 'legacy';
  try {
    const saved = localStorage.getItem(TAB_KEY);
    if (saved === 'archive' || saved === 'legacy' || saved === 'plans' || saved === 'new') return saved;
  } catch { /* 隐私模式 */ }
  return 'new';
}

function workIdFromHash(): string {
  const route = parsePageRoute(window.location.hash);
  if (route?.page !== 'breakdown') return '';
  const match = /^work\/([^/]+)/.exec(route.rest || '');
  return match ? match[1] : '';
}

function runIdFromHash(): string {
  const route = parsePageRoute(window.location.hash);
  if (route?.page !== 'breakdown') return '';
  const match = /^work\/[^/]+\/run\/([^/]+)/.exec(route.rest || '');
  return match ? match[1] : '';
}

export default function BreakdownStudioPage({ persona, onOpenIdeas, onOpenSkills }: PageProps) {
  const [tab, setTab] = useState<Tab>(tabFromHash);
  const [archiveWorkId, setArchiveWorkId] = useState(workIdFromHash);
  const [archiveRunId, setArchiveRunId] = useState(runIdFromHash);
  const [seedWorkId, setSeedWorkId] = useState('');
  const [seedToken, setSeedToken] = useState(0);
  const [refreshKey, setRefreshKey] = useState(0);
  const [toast, setToast] = useState<{ id: number; text: string; error: boolean } | null>(null);
  const toastTimer = useRef<number | null>(null);

  const showToast = useCallback((text: string, error = false) => {
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    const id = Date.now();
    setToast({ id, text, error });
    toastTimer.current = window.setTimeout(() => setToast((current) => (current?.id === id ? null : current)), 3200);
  }, []);

  useEffect(() => () => {
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
  }, []);

  useEffect(() => {
    try { localStorage.setItem(TAB_KEY, tab); } catch { /* 存储不可用不影响切页 */ }
    if (tab === 'legacy') {
      const hash = '#/breakdown/legacy';
      if (window.location.hash.startsWith('#/breakdown') && window.location.hash !== hash) {
        window.history.replaceState(null, '', hash);
      }
    } else if (tab !== 'archive') {
      const hash = '#/breakdown';
      if (window.location.hash.startsWith('#/breakdown') && window.location.hash !== hash) {
        window.history.replaceState(null, '', hash);
      }
    }
  }, [tab]);

  // 地址栏深链：刷新/外部链接打开某条档案（旧 `#/breakdownStudio/work/...` 会被 pageRoute 归一）
  useEffect(() => {
    const onHash = () => {
      const id = workIdFromHash();
      if (id) {
        setArchiveWorkId(id);
        setArchiveRunId(runIdFromHash());
        setTab('archive');
        return;
      }
      const route = parsePageRoute(window.location.hash);
      if (route?.page === 'breakdown' && route.rest.startsWith('legacy')) setTab('legacy');
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const switchTab = (next: Tab) => {
    setTab(next);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const order: Tab[] = ['new', 'archive', 'legacy', 'plans'];
    const index = order.indexOf(tab);
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      switchTab(order[(index + 1) % order.length]);
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      switchTab(order[(index - 1 + order.length) % order.length]);
    }
  };

  const openArchive = (workId: string, runId?: string) => {
    setArchiveWorkId(workId);
    setArchiveRunId(runId || '');
    setRefreshKey((value) => value + 1);
    setTab('archive');
    const hash = `#/breakdown/work/${workId}${runId ? `/run/${runId}` : ''}`;
    if (window.location.hash !== hash) window.history.replaceState(null, '', hash);
  };

  const continueWork = (workId: string) => {
    setSeedWorkId(workId);
    setSeedToken((value) => value + 1);
    setTab('new');
  };

  return (
    <div className={cx('page-scroll page-canvas studioPage')}>
      <header className={cx('page-head')}>
        <div>
          <h1 className={cx('page-title')}><IconChart size={21} /> 爆款拆解</h1>
          <p className={cx('page-subtitle')}>
            阶段 A 先用本地脚本零 AI 抓取材料，阶段 B 弹窗选择爆款拆解 Skill 并确认 Token 预估后执行，结果按通用分节渲染。
          </p>
        </div>
        <div className={cx('page-head-actions')}>
          {tab !== 'new' && (
            <button className={cx('btn btn-sm btn-primary')} onClick={() => switchTab('new')}>
              <IconPlus size={12} /> 新建拆解
            </button>
          )}
        </div>
      </header>

      <div className={cx('studioTabs')} role="tablist" aria-label="爆款拆解">
        {([['new', '新建拆解'], ['archive', '拆解档案'], ['legacy', '历史旧版拆解'], ['plans', '拆解方案']] as [Tab, string][]).map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={tab === key}
            tabIndex={tab === key ? 0 : -1}
            className={cx('studioTab', tab === key && 'isActive')}
            onClick={() => switchTab(key)}
            onKeyDown={onKeyDown}
          >
            {label}
          </button>
        ))}
      </div>

      <section className={cx('studioPanel')} hidden={tab !== 'new'} aria-label="新建拆解">
        <BreakdownStudioNew
          persona={persona}
          seedWorkId={seedWorkId}
          seedToken={seedToken}
          onViewArchive={openArchive}
          onOpenPlans={() => switchTab('plans')}
          onOpenSkills={onOpenSkills}
          showToast={showToast}
        />
      </section>
      <section className={cx('studioPanel')} hidden={tab !== 'archive'} aria-label="拆解档案">
        <BreakdownStudioArchive
          initialWorkId={archiveWorkId}
          initialRunId={archiveRunId}
          refreshKey={refreshKey}
          onOpenIdeas={onOpenIdeas}
          onContinue={continueWork}
          showToast={showToast}
        />
      </section>
      <section className={cx('studioPanel')} hidden={tab !== 'legacy'} aria-label="历史旧版拆解">
        <BreakdownLegacyArchive showToast={showToast} />
      </section>
      <section className={cx('studioPanel')} hidden={tab !== 'plans'} aria-label="拆解方案">
        <BreakdownStudioPlans showToast={showToast} />
      </section>

      {toast && (
        <div className={cx('studioToast', toast.error ? 'isError' : 'isOk')} role="status">
          {toast.error ? <IconAlert size={14} /> : <IconCheck size={14} />}
          <span>{toast.text}</span>
        </div>
      )}
    </div>
  );
}
