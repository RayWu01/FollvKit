import { IconSparkle } from './icons';

/** Place before the verb on model-backed actions, including retries. */
export function AiMark() {
  return <span data-ai-action="" title="此操作会调用模型"
    style={{display:'inline-flex', alignItems:'center', gap:3, verticalAlign:'middle', whiteSpace:'nowrap', flexShrink:0}}>
    <IconSparkle size={14} />AI
  </span>;
}
