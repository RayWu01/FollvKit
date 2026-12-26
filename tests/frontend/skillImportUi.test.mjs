import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

/**
 * RI-017 前端静态契约：
 * 1. SkillPage 极简单行页头 / 轻量分类筛选 / 扁平技能卡片，保留搜索、添加、详情与受管技能管理；
 * 2. AddSkillDrawer 覆盖 needs_fetch_confirm、三类线索分支、分析报告关键字段，
 *    以及 force / replace / cancel / rename / 草稿文案与 API 调用；
 * 3. SkillDrawer 对 executable=false 的受管技能不调用 executeSkill、不展示运行按钮；
 * 4. 抽屉不弹系统 confirm/alert。
 */

const read = (rel) => readFileSync(new URL(`../../web/frontend/src/${rel}`, import.meta.url), 'utf8');
const skillPage = read('components/SkillPage.tsx');
const addDrawer = read('components/AddSkillDrawer.tsx');
const skillDrawer = read('components/SkillDrawer.tsx');
const api = read('lib/api.ts');

test('SkillPage 为极简单行页头：技能库 + 总数 + 搜索 + 添加 Skill', () => {
  assert.match(skillPage, /技能库/);
  assert.match(skillPage, /共 \{total\} 个/);
  assert.match(skillPage, /含 \$\{managedCount\} 个导入/);
  assert.match(skillPage, /添加 Skill/);
  assert.match(skillPage, /IconSearch/);
  assert.match(skillPage, /AddSkillDrawer/);
  assert.match(skillPage, /SKILL_STORAGE_NOTE/);
  assert.match(addDrawer, /SKILL_ADD_DRAWER_NOTE/);
  assert.match(api, /source_type/);
  assert.doesNotMatch(skillPage, /资产总览/);
  assert.doesNotMatch(skillPage, /overview\.layers\.map/);
  assert.doesNotMatch(skillPage, /overview-placeholder/);
});

test('SkillPage 分类筛选条只显示有技能的层，并保留 total 汇总来源', () => {
  assert.match(skillPage, /skill-filters/);
  assert.match(skillPage, /全部/);
  for (const label of ['发现', '策划', '制作', '发布', '通用']) {
    assert.match(skillPage, new RegExp(label));
  }
  assert.match(skillPage, /availableLayers/);
  assert.match(skillPage, /fetchSkillOverview/);
  assert.match(skillPage, /overview\?\.totals\.total/);
});

