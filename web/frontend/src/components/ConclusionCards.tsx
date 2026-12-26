import { cx, evidenceLocatorLabel } from './breakdownStudioShared';
import type {
  StudioCardAction, StudioCardElement, StudioCardEvidence, StudioCardIdea, StudioCards,
} from '../lib/breakdownStudioApi';
import { IconIdea, IconAlert } from './icons';

interface ConclusionCardsProps {
  cards: StudioCards | null | undefined;
  onFocusEvidence?: (evidence: StudioCardEvidence) => void;
  onExportIdea?: (idea: StudioCardIdea) => void | Promise<void>;
  exportedIdeaIds?: string[];
  busyIdeaId?: string;
  compact?: boolean;
}

const WHY_ORDER: { key: 'topic' | 'emotion' | 'trigger' | 'format'; label: string }[] = [
  { key: 'topic', label: '选题' },
  { key: 'emotion', label: '人群情绪' },
  { key: 'trigger', label: '触发点' },
  { key: 'format', label: '形式' },
];

function EvidenceList({ items, onFocusEvidence }: {
  items?: StudioCardEvidence[];
  onFocusEvidence?: (evidence: StudioCardEvidence) => void;
}) {
  if (!items || items.length === 0) return null;
  return (
    <div className={cx('cardEvidenceList')}>
      {items.map((ev, index) => (
        <button
          key={`${ev.id || ev.materialId}-${index}`}
          type="button"
          className={cx('evidenceQuote')}
          onClick={() => onFocusEvidence?.(ev)}
        >
          「{ev.quote}」<span>{evidenceLocatorLabel(ev)} · {ev.source || ev.kind}</span>
        </button>
      ))}
    </div>
  );
}

function InsufficientBox({ message }: { message: string }) {
  return (
    <div className={cx('insufficientBox')} role="note">
      <IconAlert size={14} />
      <div>
        <strong>{message || '材料不足，无法判断（缺：所需材料）'}</strong>
        <p>请补充缺失材料后再分析；也可以先只分析已有材料，下方详细分析会标注每项缺失。</p>
      </div>
    </div>
  );
}

function ElementRow({ element, onFocusEvidence }: {
  element: StudioCardElement;
  onFocusEvidence?: (evidence: StudioCardEvidence) => void;
}) {
  return (
    <article className={cx('elementRow')}>
      <div className={cx('elementStep')}>
        <span className={cx('stepTag')}>做法</span>
        <p>{element.action}</p>
      </div>
      <div className={cx('elementStep')}>
        <span className={cx('stepTag', 'isWhy')}>为什么有效</span>
        <p>{element.why}</p>
      </div>
      <div className={cx('elementStep')}>
        <span className={cx('stepTag', 'isEvidence')}>证据</span>
        <EvidenceList items={element.evidence} onFocusEvidence={onFocusEvidence} />
      </div>
      <span className={cx('miniBadge')}>{element.dimensionLabel}</span>
    </article>
  );
}

function ActionRow({ action, onFocusEvidence }: {
  action: StudioCardAction;
  onFocusEvidence?: (evidence: StudioCardEvidence) => void;
}) {
  return (
    <article className={cx('actionRow')}>
      <div className={cx('actionHead')}>
        <strong>{action.title}</strong>
        <div className={cx('actionMeta')}>
          <span className={cx('miniBadge')}>所需材料：{action.materials}</span>
          <span className={cx('miniBadge')}>难度：{action.difficulty}</span>
        </div>
      </div>
      <p>{action.detail}</p>
      <EvidenceList items={action.evidence} onFocusEvidence={onFocusEvidence} />
    </article>
  );
}

