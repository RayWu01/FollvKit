import { useState } from 'react';
import Button from './ui/Button';
import { IconX } from './icons';
import type { Page } from './Sidebar';
import { formatAge, isSnapshotFresh, readLatestTrendSnapshot, snapshotAgeMs } from '../lib/trendCache';
import {
  buildDiscoverTip,
  dismissDiscoverTip,
  isDiscoverTipDismissed,
  readWatchlistCount,
} from '../lib/discoverTip';
import type { DiscoverTipCopy } from '../lib/discoverTip';
import styles from './DiscoverTip.module.css';

interface DiscoverTipProps {
  onNavigate: (page: Page) => void;
}

function currentTip(): DiscoverTipCopy {
  const snapshot = readLatestTrendSnapshot();
  const age = snapshot ? snapshotAgeMs(snapshot) : null;
  return buildDiscoverTip({
    watchlistCount: readWatchlistCount(),
    hasTrendSnapshot: Boolean(snapshot),
    trendFresh: snapshot ? isSnapshotFresh(snapshot) : false,
    trendAgeText: age !== null ? formatAge(age) : undefined,
  });
}

/** 工作台顶部的发现轻提示：按本地状态给一条最短引导，可关闭且记住选择。 */
export default function DiscoverTip({ onNavigate }: DiscoverTipProps) {
  const [dismissed, setDismissed] = useState(() => isDiscoverTipDismissed());
  const [tip] = useState(() => currentTip());

  if (dismissed) return null;

  const close = () => {
    dismissDiscoverTip();
    setDismissed(true);
  };

  return (
    <div className={[styles.tip, tip.quiet ? styles.quiet : ''].filter(Boolean).join(' ')} role="status">
      <span className={styles.text}>{tip.text}</span>
      <Button variant="ghost" size="sm" onClick={() => onNavigate(tip.target)}>
        {tip.actionLabel}
      </Button>
      <button type="button" className={styles.close} aria-label="关闭发现提示" onClick={close}>
        <IconX size={14} />
      </button>
    </div>
  );
}
