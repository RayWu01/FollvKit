import { renderMarkdown } from '../lib/sanitize';
import type {
  StudioCardEvidence, StudioResult, StudioResultIdea, StudioResultSection,
} from '../lib/breakdownStudioApi';
import { cx, evidenceLocatorLabel } from './breakdownStudioShared';
import { IconAlert, IconIdea } from './icons';

interface BreakdownResultViewProps {
  result: StudioResult | null | undefined;
  onFocusEvidence?: (evidence: StudioCardEvidence) => void;
  onExportIdea?: (idea: StudioResultIdea) => void | Promise<void>;
  exportedIdeaIds?: string[];
  busyIdeaId?: string;
  compact?: boolean;
  /** 可选自定义标题（默认「拆解结果」，供对标账号 / 内容页用 Skill / 合规审核复用） */
  heading?: string;
  /** 可选自定义副标题后缀（默认「通用分节渲染与证据回查。」） */
  subtitleSuffix?: string;
}

function EvidenceButtons({ items, onFocusEvidence }: {
  items?: StudioCardEvidence[];
  onFocusEvidence?: (evidence: StudioCardEvidence) => void;
}) {
  if (!items || items.length === 0) return null;
  return (
    <div className={cx('cardEvidenceList', 'resultEvidenceList')}>
      {items.map((ev, index) => (
        <button
          key={`${ev.id || ev.materialId || ev.quote}-${index}`}
          type="button"
          className={cx('evidenceQuote')}
          onClick={() => onFocusEvidence?.(ev)}
        >
          「{ev.quote}」<span>{evidenceLocatorLabel(ev)} · {ev.source || ev.kind || '材料'}</span>
        </button>
      ))}
    </div>
  );
}

function ResultSectionBlock({ section, onFocusEvidence }: {
  section: StudioResultSection;
  onFocusEvidence?: (evidence: StudioCardEvidence) => void;
}) {
  const hasItems = Boolean(section.items && section.items.length > 0);
  const firstItemBody = hasItems ? (section.items?.[0]?.markdown || section.items?.[0]?.title || '') : '';
  const showSectionMarkdown = Boolean(
    section.markdown && (!hasItems || (firstItemBody && !section.markdown.includes(firstItemBody))),
  );
  const markdownHtml = showSectionMarkdown ? renderMarkdown(section.markdown) : '';
  return (
    <section className={cx('resultSection')} data-section-id={section.id}>
      <h3 className={cx('resultSectionTitle')}>{section.title || '拆解结果'}</h3>
      {showSectionMarkdown && (
        <div className={cx('markdownBody')} dangerouslySetInnerHTML={{ __html: markdownHtml }} />
      )}
      {hasItems && (
        <div className={cx('resultItemList')}>
          {section.items!.map((item, idx) => (
            <article key={`${item.id}-${idx}`} className={cx('resultItem')}>
              {item.title && <strong className={cx('resultItemTitle')}>{item.title}</strong>}
              {item.markdown && (
                <div
                  className={cx('markdownBody')}
                  dangerouslySetInnerHTML={{ __html: renderMarkdown(item.markdown) }}
                />
              )}
              {item.evidence.length > 0 && (
                <EvidenceButtons items={item.evidence} onFocusEvidence={onFocusEvidence} />
              )}
            </article>
          ))}
        </div>
      )}
      <EvidenceButtons items={section.evidence} onFocusEvidence={onFocusEvidence} />
    </section>
  );
}

function ResultIdeaRow({ idea, exported, busy, onExportIdea }: {
  idea: StudioResultIdea;
  exported: boolean;
  busy: boolean;
  onExportIdea?: (idea: StudioResultIdea) => void | Promise<void>;
}) {
  return (
    <article className={cx('ideaRow')}>
      <div className={cx('ideaMain')}>
        <strong>{idea.title}</strong>
        {idea.angle && <p className={cx('ideaAngle')}>角度：{idea.angle}</p>}
        <div className={cx('ideaMeta')}>
          {idea.audience && <span>目标受众：{idea.audience}</span>}
          {idea.risk && <span>风险：{idea.risk}</span>}
          {idea.sourceQuote && <span>来源原话：「{idea.sourceQuote.slice(0, 80)}」</span>}
        </div>
      </div>
      {onExportIdea && (
        <button
          type="button"
          className={cx(exported ? 'btn btn-sm btn-ghost' : 'btn btn-sm')}
          disabled={exported || busy}
          onClick={() => void onExportIdea(idea)}
        >
          <IconIdea size={13} /> {exported ? '已送入选题库' : busy ? '送入中…' : '送入选题库'}
        </button>
      )}
    </article>
  );
}