function IdeaRow({ idea, exported, busy, onExportIdea }: {
  idea: StudioCardIdea;
  exported: boolean;
  busy: boolean;
  onExportIdea?: (idea: StudioCardIdea) => void | Promise<void>;
}) {
  return (
    <article className={cx('ideaRow')}>
      <div className={cx('ideaMain')}>
        <strong>{idea.title}</strong>
        {idea.angle && <p className={cx('ideaAngle')}>角度：{idea.angle}</p>}
        <div className={cx('ideaMeta')}>
          {idea.audience && <span>目标受众：{idea.audience}</span>}
          {idea.risk && <span>风险：{idea.risk}</span>}
          {idea.sourceQuote && <span>来源原话：「{idea.sourceQuote.slice(0, 60)}」</span>}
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
 * 爆款拆解四块结论卡（RI-021）：
 * A 一句话结论 / B 爆款要素拆解 / C 可复刻动作 / D 可复用 idea。
 * 只展示有证据支持的内容；hypothesis 收进「局限说明」，不再堆在核心发现里。
 */
export default function ConclusionCards({
  cards, onFocusEvidence, onExportIdea, exportedIdeaIds = [], busyIdeaId = '', compact,
}: ConclusionCardsProps) {
  if (!cards) return null;
  const block = cards.blockState;
  const exported = new Set(exportedIdeaIds);
  return (
    <section className={cx('conclusionCards', compact && 'isCompact')} aria-label="四块结论">
      <div className={cx('conclusionHead')}>
        <div>
          <h2 className={cx('cardTitle')}>四块结论</h2>
          <p className={cx('cardHint')}>
            先看有证据支持的结论；证据不足会明确标注缺失项。详细维度分析与证据池折叠在下方。
          </p>
        </div>
        {cards.missing.length > 0 && (
          <span className={cx('miniBadge')}>缺失：{cards.missing.slice(0, 4).join('、')}</span>
        )}
      </div>

      <section className={cx('conclusionBlock')} aria-label="一句话结论">
        <h3 className={cx('conclusionTitle')}><span className={cx('conclusionLetter')}>A</span> 一句话结论</h3>
        {cards.summary.insufficient
          ? <InsufficientBox message={cards.summary.message || block.summary.message} />
          : <p className={cx('summaryText')}>{cards.summary.text}</p>}
        <div className={cx('whyGrid')}>
          {WHY_ORDER.map(({ key, label }) => {
            const field = cards.summary.why[key];
            if (!field) return null;
            return (
              <div key={key} className={cx('whyItem', !field.supported && 'isMissing')}>
                <span className={cx('whyLabel')}>{label}</span>
                <p>{field.text || (field.supported ? '' : '材料不足，无法判断')}</p>
                {field.evidence.length > 0 && <EvidenceList items={field.evidence} onFocusEvidence={onFocusEvidence} />}
              </div>
            );
          })}
        </div>
        <EvidenceList items={cards.summary.evidence} onFocusEvidence={onFocusEvidence} />
      </section>

      <section className={cx('conclusionBlock')} aria-label="爆款要素拆解">
        <h3 className={cx('conclusionTitle')}><span className={cx('conclusionLetter')}>B</span> 爆款要素拆解</h3>
        {block.elements.insufficient && <InsufficientBox message={block.elements.message} />}
        {cards.elements.length === 0 && !block.elements.insufficient && (
          <p className={cx('mutedText')}>这次分析没有产出可展示的要素。</p>
        )}
        <div className={cx('elementList')}>
          {cards.elements.map((element) => (
            <ElementRow key={element.id} element={element} onFocusEvidence={onFocusEvidence} />
          ))}
        </div>
      </section>

      <section className={cx('conclusionBlock')} aria-label="可复刻动作">
        <h3 className={cx('conclusionTitle')}><span className={cx('conclusionLetter')}>C</span> 可复刻动作</h3>
        {block.actions.insufficient && <InsufficientBox message={block.actions.message} />}
        {cards.actions.length === 0 && !block.actions.insufficient && (
          <p className={cx('mutedText')}>这次分析没有产出可复刻动作。</p>
        )}
        <div className={cx('actionList')}>
          {cards.actions.map((action) => (
            <ActionRow key={action.id} action={action} onFocusEvidence={onFocusEvidence} />
          ))}
        </div>
      </section>

      <section className={cx('conclusionBlock')} aria-label="可复用 idea">
        <h3 className={cx('conclusionTitle')}><span className={cx('conclusionLetter')}>D</span> 可复用 idea</h3>
        {block.ideas.insufficient && <InsufficientBox message={block.ideas.message} />}
        {cards.ideas.length === 0 && !block.ideas.insufficient && (
          <p className={cx('mutedText')}>这次分析没有产出衍生选题。</p>
        )}
        <div className={cx('ideaList')}>
          {cards.ideas.map((idea) => (
            <IdeaRow
              key={idea.id}
              idea={idea}
              exported={exported.has(idea.id)}
              busy={busyIdeaId === idea.id}
              onExportIdea={onExportIdea}
            />
          ))}
        </div>
      </section>

      <details className={cx('limitationsDetails')}>
        <summary>局限说明（原待验证假设已降级{cards.limitations.length ? ` · ${cards.limitations.length} 条` : ''}）</summary>
        {cards.limitationsNote && <p className={cx('hintText')}>{cards.limitationsNote}</p>}
        {cards.limitations.length === 0 ? (
          <p className={cx('mutedText')}>本次没有记录待验证假设。</p>
        ) : (
          <ul className={cx('limitationList')}>
            {cards.limitations.map((item) => (
              <li key={item.id}>
                <span className={cx('miniBadge')}>{item.dimensionLabel}</span>
                <p>{item.text}</p>
                {item.note && <p className={cx('hintText')}>{item.note}</p>}
              </li>
            ))}
          </ul>
        )}
      </details>
    </section>
  );
}
