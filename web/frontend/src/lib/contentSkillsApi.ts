/**
 * RI-017 二期：按阶段发现 Skill 与执行 API 客户端。
 */

import { request } from './api';
import type { ContentDocument } from './api';
import type { StudioResult } from './breakdownStudioApi';
import type {
  ContentSkillAgentInfo,
  ContentSkillRunRecord,
  ContentSkillStage,
  StageMetaItem,
  StageSkillItem,
} from './contentSkills';

export interface StageSkillsResponse {
  stage: string;
  stages: StageMetaItem[];
  items: StageSkillItem[];
  skills: StageSkillItem[];
  total: number;
  defaultId: string;
  agent: ContentSkillAgentInfo;
  root: string;
  managedRoot: string;
}

export interface RunContentSkillRequest {
  skill_name: string;
  content_id?: string;
  spec_id?: string;
  stage?: string;
  title?: string;
  body?: string;
  tags?: string;
  platform?: string;
  persona?: string;
  extra_instruction?: string;
  confirm_ai: boolean;
}

export interface RunContentSkillResponse {
  ok: boolean;
  status: 'succeeded' | 'degraded' | 'failed';
  degraded: boolean;
  degradedReason: string;
  error: string;
  warning: string;
  skill: StageSkillItem;
  stage: string;
  result: StudioResult;
  run: ContentSkillRunRecord;
  doc: ContentDocument | null;
  tokenEstimate: {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    note?: string;
  };
  agent: ContentSkillAgentInfo;
}

export function fetchStageSkills(params?: {
  stage?: ContentSkillStage | string;
  platform?: string;
  q?: string;
}): Promise<StageSkillsResponse> {
  const sp = new URLSearchParams();
  if (params?.stage) sp.set('stage', params.stage);
  if (params?.platform) sp.set('platform', params.platform);
  if (params?.q) sp.set('q', params.q);
  const qs = sp.toString();
  return request<StageSkillsResponse>(`/api/skills/for-stage${qs ? `?${qs}` : ''}`);
}

export function runContentSkill(payload: RunContentSkillRequest): Promise<RunContentSkillResponse> {
  return request<RunContentSkillResponse>('/api/skills/run', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}