/**
 * RI-022 通用结果渲染器：不绑定固定四块卡片。
 * Skill 返回通用 sections、纯 Markdown 或任意结构 JSON 归一后的结果，都走同一套渲染；
 * extras.ideas 支持一键送入选题库，extras.sources 可回查材料原文。
 */
export default function BreakdownResultView({
  result,
  onFocusEvidence,
  onExportIdea,
  exportedIdeaIds = [],
  busyIdeaId = '',
  compact,
  heading = '拆解结果',
  subtitleSuffix = '通用分节渲染与证据回查。',
}: BreakdownResultViewProps) {
  if (!result) return null;
  const sections = result.sections || [];
  const ideas = result.extras?.ideas || [];
  const sources = result.extras?.sources || [];
  const exported = new Set(exportedIdeaIds);
  const skill = result.sourceSkill || null;
  const engineModel = (
    result.engine
    && result.engine.callsModel !== false
    && typeof result.engine.model === 'string'
    && result.engine.model.trim()
    && result.engine.model !== '未提供'
    && result.engine.model !== 'none'
  ) ? result.engine.model.trim() : '';
  const summaryText = (result.summary || '').trim();
  const showSummaryCallout = Boolean(
    summaryText
    && sections.length > 0
    && sections[0]?.id !== 'summary'
    && !sections.some((sec) => (sec.markdown || '').includes(summaryText)),
  );
  const hasContent = sections.length > 0 || Boolean(result.markdown?.trim()) || ideas.length > 0 || Boolean(summaryText);

  return (
    <section className={cx('resultView', compact && 'isCompact')} aria-label={heading}>
      <div className={cx('resultHead')}>
        <div>
          <h2 className={cx('cardTitle')}>{heading}</h2>
          <p className={cx('cardHint')}>
            {skill?.displayName || skill?.name
              ? `由 Skill「${skill.displayName || skill.name}」输出`
              : 'Skill 输出结果'}
            {engineModel ? ` · 模型：${engineModel}` : ''}
            {result.kind ? ` · ${result.kind}` : ''}
            {subtitleSuffix ? ` · ${subtitleSuffix}` : ''}
          </p>
        </div>
        {result.missing?.length > 0 && (
          <span className={cx('miniBadge')}>缺失：{result.missing.slice(0, 4).join('、')}</span>
        )}
      </div>

      {result.fallbackNotice && (
        <div className={cx('warningBox')} role="status">{result.fallbackNotice}</div>
      )}

      {result.missingText && (
        <div className={cx('insufficientBox')} role="note">
          <IconAlert size={14} />
          <div>
            <strong>{result.missingText}</strong>
            <p>请补充缺失材料后再分析；也可以先只分析已有材料，下方结果会标注每项缺失。</p>
          </div>
        </div>
      )}

      {showSummaryCallout && (
        <div className={cx('resultSummaryCallout')} role="note">
          <p>{summaryText}</p>
        </div>
      )}

      {!hasContent && (
        <p className={cx('mutedText')}>这次执行没有返回可展示的结果；可查看执行记录或重试。</p>
      )}

      {sections.length > 0 ? (
        <div className={cx('resultSections')}>
          {sections.map((section, index) => (
            <ResultSectionBlock
              key={`${section.id}-${index}`}
              section={section}
              onFocusEvidence={onFocusEvidence}
            />
          ))}
        </div>
      ) : result.markdown ? (
        <div
          className={cx('resultMarkdownSingle', 'markdownBody')}
          dangerouslySetInnerHTML={{ __html: renderMarkdown(result.markdown) }}
        />
      ) : null}

      {ideas.length > 0 && (
        <section className={cx('resultBlock')} aria-label="可复用选题">
          <h3 className={cx('resultSectionTitle')}>可复用选题</h3>
          <div className={cx('ideaList')}>
            {ideas.map((idea) => (
              <ResultIdeaRow
                key={idea.id}
                idea={idea}
                exported={exported.has(idea.id)}
                busy={busyIdeaId === idea.id}
                onExportIdea={onExportIdea}
              />
            ))}
          </div>
        </section>
      )}

      {sources.length > 0 && (
        <details className={cx('resultSources')}>
          <summary>证据来源（{sources.length}）</summary>
          <div className={cx('resultSourceList')}>
            {sources.map((source, index) => (
              <button
                key={`${source.id || source.materialId || source.quote}-${index}`}
                type="button"
                className={cx('evidenceQuote')}
                onClick={() => onFocusEvidence?.(source)}
              >
                「{source.quote}」<span>{evidenceLocatorLabel(source)} · {source.source || source.kind || '材料'}</span>
              </button>
            ))}
          </div>
        </details>
      )}
    </section>
  );
}
