import { useEffect, useState } from 'react';
import Badge from './ui/Badge';
import Button from './ui/Button';
import Card from './ui/Card';
import { IconChart, IconIdea, IconOutputs, IconPublish } from './icons';
import styles from './ReviewPage.module.css';

export type ReviewTab = 'analytics' | 'postReview' | 'reviewNotes';

const REVIEW_TABS: {
  key: ReviewTab;
  label: string;
  summary: string;
  contents: string;
  approach: string;
  nextAction: { label: string; target: 'publish' | 'outputs' | 'ideas' };
}[] = [
  {
    key: 'analytics',
    label: '数据总览',
    summary: '按平台、账号、栏目和日期查看整体发文表现',
    contents: '各账号的发文量、播放或阅读、互动和涨粉，以及栏目表现。',
    approach: '导入平台后台报表，按平台、账号、栏目和日期筛选，同一指标按平台口径展示。',
    nextAction: { label: '去发布中心核对已发记录', target: 'publish' },
  },
  {
    key: 'postReview',
    label: '作品复盘',
    summary: '按单篇作品回看策划目标、实际表现与多平台差异',
    contents: '单篇作品的策划目标、实际表现、读者反馈，以及不同平台版本的差异。',
    approach: '通过发布记录关联原稿和选题，对照同账号的同类作品，记下哪些地方值得再试。',
    nextAction: { label: '去创作页核对原稿', target: 'outputs' },
  },
  {
    key: 'reviewNotes',
    label: '复盘笔记',
    summary: '沉淀可复用经验与下一次待验证假设',
    contents: '值得复用的做法、未达预期的原因和下一次想验证的问题。',
    approach: '把结论和对应作品、数据放在一起，需要继续验证的想法可以转为候选题。',
    nextAction: { label: '去选题库沉淀下一轮题目', target: 'ideas' },
  },
];

const VALID_TABS = new Set<ReviewTab>(['analytics', 'postReview', 'reviewNotes']);

function normalizeReviewTab(raw?: string | null): ReviewTab {
  if (raw && VALID_TABS.has(raw as ReviewTab)) return raw as ReviewTab;
  return 'analytics';
}

interface ReviewPageProps {
  initialTab?: string;
  onTabChange?: (tab: ReviewTab) => void;
  onOpenPublish?: () => void;
  onOpenOutputs?: () => void;
  onOpenIdeas?: () => void;
}

export default function ReviewPage({
  initialTab,
  onTabChange,
  onOpenPublish,
  onOpenOutputs,
  onOpenIdeas,
}: ReviewPageProps) {
  const [activeTab, setActiveTab] = useState<ReviewTab>(() => normalizeReviewTab(initialTab));

  useEffect(() => {
    if (!initialTab) return;
    const next = normalizeReviewTab(initialTab);
    setActiveTab(next);
  }, [initialTab]);

  const selectTab = (tab: ReviewTab) => {
    setActiveTab(tab);
    onTabChange?.(tab);
  };

  const current = REVIEW_TABS.find((item) => item.key === activeTab) ?? REVIEW_TABS[0];

  const handleAction = (target: 'publish' | 'outputs' | 'ideas') => {
    if (target === 'publish') onOpenPublish?.();
    else if (target === 'outputs') onOpenOutputs?.();
    else onOpenIdeas?.();
  };

  return (
    <div className={`${styles.page} page-scroll page-canvas`}>
      <header className="page-head">
        <div>
          <h1 className="page-title">
            <IconChart size={21} />
            复盘
            <Badge tone="draft" dot>建设中</Badge>
          </h1>
          <p className="page-subtitle">
            统一收拢数据总览、作品复盘与复盘笔记；正式数据回流与复盘沉淀正在建设中。
          </p>
        </div>
      </header>

      <div className={styles.tabs} role="tablist" aria-label="复盘维度">
        {REVIEW_TABS.map((tab) => {
          const selected = tab.key === activeTab;
          return (
            <button
              key={tab.key}
              type="button"
              role="tab"
              id={`review-tab-${tab.key}`}
              aria-selected={selected}
              aria-controls={`review-panel-${tab.key}`}
              className={selected ? styles.tabActive : styles.tab}
              onClick={() => selectTab(tab.key)}
            >
              <span>{tab.label}</span>
              <span className={styles.tabStatus}>建设中</span>
            </button>
          );
        })}
      </div>

      <section
        role="tabpanel"
        id={`review-panel-${current.key}`}
        aria-labelledby={`review-tab-${current.key}`}
        className={styles.panel}
      >
        <Card className={styles.card}>
          <div className={styles.cardHead}>
            <div>
              <h2 className={styles.cardTitle}>{current.label}</h2>
              <p className={styles.cardSummary}>{current.summary}</p>
            </div>
            <Badge tone="draft">建设中</Badge>
          </div>

          <div className={styles.grid}>
            <div className={styles.block}>
              <h3>要包含什么</h3>
              <p>{current.contents}</p>
            </div>
            <div className={styles.block}>
              <h3>大概怎么做</h3>
              <p>{current.approach}</p>
            </div>
          </div>

          <div className={styles.actions}>
            <Button
              variant="secondary"
              size="sm"
              icon={current.nextAction.target === 'publish'
                ? <IconPublish size={14} />
                : current.nextAction.target === 'outputs'
                  ? <IconOutputs size={14} />
                  : <IconIdea size={14} />}
              onClick={() => handleAction(current.nextAction.target)}
            >
              {current.nextAction.label}
            </Button>
          </div>
        </Card>
      </section>
    </div>
  );
}