test('SkillPage 受管技能卡片调用 toggle 与 uninstall，内置技能不显示启停开关', () => {
  assert.match(skillPage, /受管技能管理/);
  assert.match(skillPage, /const isManaged = s\.origin !== 'builtin'/);
  assert.match(skillPage, /\{isManaged && \(/);
  assert.match(skillPage, /\{s\.enabled \? '停用' : '启用'\}/);
  assert.match(skillPage, /toggleSkill\(/);
  assert.match(skillPage, /uninstallSkill\(/);
  assert.match(skillPage, /确认卸载/);
  assert.match(skillPage, /备份位置|备份/);
  assert.doesNotMatch(skillPage, /window\.confirm\(/);
  assert.doesNotMatch(skillPage, /window\.alert\(/);
  assert.match(skillPage, /originLabel\(/);
  assert.match(skillPage, /originTone\(/);
  assert.match(skillPage, /草稿·不会自动执行/);
});

test('SkillPage 网格卡片保留搜索/分类过滤与来源徽标，不回归内置浏览', () => {
  assert.match(skillPage, /const filtered = useMemo/);
  assert.match(skillPage, /s\.origin !== 'builtin'/);
  assert.match(skillPage, /displayName\(s\.name\)/);
  assert.match(skillPage, /skill-card-layer/);
  assert.match(skillPage, /layerLabel\(s\.layer\)/);
  assert.match(skillPage, /onKeyDown=/);
});

test('AddSkillDrawer 标题与存储安全说明、输入提示与画像说明', () => {
  assert.match(addDrawer, /title="添加 Skill"/);
  assert.match(addDrawer, /SKILL_ADD_DRAWER_NOTE/);
  assert.match(api, /source_type/);
  assert.match(addDrawer, /SKILL_SOURCE_PLACEHOLDER/);
  assert.match(addDrawer, /fitPersonaNote\(persona\)/);
  assert.match(addDrawer, /analyzeSkill\(/);
});

test('AddSkillDrawer 处理 needs_fetch_confirm：确认前不拉取，确认后才带 confirmFetch', () => {
  assert.match(addDrawer, /'needs_fetch_confirm'/);
  assert.match(addDrawer, /确认拉取/);
  assert.match(addDrawer, /confirmFetch: true/);
  assert.match(addDrawer, /只下载.*不执行|只下载不执行/);
  assert.match(addDrawer, /确认前不会发起任何网络请求/);
  const confirmCalls = addDrawer.match(/runAnalyze\([^)]*confirmFetch: true/g) || [];
  assert.ok(confirmCalls.length >= 1, '确认拉取应显式传 confirmFetch: true');
  assert.match(addDrawer, /renderNeedsFetch/);
});

test('AddSkillDrawer 覆盖 candidates / not_found / analysis 三类分支', () => {
  assert.match(addDrawer, /'candidates'/);
  assert.match(addDrawer, /'not_found'/);
  assert.match(addDrawer, /kind === 'analysis'/);
  assert.match(addDrawer, /candidateView\(/);
  assert.match(addDrawer, /继续分析/);
  assert.match(addDrawer, /无需重复安装/);
  assert.match(addDrawer, /换个关键词/);
  assert.match(addDrawer, /候选阶段不会安装或复制/);
  assert.match(addDrawer, /未找到原版技能，可换关键词\/粘贴来源，或按描述生成本地草稿/);
  assert.match(addDrawer, /保存本地草稿/);
  assert.match(addDrawer, /createSkillDraft\(/);
  assert.match(addDrawer, /放弃/);
  assert.match(addDrawer, /草稿·不会自动执行/);
});

test('AddSkillDrawer 分析报告完整展示来源/许可、适配度、怎么用、对比、风险与安装决策', () => {
  for (const heading of ['来源与许可', '适配度', '怎么用', '同类对比', '风险与安全扫描', '安装']) {
    assert.match(addDrawer, new RegExp(heading), `分析报告缺少区块：${heading}`);
  }
  assert.match(addDrawer, /report\.source\.value/);
  assert.match(addDrawer, /未发现 LICENSE\/未标注/);
  assert.match(addDrawer, /report\.source\.files/);
  assert.match(addDrawer, /formatBytes\(report\.source\.sizeBytes\)/);
  assert.match(addDrawer, /shortSha\(report\.source\.sha256\)/);
  assert.match(addDrawer, /fitReportPersona\(report\.fit\.persona\)/);
  assert.match(addDrawer, /fitTone\(report\.fit\.level\)/);
  assert.match(addDrawer, /fitLabel\(report\.fit\.level\)/);
  assert.match(addDrawer, /report\.fit\.verdict/);
  assert.match(addDrawer, /report\.fit\.reasons/);
  assert.match(addDrawer, /report\.fit\.scenes/);
  assert.match(addDrawer, /report\.fit\.level === 'low'/);
  assert.match(addDrawer, /仍要安装/);
  assert.match(addDrawer, /report\.skill\.how_to_use/);
  assert.match(addDrawer, /report\.comparison\.recommendation/);
  assert.match(addDrawer, /report\.comparison\.reasons/);
  assert.match(addDrawer, /report\.comparison\.similar/);
  assert.match(addDrawer, /formatOverlap\(item\.overlap\)/);
  assert.match(addDrawer, /report\.risks\.level/);
  assert.match(addDrawer, /riskSummaryItems\(report\.risks\.summary\)/);
  assert.match(addDrawer, /report\.risks\.findings/);
  assert.match(addDrawer, /finding\.file/);
  assert.match(addDrawer, /finding\.message/);
  assert.match(addDrawer, /静态扫描，未执行任何脚本/);
});

test('AddSkillDrawer 安装操作调用 installSkill，支持 force/replace/rename 与取消清理', () => {
  assert.match(addDrawer, /buildInstallPlan\(/);
  assert.match(addDrawer, /installSkill\(report\.analysis_id, options\)/);
  assert.match(addDrawer, /handleInstall\(activePlan\.primary\.options\)/);
  assert.match(addDrawer, /activePlan\.force/);
  assert.match(addDrawer, /activePlan\.replace/);
  assert.match(addDrawer, /replace_required/);
  assert.match(addDrawer, /same_name_exists/);
  assert.match(addDrawer, /force_required/);
  assert.match(addDrawer, /builtin_conflict/);
  assert.match(addDrawer, /renameInput/);
  assert.match(addDrawer, /cancelSkillAnalysis\(/);
  assert.match(addDrawer, /handleCancelAnalysis/);
  assert.match(addDrawer, /旧版本备份|备份/);
  assert.match(addDrawer, /详情.*message|e\.message/);
  assert.match(addDrawer, /草稿已保存|已保存本地草稿/);
  assert.match(addDrawer, /安装成功|已安装/);
  assert.doesNotMatch(addDrawer, /window\.confirm\(/);
  assert.doesNotMatch(addDrawer, /window\.alert\(/);
});

test('SkillDrawer 对 executable=false 的受管技能禁用运行且不调用 executeSkill', () => {
  assert.match(skillDrawer, /detail\?\.executable === false/);
  assert.match(skillDrawer, /const nonExecutable = detail\?\.executable === false;/);
  assert.match(skillDrawer, /if \(nonExecutable \|\| !input\.trim\(\)\) return;/);
  assert.match(skillDrawer, /\{nonExecutable \?/);
  assert.match(skillDrawer, /不提供在线运行/);
  assert.match(skillDrawer, /不会调用执行接口/);
  assert.ok(
    skillDrawer.indexOf('if (nonExecutable || !input.trim()) return;') < skillDrawer.indexOf('await executeSkill('),
    'executeSkill 必须位于 nonExecutable 提前返回之后',
  );
  assert.match(skillDrawer, /草稿·不会自动执行/);
  assert.match(skillDrawer, /originLabel\(detail\.origin, detail\.draft\)/);
});
