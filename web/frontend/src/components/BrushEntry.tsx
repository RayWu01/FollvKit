import { useEffect, useMemo, useRef, useState } from 'react';
import styles from './BrushEntry.module.css';
/** 把空格分隔的类名映射到 CSS Module；未命中的 token 原样保留。 */
const cx = (...tokens: (string | false | null | undefined)[]) =>
  tokens.filter(Boolean).flatMap((t) => String(t).split(/\s+/)).filter(Boolean)
    .map((t) => styles[t] ?? t).join(' ');
import { CAPABILITY_MENU } from '../lib/capabilityMenu';
import type { CapabilityItem } from '../lib/capabilityMenu';
import { ENABLED_SKILLS } from '../lib/skillLibrary';

const DOT: Record<string, string> = { done: 's-done', ready: 's-ready', need: 's-need', incoming: 's-incoming' };

/** 笔入口：点开「能做的都在这」→ 选一项自动填进输入框。纯前端，选中即预填，不自动发送。 */
export default function BrushEntry({ onPick }: { onPick: (text: string) => void }) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState(0);
  const [q, setQ] = useState('');
  const wrapRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => { if (open) searchRef.current?.focus(); }, [open]);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [open]);

  const tabs = useMemo(() => {
    const keep = (it: CapabilityItem) => !it.skill || ENABLED_SKILLS.has(it.skill);
    return CAPABILITY_MENU.tabs
      .map((t) => ({ ...t, groups: t.groups.map((g) => ({ ...g, items: g.items.filter(keep) })).filter((g) => g.items.length > 0) }))
      .filter((t) => t.groups.length > 0);
  }, []);
  const all = useMemo(
    () => tabs.flatMap((t) => t.groups.flatMap((g) => g.items)),
    [tabs],
  );
  const pipeline = useMemo(() => all.find((x) => x.status === 'incoming'), [all]);

  const ql = q.trim().toLowerCase();
  const hit = (it: CapabilityItem) => !ql || `${it.label}${it.desc || ''}${it.skill || ''}`.toLowerCase().includes(ql);

  const pick = (it: CapabilityItem, pipe?: boolean) => {
    onPick(pipe ? '用「视频产线」做一支整片：' : `帮我做「${it.label}」`);
    setOpen(false);
  };

  return (
    <div className={cx('brush-entry', open && ' open')} ref={wrapRef}>
      <button type="button" className={cx('brush-btn')} onClick={() => setOpen((v) => !v)}
        aria-label="看看能做什么" title="看看能做什么">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <defs>
            <linearGradient id="brushHandleGrad" x1="12" y1="1.6" x2="12" y2="11.6" gradientUnits="userSpaceOnUse">
              <stop offset="0" stopColor="#8adfce" /><stop offset="1" stopColor="#45b0b4" />
            </linearGradient>
            <linearGradient id="brushTipGrad" x1="12" y1="13.2" x2="12" y2="22.6" gradientUnits="userSpaceOnUse">
              <stop offset="0" stopColor="#2f6fae" /><stop offset="1" stopColor="#222e83" />
            </linearGradient>
          </defs>
          <g transform="rotate(45 12 12)">
            <rect x="11.15" y="1.6" width="1.7" height="10" rx=".85" fill="url(#brushHandleGrad)" />
            <rect x="10.6" y="11.5" width="2.8" height="1.75" rx=".6" fill="#b9e3d9" stroke="#7fb3aa" strokeWidth=".3" />
            <path d="M10.7 13.2 C9.95 16.6 10.2 19.9 11.95 22.6 C13.7 19.9 13.95 16.6 13.2 13.2 Z" fill="url(#brushTipGrad)" />
            <path d="M11.95 13.6 L11.95 21.2" stroke="#1d2c6f" strokeWidth=".4" strokeLinecap="round" opacity=".38" />
          </g>
        </svg>
        <span className={cx('brush-mark')} aria-hidden="true" />
        <span className={cx('brush-tip')}>看看能做什么</span>
      </button>

      {open && (
        <div className={cx('brush-panel')} role="dialog" aria-label="能做的都在这">
          <div className={cx('brush-panel-head')}>
            <div className={cx('brush-panel-headline')}>
              <div className={cx('brush-panel-title')}>能做的都在这</div>
              <div className={cx('brush-panel-sub')}>选一个 → 自动填进输入框；「管线」件走整片产线</div>
            </div>
            <input ref={searchRef} className={cx('brush-search')} placeholder="搜索…" value={q}
              onChange={(e) => setQ(e.target.value)} />
            <button type="button" className={cx('brush-close')} onClick={() => setOpen(false)} aria-label="关闭">×</button>
          </div>
          <div className={cx('brush-tabs')}>
            {tabs.map((t, i) => (
              <button type="button" key={t.id} className={cx('brush-tab', i === tab && ' on')}
                onClick={() => setTab(i)}>{t.label}</button>
            ))}
          </div>
          <div className={cx('brush-body')}>
            {pipeline && hit(pipeline) && (
              <div className={cx('brush-grp')}>
                <div className={cx('brush-grp-name')}>整片级 · 走独立管线</div>
                <button type="button" className={cx('brush-item brush-item-pipe')} onClick={() => pick(pipeline, true)}>
                  <span className={cx('brush-dot', (DOT[pipeline.status || 'ready'] || 's-ready'))} />
                  <span className={cx('brush-il')}>{pipeline.label}</span>
                  <span className={cx('brush-chip-pipe')}>管线</span>
                  <span className={cx('brush-idesc')}>{pipeline.desc}</span>
                  <span className={cx('brush-iadd')}>＋</span>
                </button>
              </div>
            )}
            {tabs[tab] && tabs[tab].groups.map((g) => {
              const items = g.items.filter((it) => it.status !== 'incoming' && hit(it));
              if (!items.length) return null;
              return (
                <div key={g.label} className={cx('brush-grp')}>
                  <div className={cx('brush-grp-name')}>{g.label} · {items.length}</div>
                  {items.map((it) => (
                    <button type="button" key={it.skill || it.label} className={cx('brush-item')} onClick={() => pick(it)}>
                      <span className={cx('brush-dot', (DOT[it.status || 'ready'] || 's-ready'))} />
                      <span className={cx('brush-il')}>{it.label}</span>
                      <span className={cx('brush-idesc')}>{it.desc}</span>
                      <span className={cx('brush-iadd')}>＋</span>
                    </button>
                  ))}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
