import UsagePage from './components/UsagePage';
import { useState, useEffect, useCallback, useRef } from 'react';
import WatchlistPage from './components/WatchlistPage';
import SeriesPage from './components/SeriesPage';
import ScopeSwitcher from './components/ScopeSwitcher';
import { AddAccountDialog, CreateProjectDialog } from './components/PlanningDialogs';
import Sidebar from './components/Sidebar';
import { IconHand } from './components/icons';
import Button from './components/ui/Button';
import Modal from './components/ui/Modal';
import shell from './components/AppShell.module.css';
import type { Page } from './components/Sidebar';
import ChatPage from './components/ChatPage';
import SkillPage from './components/SkillPage';
import ContentWorkspace from './components/ContentWorkspace';
import AccountsPage from './components/AccountsPage';
import ProfilePage from './components/ProfilePage';
import WorkbenchPage from './components/WorkbenchPage';
import TrendsPage from './components/TrendsPage';
import CalendarPage from './components/CalendarPage';
import IdeasPage from './components/IdeasPage';
import PublishingQueuePage from './components/PublishingQueuePage';
import BreakdownStudioPage from './components/BreakdownStudioPage';
import ReviewPage from './components/ReviewPage';
import type { ReviewTab } from './components/ReviewPage';
import OnboardingWizard from './components/OnboardingWizard';
import SettingsPanel from './components/SettingsPanel';
import { fetchStatus, fetchPersonas, streamChat, fetchLastTurn, stopChat } from './lib/api';
import type { PersonaItem, UploadedFile, ChatQuestion } from './lib/api';
import { availablePersona, parsePersonas } from './lib/personas';
import { questionStatus } from './lib/api';
import { deleteSession as deleteRemoteSession } from './lib/api';
import {
  isLegacyPageHash, parseLegacySubroute, parsePageRoute, pageHref, pageRouteHref, legacyPageTarget,
} from './lib/pageRoute';
import type { LegacySubroute } from './lib/pageRoute';
import { normalizeTopicDraft } from './lib/topicToContent';
import type { TopicDraftContext, TopicDraftPayload } from './lib/topicToContent';
import {
  SCOPE_STORAGE_KEY, fetchPlanningOverview, formatStoredScope, parseStoredScope, scopeExists,
} from './lib/planning';
import type { PlanningOverview, PlanningScope } from './lib/planning';
import {
  loadSessions,
  saveSessions,
  createSession,
  updateSessionTitle,
  loadActiveId,
  saveActiveId,
} from './lib/store';
import type { ChatSession, ChatMessage, StreamState } from './lib/store';

const ONBOARDING_SEEN_KEY = 'follvkit_onboarding_seen';

function onboardingSeen(): boolean {
  const current = localStorage.getItem(ONBOARDING_SEEN_KEY);
  if (current) return true;
  const previousKey = `${['post', 'craft'].join('')}_onboarding_seen`;
  const previous = localStorage.getItem(previousKey);
  if (previous) {
    localStorage.setItem(ONBOARDING_SEEN_KEY, previous);
    localStorage.removeItem(previousKey);
    return true;
  }
  return false;
}

// 当前页面持久化：刷新后停在同一页（此前写死 'dashboard'，刷新必回工作台）。
// 页面同时写进地址栏（`#/<page>`），localStorage 只是地址栏为空时的兜底：
// 这样新开标签、收藏、把某一页发给别人，都能直接落到同一页。
const PAGE_KEY = 'follvkit_page';
/**
 * 可持久化的页面清单。
 * 用 Record<Page, true> 而不是数组：Page 类型新增一页时这里漏写会直接编译报错，
 * 不会像以前那样静默回退到工作台（媒体库就这么漏过一次）。
 */
const PERSISTED_PAGES: Record<Page, true> = {
  dashboard: true,
  trends: true,
  watchlist: true,
  breakdown: true,
  ideas: true,
  series: true,
  outputs: true,
  publish: true,
  calendar: true,
  review: true,
  chat: true,
  skills: true,
  accounts: true,
  profile: true,
  usage: true,
};
const ALL_PAGES = Object.keys(PERSISTED_PAGES) as Page[];

const isPage = (value: string | null | undefined): value is Page =>
  !!value && (ALL_PAGES as string[]).includes(value);

function loadSavedPage(): Page {
  try {
    const raw = localStorage.getItem(PAGE_KEY);
    // RI-021：旧拆解实验页的本地记忆归并到唯一入口
    const saved = raw ? (legacyPageTarget(raw) ?? raw) : null;
    if (saved && (ALL_PAGES as string[]).includes(saved)) {
      if (raw && saved !== raw) localStorage.setItem(PAGE_KEY, saved);
      return saved as Page;
    }
  } catch { /* 存储不可用（隐私模式/配额满）时退回工作台 */ }
  return 'dashboard';
}

/** 首屏落点：地址栏里的页面优先，其次是上次停留的页面。 */
function loadInitialRoute(): { page: Page; rest: string; legacySubroute: LegacySubroute | null } {
  const legacySubroute = parseLegacySubroute(window.location.hash);
  const route = parsePageRoute(window.location.hash);
  if (route && isPage(route.page)) return { page: route.page, rest: route.rest, legacySubroute };
  return { page: loadSavedPage(), rest: '', legacySubroute: null };
}

export default function App() {
  // 只算一次：地址栏 → 上次停留页 → 工作台
  const [initialRoute] = useState(loadInitialRoute);
  const [currentPage, setPage] = useState<Page>(initialRoute.page);
  const currentPageRef = useRef(currentPage);
  currentPageRef.current = currentPage;
  /** 刚由本标签写进地址栏的页面：hashchange 回来时据此跳过重复的切页守卫。 */
  const hashOwner = useRef<Page | null>(null);

  /** 把页面写进地址栏（新增一条历史，浏览器后退可回到上一页）。 */
  const writeHash = useCallback((page: Page) => {
    const href = pageHref(page);
    if (window.location.hash === href) return;
    hashOwner.current = page;
    try { window.location.hash = href; } catch { /* 地址栏写入失败不影响本次切页 */ }
  }, []);

  const persistPage = useCallback((page: Page) => {
    try { localStorage.setItem(PAGE_KEY, page); } catch { /* 存储失败不影响本次切页 */ }
  }, []);

  const setCurrentPage = useCallback((page: Page) => {
    // 页面守卫（未保存的稿件等）拦下切页时，地址栏与存储都要跟着不动
    if (page !== currentPageRef.current
      && !window.dispatchEvent(new Event('follvkit-before-page-change', { cancelable: true }))) return;
    setPage(page);
    persistPage(page);
    writeHash(page);
  }, [persistPage, writeHash]);

  // 地址栏 ⇄ 页面：前进/后退、手改 URL、对话里的产物深链都走这里。
  useEffect(() => {
    const onHash = () => {
      const rawHash = window.location.hash;
      const legacy = isLegacyPageHash(rawHash);
      const legacySub = parseLegacySubroute(rawHash);
      const route = parsePageRoute(rawHash);
      if (!route || !isPage(route.page)) return;
      if (legacy) window.history.replaceState(null, '', pageRouteHref(route.page, route.rest));
      // 旧路由（#/media、#/studioLab）下沉到「内容」页内子视图
      if (legacySub) setOutputsSubView(legacySub);
      // 内容深链：`#/outputs/<相对路径>` 打开对应文件夹，页面本身仍是「内容」
      if (route.page === 'outputs' && route.rest) setOutputsJump(route.rest);
      if (route.page === 'usage') setUsageJump(route.rest || '');
      if (route.page === 'review') setReviewTab(route.rest || 'analytics');
      if (route.page === 'publish') setPublishView(route.rest === 'workbench' ? 'workbench' : 'queue');
      if (route.page === currentPageRef.current) return;
      // 自己刚写进去的 hash 不再过一次守卫（否则未保存稿件的确认框会连弹两次）
      const owned = hashOwner.current === route.page;
      hashOwner.current = null;
      if (!owned && !window.dispatchEvent(new Event('follvkit-before-page-change', { cancelable: true }))) {
        // 被拦下：地址栏退回当前页，且不新增历史
        window.history.replaceState(null, '', pageHref(currentPageRef.current));
        return;
      }
      setPage(route.page);
      persistPage(route.page);
    };
    window.addEventListener('hashchange', onHash);
    onHash();
    return () => window.removeEventListener('hashchange', onHash);
  }, [persistPage]);

  // 首屏把当前页补进地址栏（replaceState：不给自己造一条历史，只是让 URL 说真话）
  // 旧实验台深链（`#/breakdownStudio/work/...`）在这里自动重写到新入口，保留深链参数。
  useEffect(() => {
    const rawHash = window.location.hash;
    const route = parsePageRoute(rawHash);
    if (route && isPage(route.page) && isLegacyPageHash(rawHash)) {
      window.history.replaceState(null, '', pageRouteHref(route.page, route.rest));
      return;
    }
    const href = pageHref(initialRoute.page);
    if (rawHash === href) return;
    if (!rawHash) window.history.replaceState(null, '', href);
  }, [initialRoute.page]);

  // 同一个深链再点一次不会触发 hashchange（hash 没变）；这里补上，保持「点一次就跳一次」
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0
        || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const anchor = (event.target as HTMLElement | null)?.closest?.('a');
      const href = anchor?.getAttribute('href');
      if (!href || !href.startsWith('#/') || href !== window.location.hash) return;
      const route = parsePageRoute(href);
      if (!route || !isPage(route.page)) return;
      event.preventDefault();
      if (isLegacyPageHash(href)) {
        window.history.replaceState(null, '', pageRouteHref(route.page, route.rest));
        return;
      }
      if (route.page === 'outputs' && route.rest) setOutputsJump(route.rest);
      if (route.page === 'usage') setUsageJump(route.rest || '');
      setCurrentPage(route.page);
    };
    document.addEventListener('click', onClick);
    return () => document.removeEventListener('click', onClick);
  }, [setCurrentPage]);

  const [personas, setPersonas] = useState<PersonaItem[]>([]);
  const [personasLoaded, setPersonasLoaded] = useState(false);
  const personaRequestId = useRef(0);
  const refreshPersonas = useCallback(async () => {
    const id = ++personaRequestId.current;
    const list = await fetchPersonas();
    if (personaRequestId.current !== id) return null;
    setPersonas(list);
    setPersonasLoaded(true);
    return list;
  }, []);
  const [requestedPersona, setSelectedPersona] = useState('');
  const selectedPersona = availablePersona(requestedPersona, personasLoaded ? personas : null);
  const [sessions, setSessions] = useState<ChatSession[]>(() => loadSessions());
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [gatewayStatus, setGatewayStatus] = useState('connecting');
  const [apiDirect, setApiDirect] = useState(false);
  const [agentRuntime, setAgentRuntime] = useState('openclaw');
  const [showRecommend, setShowRecommend] = useState(false);
  const [showWizard, setShowWizard] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  // 装完还没配模型时，首开要把用户直接带到模型设置页（安装脚本不再在终端问 Key）
  const [needModelSetup, setNeedModelSetup] = useState(false);
  const [sessionSaveError, setSessionSaveError] = useState(false);

  // 内容范围：全部 / 项目 / 账号。只存界面偏好，归属由服务端解析。
  const [planningScope, setPlanningScope] = useState<PlanningScope>(() => {
    try { return parseStoredScope(localStorage.getItem(SCOPE_STORAGE_KEY)); }
    catch { return { kind: 'all', id: null, label: '全部' }; }
  });
  const [planningOverview, setPlanningOverview] = useState<PlanningOverview | null>(null);
  const [planningLoading, setPlanningLoading] = useState(true);
  const [planningError, setPlanningError] = useState('');
  const [scopeNotice, setScopeNotice] = useState('');
  const [scopeDirty, setScopeDirty] = useState(false);
  const [pendingScope, setPendingScope] = useState<PlanningScope | null>(null);
  const [pendingNav, setPendingNav] = useState<Page | null>(null);
  const [addPlanAccountOpen, setAddPlanAccountOpen] = useState(false);
  const [createPlanProjectOpen, setCreatePlanProjectOpen] = useState(false);

  const refreshPlanningOverview = useCallback(async () => {
    setPlanningLoading(true);
    try {
      const data = await fetchPlanningOverview();
      setPlanningOverview(data);
      setPlanningError('');
      setPlanningScope((previous) => {
        if (scopeExists(previous, data)) return previous;
        setScopeNotice('上次选择的范围已不存在，已回到「全部」。');
        return { kind: 'all', id: null, label: '全部' };
      });
    } catch (e) {
      setPlanningError(e instanceof Error ? e.message : '读取项目与账号失败');
    } finally {
      setPlanningLoading(false);
    }
  }, []);

  useEffect(() => { void refreshPlanningOverview(); }, [refreshPlanningOverview]);

  // 记住上次有效范围；失效时上面已回退到全部并提示。
  useEffect(() => {
    try { localStorage.setItem(SCOPE_STORAGE_KEY, formatStoredScope(planningScope)); }
    catch { /* 存储不可用只影响记忆，不影响本次范围 */ }
  }, [planningScope]);

  const applyScope = useCallback((next: PlanningScope) => {
    setPlanningScope(next);
    setScopeNotice('');
    setScopeDirty(false);
  }, []);

  // 表单未保存时切换范围：先确认；取消则原地保留输入。
  const requestScope = useCallback((next: PlanningScope) => {
    if (next.kind === planningScope.kind && next.id === planningScope.id) return;
    if (scopeDirty) { setPendingScope(next); return; }
    applyScope(next);
  }, [applyScope, planningScope, scopeDirty]);

  // 表单未保存时切页也要确认；范围切换复用同一套保护。
  const requestPage = useCallback((page: Page) => {
    if (page === currentPage) return;
    if (scopeDirty) { setPendingNav(page); return; }
    setCurrentPage(page);
  }, [currentPage, scopeDirty, setCurrentPage]);
  const scopeKey = `${planningScope.kind}:${planningScope.id ?? 'all'}`;

  const handleManageOwnership = useCallback(() => {
    if (currentPage === 'accounts') {
      document.getElementById('planning-accounts')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    requestPage('accounts');
  }, [currentPage, requestPage]);

  useEffect(() => {
    const onSaveError = () => setSessionSaveError(true);
    window.addEventListener('follvkit-session-save-error', onSaveError);
    return () => window.removeEventListener('follvkit-session-save-error', onSaveError);
  }, []);

  // 对话里的「产物路径 → 内容库」跳转：linkifyOutputs 把目录路径生成为
  // `#/outputs/<路径>` 锚点。切页由上面的「地址栏 ⇄ 页面」统一处理，
  // 这里只保存路径，交给 ContentWorkspace 展开对应文件夹。
  const [outputsJump, setOutputsJump] = useState(initialRoute.page === 'outputs' ? initialRoute.rest : '');
  const clearOutputsJump = useCallback(() => setOutputsJump(''), []);

  // 旧路由（#/media、#/studioLab）下沉进「内容」页内的轻入口/实验视图。
  const [outputsSubView, setOutputsSubView] = useState<LegacySubroute | null>(initialRoute.legacySubroute);
  const clearOutputsSubView = useCallback(() => setOutputsSubView(null), []);

  // RI-031：热点雷达 / 选题库「做成内容」直接带上下文建稿进入内容页，不走 Chat 转发。
  const [pendingTopicDraft, setPendingTopicDraft] = useState<TopicDraftPayload | null>(null);
  const clearPendingTopicDraft = useCallback(() => setPendingTopicDraft(null), []);

  // 复盘单入口 Tab（数据总览 / 作品复盘 / 复盘笔记），同步到 `#/review/<tab>`。
  const [reviewTab, setReviewTab] = useState<string>(initialRoute.page === 'review' ? (initialRoute.rest || 'analytics') : 'analytics');
  const handleReviewTabChange = useCallback((tab: ReviewTab) => {
    setReviewTab(tab);
    try {
      const href = pageRouteHref('review', tab);
      if (window.location.hash !== href) window.history.replaceState(null, '', href);
    } catch { /* 地址栏写入失败不影响 Tab 切换 */ }
  }, []);

  // 发布中心页内视角：执行队列 / 工作台视图（合并原发布工作台实验版）。
  const [publishView, setPublishView] = useState<'queue' | 'workbench'>(
    initialRoute.page === 'publish' && initialRoute.rest === 'workbench' ? 'workbench' : 'queue',
  );
  const handlePublishViewChange = useCallback((next: 'queue' | 'workbench') => {
    setPublishView(next);
    try {
      const href = next === 'workbench' ? pageRouteHref('publish', 'workbench') : pageHref('publish');
      if (window.location.hash !== href) window.history.replaceState(null, '', href);
    } catch { /* 地址栏写入失败不影响视图切换 */ }
  }, []);

  // 用量页深链：`#/usage/<task_id>` 直接打开该任务详情（不受默认七天限制）。
  const [usageJump, setUsageJump] = useState(initialRoute.page === 'usage' ? initialRoute.rest : '');
  const openUsageTask = useCallback((taskId: string | null) => {
    setUsageJump(taskId || '');
    try {
      const href = taskId ? `#/usage/${encodeURIComponent(taskId)}` : '#/usage';
      // replaceState：打开详情不额外压一条历史，否则返回键要在详情里退很多次。
      if (window.location.hash !== href) window.history.replaceState(null, '', href);
    } catch { /* 地址栏写入失败不影响详情打开 */ }
  }, []);

  // 媒体库 → 内容：媒体库是只读索引，改动一律回内容里做。
  // 这里只负责「打开哪篇 + 切到内容页」，具体的聚焦由 ContentWorkspace 处理。
  const [contentJump, setContentJump] = useState('');
  const [contentJumpSpec, setContentJumpSpec] = useState('');
  const openContentFromMedia = useCallback((id: string, specId = '') => {
    if (!id) return;
    setContentJump(id);
    setContentJumpSpec(specId);
    setCurrentPage('outputs');
  }, [setCurrentPage]);
  const clearContentJump = useCallback(() => {
    setContentJump('');
    setContentJumpSpec('');
  }, []);

  // 发布工作台 → 原发布中心：带着平台稿身份过去，让原页面定位到同一条，
  // 而不是让用户按标题再找一遍。消费完立即清空，避免下次进页面被拉回旧稿。
  const [publishFocus, setPublishFocus] = useState<{ contentId: string; specId: string } | null>(null);
  const openPublishAt = useCallback((contentId: string, specId: string) => {
    if (!contentId || !specId) return;
    setPublishFocus({ contentId, specId });
    setCurrentPage('publish');
  }, [setCurrentPage]);
  const clearPublishFocus = useCallback(() => setPublishFocus(null), []);

  // 工作台 → 内容日历：按天定位。只是打开当天的清单，不改排期。
  const [calendarFocus, setCalendarFocus] = useState('');
  const openCalendarAt = useCallback((date?: string) => {
    setCalendarFocus(date || '');
    setCurrentPage('calendar');
  }, [setCurrentPage]);
  const clearCalendarFocus = useCallback(() => setCalendarFocus(''), []);

  // 挂载时决定进哪个会话。规则：
  //  - 同一标签刷新（sessionStorage 记着本标签的会话）→ 直接续上（同标签不算冲突）。
  //  - 新开标签/窗口 → 若「上次活跃会话」正被另一个存活标签占用（跨标签 BroadcastChannel 探测），
  //    则开一个新会话，避免两个窗口撞同一会话 → openclaw 并发 takeover 崩溃（后端还有 flock 兜底）。
  //  - 否则续上上次会话（保留「关页重开续接」的体验）。
  const TAB_SESSION_KEY = 'follvkit_tab_session';
  useEffect(() => {
    const existing = loadSessions();
    let ch: BroadcastChannel | null = null;
    try { ch = new BroadcastChannel('follvkit-session'); } catch { ch = null; }

    const settle = (id: string, sess: ChatSession[]) => {
      setSessions(sess);
      setActiveSessionId(id);
      const s = sess.find((x) => x.id === id);
      if (s) setSelectedPersona(s.persona || '');
      try { sessionStorage.setItem(TAB_SESSION_KEY, id); } catch { /* ignore */ }
      ch?.postMessage({ type: 'claim', sessionId: id });
    };
    const openNew = (sess: ChatSession[]) => {
      const ns = createSession();
      const updated = [ns, ...sess];
      saveSessions(updated);
      settle(ns.id, updated);
    };

    // 持久监听：别的标签问「谁在用会话 X」时，若正是本标签当前会话就应答 owned
    const onMsg = (e: MessageEvent) => {
      const d = e.data as { type?: string; sessionId?: string } | null;
      if (d?.type === 'query' && d.sessionId && d.sessionId === activeIdRef.current) {
        ch?.postMessage({ type: 'owned', sessionId: d.sessionId });
      }
    };
    ch?.addEventListener('message', onMsg);

    // 1) 本标签刷新：续本标签原会话
    let tabOwn: string | null = null;
    try { tabOwn = sessionStorage.getItem(TAB_SESSION_KEY); } catch { tabOwn = null; }
    if (tabOwn && existing.find((s) => s.id === tabOwn)) {
      settle(tabOwn, existing);
      return () => { ch?.removeEventListener('message', onMsg); ch?.close(); };
    }

    // 2) 新标签：候选=上次活跃会话；先跨标签问有没有别的活标签占着它
    const lastId = loadActiveId();
    const candidate = lastId && existing.find((s) => s.id === lastId) ? lastId : null;
    if (candidate && ch) {
      let taken = false;
      const probe = (e: MessageEvent) => {
        const d = e.data as { type?: string; sessionId?: string } | null;
        if (d?.type === 'owned' && d.sessionId === candidate) taken = true;
      };
      ch.addEventListener('message', probe);
      ch.postMessage({ type: 'query', sessionId: candidate });
      const t = setTimeout(() => {
        ch?.removeEventListener('message', probe);
        if (taken) openNew(existing);      // 另一个窗口在用 → 开新会话
        else settle(candidate, existing);  // 没人占 → 续上
      }, 250);
      return () => { clearTimeout(t); ch?.removeEventListener('message', probe); ch?.removeEventListener('message', onMsg); ch?.close(); };
    }

    // 3) 无候选 / 不支持 BroadcastChannel：退化为原逻辑（复用空会话或新建；后端 flock 兜底防崩）
    if (candidate) {
      settle(candidate, existing);
    } else {
      const empty = existing.find((s) => s.messages.length === 0);
      if (empty) settle(empty.id, existing);
      else openNew(existing);
    }
    return () => { ch?.removeEventListener('message', onMsg); ch?.close(); };
  }, []);

  // 持久化当前活跃会话 id，重开网页据此续接上次对话（修复"今天再问就忘了"）。
  // 仅在非空时写：避免挂载首刷 activeSessionId 尚为 null 时误清掉已存的 id。
  // 同时更新本标签的 sessionStorage 标记：手动切会话/新建后刷新本标签仍续在正确会话上。
  useEffect(() => {
    if (activeSessionId) {
      saveActiveId(activeSessionId);
      try { sessionStorage.setItem(TAB_SESSION_KEY, activeSessionId); } catch { /* ignore */ }
    }
  }, [activeSessionId]);

  // Fetch status on mount — 真实反映 gateway 状态 + 首次引导检测
  useEffect(() => {
    let active = true;
    const initialPersonaRequest = personaRequestId.current + 1;
    // The profile list remains available even if the broader status request fails.
    const profileList = refreshPersonas().catch(() => null);
    const invalidateProfiles = () => { personaRequestId.current++; };
    // 先问 bootstrap：模型没配好时，画像推荐弹窗要让位 —— 一次只问用户一件事，
    // 而且画像配得再好，没有模型也对话不了。
    const bootstrap = fetch('./api/settings/bootstrap')
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);

    Promise.all([fetchStatus(), bootstrap, profileList])
      .then(([data, boot, list]) => {
        if (!active) return;
        const current = personaRequestId.current === initialPersonaRequest;
        if (list === null && current) {
          try {
            setPersonas(parsePersonas(data.personas));
            setPersonasLoaded(true);
          } catch { /* 未验证的响应不能作为空画像列表。 */ }
        }
        setGatewayStatus(data.gateway ? 'connected' : 'disconnected');
        setApiDirect(data.transport === 'api');
        setAgentRuntime(data.runtime || 'openclaw');
        const unconfigured = !!boot && boot.modelConfigured === false;
        if (unconfigured) {
          // 直接打开设置面板（它默认就停在「模型配置 · 对话」页）
          setNeedModelSetup(true);
          setSettingsOpen(true);
          return;
        }
        // 首次使用：没有任何个性化画像 且 未看过引导 → 推荐配置
        if (current && (list ?? data.personas ?? []).length === 0 && !onboardingSeen()) {
          setShowRecommend(true);
        }
      })
      .catch(() => {
        if (active) setGatewayStatus('disconnected');
      });
    return () => { active = false; invalidateProfiles(); };
  }, [refreshPersonas]);

  const activeSession = sessions.find((s) => s.id === activeSessionId) || null;

  // 最新 sessions 的 ref，供回调里读取而不必进依赖数组（避免闭包过期/频繁重建）
  const sessionsRef = useRef(sessions);
  useEffect(() => { sessionsRef.current = sessions; }, [sessions]);

  // 当前活跃会话 id 的 ref：供跨标签「谁在用会话 X」查询时即时应答（见挂载 effect）
  const activeIdRef = useRef<string | null>(activeSessionId);
  useEffect(() => { activeIdRef.current = activeSessionId; }, [activeSessionId]);

  // ---- 流式对话：状态与生命周期都放在 App（永不卸载），切页/切 ChatPage 都不中断/丢失 ----
  const [streams, setStreams] = useState<Record<string, StreamState>>({});
  const streamCtl = useRef<Record<string, AbortController>>({});
  const streamAcc = useRef<Record<string, { content: string; thinking: string; steps: string[]; questions: ChatQuestion[] }>>({});
  const finalizers = useRef(new Map<string, { owner: object; finish: () => void; timer?: ReturnType<typeof setTimeout> }>());
  const answeredRef = useRef<Set<string>>(new Set());   // 已提交答案的 question id：重放/恢复不再重现
  // ---- 打字机：分批到达的 token 按节奏吐给界面 ----
  const typingBuf = useRef<Record<string, string>>({});
  const typingTimer = useRef<Record<string, ReturnType<typeof setInterval>>>({});
  const TYPING_INTERVAL = 12;          // 每 tick 间隔 ms（短回复约 83 字/秒：快且有逐字感）

  const pumpTyping = (sessionId: string) => {
    const buf = typingBuf.current[sessionId] || '';
    if (!buf) { clearTyping(sessionId); return; }
    // 动态步长：<80 字逐字吐（83字/秒），每满 80 字每 tick 多吐 1 字，长文更快
    const step = Math.max(1, Math.floor(buf.length / 80));
    const take = buf.slice(0, step);
    typingBuf.current[sessionId] = buf.slice(step);
    const a = streamAcc.current[sessionId]; if (!a) { clearTyping(sessionId); return; }
    a.content += take;
    setStreams((p) => (p[sessionId] ? { ...p, [sessionId]: { ...p[sessionId], content: a.content } } : p));
  };
  const startTypingPump = (sessionId: string) => {
    if (typingTimer.current[sessionId]) return;
    typingTimer.current[sessionId] = setInterval(() => pumpTyping(sessionId), TYPING_INTERVAL);
  };
  const ensureTypingPump = (sessionId: string) => {
    if (!typingTimer.current[sessionId]) startTypingPump(sessionId);
  };
  const clearTyping = (sessionId: string) => {
    const t = typingTimer.current[sessionId];
    if (t) { clearInterval(t); delete typingTimer.current[sessionId]; }
  };
  /** 收尾冲刷：把剩余队列立刻吐完（避免结束瞬间内容被截断）。 */
  const flushTyping = (sessionId: string) => {
    clearTyping(sessionId);
    const buf = typingBuf.current[sessionId] || '';
    if (!buf) return;
    typingBuf.current[sessionId] = '';
    const a = streamAcc.current[sessionId]; if (!a) return;
    a.content += buf;
    setStreams((p) => (p[sessionId] ? { ...p, [sessionId]: { ...p[sessionId], content: a.content } } : p));
  };

  const appendAssistant = useCallback((sessionId: string, msg: ChatMessage, sessionKey?: string) => {
    setSessions((prev) => {
      const next = prev.map((s) =>
        s.id === sessionId
          ? { ...s, messages: [...s.messages, msg], sessionKey: sessionKey || s.sessionKey, pendingTurnId: undefined }
          : s);
      saveSessions(next);
      return next;
    });
  }, []);

  const clearStream = useCallback((sessionId: string) => {
    const pending = finalizers.current.get(sessionId);
    if (pending?.timer) clearTimeout(pending.timer);
    finalizers.current.delete(sessionId);
    // 打字机收尾：剩余队列立刻吐出，避免结束瞬间内容被截断
    flushTyping(sessionId);
    delete streamCtl.current[sessionId];
    delete streamAcc.current[sessionId];
    setStreams((prev) => {
      const next = { ...prev };
      delete next[sessionId];
      return next;
    });
  }, []);

  const finalizeStream = useCallback((sessionId: string, owner: typeof streamAcc.current[string],
    sessionKey?: string, error?: Error) => {
    if (streamAcc.current[sessionId] !== owner || finalizers.current.has(sessionId)) return;
    const pending: { owner: object; finish: () => void; timer?: ReturnType<typeof setTimeout> } = {
      owner,
      finish: () => {
        if (finalizers.current.get(sessionId) !== pending || streamAcc.current[sessionId] !== owner) return;
        finalizers.current.delete(sessionId);
        if (pending.timer) clearTimeout(pending.timer);
        flushTyping(sessionId);
        appendAssistant(sessionId, {
          role: 'assistant', content: owner.content + (error ? `\n\nError: ${error.message}` : ''),
          thinking: owner.thinking || undefined, activity: owner.steps.join('\n') || undefined,
          questions: owner.questions.length ? [...owner.questions] : undefined,
        }, sessionKey);
        clearStream(sessionId);
        try { sessionStorage.removeItem(`follvkit_pending_turn:${sessionId}`); } catch {}
      },
    };
    finalizers.current.set(sessionId, pending);
    const poll = () => {
      if (finalizers.current.get(sessionId) !== pending || streamAcc.current[sessionId] !== owner) return;
      if (typingBuf.current[sessionId] && document.visibilityState !== 'hidden') {
        pending.timer = setTimeout(poll, 60);
      } else pending.finish();
    };
    poll();
  }, [appendAssistant, clearStream]);

  useEffect(() => {
    const handleVisibility = () => {
      if (document.visibilityState !== 'hidden') return;
      for (const sessionId of Object.keys(streamAcc.current)) flushTyping(sessionId);
      for (const pending of [...finalizers.current.values()]) pending.finish();
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => document.removeEventListener('visibilitychange', handleVisibility);
  }, []);

  const closeQuestion = useCallback((sessionId: string, closed: { id: string; status: string }) => {
    const owner = streamAcc.current[sessionId];
    if (owner) {
      owner.questions = owner.questions.map(question => question.id === closed.id
        ? { ...question, status: closed.status } : question);
      setStreams(previous => previous[sessionId] ? { ...previous,
        [sessionId]: { ...previous[sessionId], questions: [...owner.questions] } } : previous);
    }
    setSessions(previous => {
      const updated = previous.map(session => session.id === sessionId ? { ...session,
        messages: session.messages.map(message => ({ ...message, questions: message.questions?.map(question =>
          question.id === closed.id ? { ...question, status: closed.status } : question) })) } : session);
      saveSessions(updated);
      return updated;
    });
  }, []);

  const receiveQuestion = useCallback((sessionId: string, owner: typeof streamAcc.current[string], q: ChatQuestion) => {
    if (streamAcc.current[sessionId] !== owner || answeredRef.current.has(q.id) || owner.questions.some(question => question.id === q.id)) return;
    owner.questions.push({ ...q, status: q.status || 'pending' });
    setStreams(previous => previous[sessionId] ? { ...previous,
      [sessionId]: { ...previous[sessionId], questions: [...owner.questions] } } : previous);
    void questionStatus([q.id]).then(states => {
      const status = states[q.id]?.status;
      if (status && status !== 'pending' && status !== 'unknown') closeQuestion(sessionId, { id: q.id, status });
    });
  }, [closeQuestion]);

  // 启动一次流式（fetch + 累积 + 回调）——只管流，不动消息列表
  const startStream = useCallback((
    sessionId: string,
    text: string,
    persona: string | undefined,
    attachments: UploadedFile[] = [],
  ) => {
    const turnId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    try { sessionStorage.setItem(`follvkit_pending_turn:${sessionId}`, turnId); } catch { /* ignore */ }
    setSessions((prev) => {
      const next = prev.map((s) => (s.id === sessionId ? { ...s, pendingTurnId: turnId } : s));
      saveSessions(next); return next;
    });
    const owner = { content: '', thinking: '', steps: [] as string[], questions: [] as ChatQuestion[] };
    streamAcc.current[sessionId] = owner;
    setStreams((prev) => ({ ...prev, [sessionId]: { content: '', thinking: '', activity: '', questions: [] } }));
    // 打字机队列：流式事件按批到达（OpenClaw 攒批），前端按字符节奏显示，体验逐字浮现。
    typingBuf.current[sessionId] = '';
    startTypingPump(sessionId);
    streamCtl.current[sessionId] = streamChat(
      text, persona, sessionId,
      (chunk) => {
        const a = streamAcc.current[sessionId]; if (a !== owner) return;
        // 不直接追加 content——进打字机队列，pump 按节奏吐出（切会话不中断，队列归属 sessionId）
        typingBuf.current[sessionId] = (typingBuf.current[sessionId] || '') + chunk;
        ensureTypingPump(sessionId);
      },
      (sessionKey) => {
        // done 不能立即 flush——token 和 done 几乎同时到达（OpenClaw 攒批），
        // 立即 flush 会把整包瞬间冲出，打字机白做。等队列吐完再落盘。
        finalizeStream(sessionId, owner, sessionKey);
      },
      (err) => {
        finalizeStream(sessionId, owner, undefined, err);
      },
      (thinkChunk) => {
        const a = streamAcc.current[sessionId]; if (a !== owner) return;
        a.thinking = (a.thinking + thinkChunk).slice(-4000);
        // 有真实思考流 → 清掉防呆提示（不再显示「未卡住」）
        setStreams((p) => (p[sessionId] ? { ...p, [sessionId]: { ...p[sessionId], thinking: a.thinking, stillWorking: undefined } } : p));
      },
      (status) => {
        const a = streamAcc.current[sessionId]; if (a !== owner) return;
        if (a.steps[a.steps.length - 1] !== status) a.steps.push(status);
        // 有真实活动状态 → 清掉防呆提示，让真实状态占据活动行
        setStreams((p) => (p[sessionId] ? { ...p, [sessionId]: { ...p[sessionId], activity: status, stillWorking: undefined } } : p));
      },
      // onInterrupted：SSE 被中断（长任务时代理掐断），但后端仍在跑并会落盘完整结果。
      // streamChat 会按 eventId 自动重连并补发遗漏事件；这里只更新用户可见状态。
      () => {
        if (streamAcc.current[sessionId] !== owner) return;
        setStreams((p) => (p[sessionId]
          ? { ...p, [sessionId]: { ...p[sessionId], activity: '连接中断，正在自动续接…' } } : p));
      },
      turnId,
      false,
      undefined,
      attachments,
      (q) => {
        // ask_user 问答题：追加进流式状态（去重），ChatPage 渲染为选项卡片
        // 重放可能带已解决/已过期的旧问题，先查状态只留 pending（失败则保留）
        receiveQuestion(sessionId, owner, q);
      },
      // onHeartbeat：防呆心跳（30s 静默）。只设独立的「未卡住」提示，绝不写 activity/thinking → 不顶掉真实状态。
      (note) => { if (streamAcc.current[sessionId] === owner) setStreams((p) => (p[sessionId] ? { ...p, [sessionId]: { ...p[sessionId], stillWorking: note } } : p)); },
      (closed) => closeQuestion(sessionId, closed),
    );
  }, [finalizeStream, closeQuestion, receiveQuestion]);

  // 刷新/重开页面后按 eventId=0 重放当前 job，再继续实时 tail；旧任务无事件日志时退回最终快照。
  const resumePendingTurn = useCallback((sessionId: string) => {
    if (streamCtl.current[sessionId] || streamAcc.current[sessionId]) return;  // 本标签正在跑，不插手
    const s = sessionsRef.current.find((x) => x.id === sessionId);
    const last = s?.messages[s.messages.length - 1];
    if (!last || last.role !== 'user') return;   // 没有悬空的用户消息 = 无需恢复
    let turnId = s.pendingTurnId;
    try { turnId = sessionStorage.getItem(`follvkit_pending_turn:${sessionId}`) || turnId; } catch { /* use persisted id */ }
    const owner = { content: '', thinking: '', steps: [] as string[], questions: [] as ChatQuestion[] };
    streamAcc.current[sessionId] = owner;
    setStreams((p) => ({ ...p, [sessionId]: { content: '', thinking: '', activity: '正在接回上一轮结果…', questions: [] } }));
    typingBuf.current[sessionId] = '';
    startTypingPump(sessionId);
    if (!turnId) {
      void fetchLastTurn(sessionId).then((r) => {
        if (streamAcc.current[sessionId] !== owner) return;
        if (r.status === 'done') appendAssistant(sessionId, { role: 'assistant', content: r.text || '（无输出）' });
        clearStream(sessionId);
      }).catch(() => { if (streamAcc.current[sessionId] === owner) clearStream(sessionId); });
      return;
    }
    streamCtl.current[sessionId] = streamChat(
      '', undefined, sessionId,
      (chunk) => {
        const a = streamAcc.current[sessionId]; if (a !== owner) return;
        typingBuf.current[sessionId] = (typingBuf.current[sessionId] || '') + chunk;
        ensureTypingPump(sessionId);
      },
      (sessionKey) => {
        finalizeStream(sessionId, owner, sessionKey);
      },
      (err) => {
        finalizeStream(sessionId, owner, undefined, err);
      },
      (chunk) => { const a = streamAcc.current[sessionId]; if (a === owner) a.thinking = (a.thinking + chunk).slice(-4000); },
      (status) => {
        const a = streamAcc.current[sessionId]; if (a !== owner) return;
        if (a.steps[a.steps.length - 1] !== status) a.steps.push(status);
        setStreams((p) => (p[sessionId] ? { ...p, [sessionId]: { ...p[sessionId], activity: status } } : p));
      },
      () => { if (streamAcc.current[sessionId] === owner) setStreams((p) => (p[sessionId]
        ? { ...p, [sessionId]: { ...p[sessionId], activity: '正在自动续接…' } } : p)); },
      turnId,
      true,
      () => {
        // The event log may disappear after a backend restart. Prefer the
        // completed per-session snapshot; otherwise terminate stale recovery.
        void fetchLastTurn(sessionId, turnId).then((r) => {
          if (streamAcc.current[sessionId] !== owner) return;
          if (r.status === 'done') {
            appendAssistant(sessionId, { role: 'assistant', content: r.text || '（无输出）' });
          } else {
            appendAssistant(sessionId, {
              role: 'assistant',
              content: '上一轮任务记录不可恢复，执行结果尚未确认。请先检查已有结果及外部操作记录，再决定是否发起新任务。',
            });
          }
          clearStream(sessionId);
          try { sessionStorage.removeItem(`follvkit_pending_turn:${sessionId}`); } catch { /* ignore */ }
        }).catch(() => {
          if (streamAcc.current[sessionId] !== owner) return;
          appendAssistant(sessionId, {
            role: 'assistant', content: '暂时无法读取上一轮结果。请先核验已有结果，不要直接重复执行外部操作。',
          });
          clearStream(sessionId);
        });
      },
      undefined,   // attachments: 恢复轮次无新附件
      (q) => {
        receiveQuestion(sessionId, owner, q);
      },
      // onHeartbeat：同上，独立的「未卡住」提示，不覆盖 activity/thinking。
      (note) => { if (streamAcc.current[sessionId] === owner) setStreams((p) => (p[sessionId] ? { ...p, [sessionId]: { ...p[sessionId], stillWorking: note } } : p)); },
      (closed) => closeQuestion(sessionId, closed),
    );
  }, [appendAssistant, clearStream, finalizeStream, closeQuestion, receiveQuestion]);

  // 活跃会话确定后（含挂载首刷）尝试恢复它悬空的一轮
  useEffect(() => {
    if (activeSessionId) resumePendingTurn(activeSessionId);
  }, [activeSessionId, resumePendingTurn]);

  // 落用户消息（可选先把 messages 截断到 truncateAt）→ 启动流。retry/edit 都走这里。
  const sendUserAndStream = useCallback((
    sessionId: string,
    displayText: string,
    attachments: UploadedFile[] = [],
    legacyAgentText?: string,
    truncateAt?: number,
  ) => {
    const visible = displayText.trim();
    const agentMessage = (legacyAgentText || displayText).trim();
    if ((!agentMessage && attachments.length === 0) || streamCtl.current[sessionId] || streamAcc.current[sessionId]) return;
    const cur = sessionsRef.current.find((s) => s.id === sessionId);
    const persona = availablePersona(cur?.persona || selectedPersona, personasLoaded ? personas : null) || undefined;
    setSessions((prev) => {
      const next = prev.map((s) => {
        if (s.id !== sessionId) return s;
        const base = truncateAt != null ? s.messages.slice(0, truncateAt) : s.messages;
        const updated = {
          ...s,
          messages: [...base, {
            role: 'user',
            content: visible,
            ...(attachments.length ? { attachments } : {}),
            ...(legacyAgentText && legacyAgentText !== visible ? { agentContent: legacyAgentText } : {}),
          } as ChatMessage],
        };
        updateSessionTitle(updated);
        return updated;
      });
      saveSessions(next);
      return next;
    });
    startStream(sessionId, agentMessage, persona, attachments);
  }, [selectedPersona, startStream, personas, personasLoaded]);

  const handleSendMessage = useCallback((sessionId: string, displayText: string, attachments?: UploadedFile[]) => {
    sendUserAndStream(sessionId, displayText, attachments);
  }, [sendUserAndStream]);

  // 重试/编辑重发：从该用户消息处截断（丢弃它及其之后），用 text 重新发起。
  const handleResend = useCallback((
    sessionId: string,
    userIndex: number,
    displayText: string,
    attachments?: UploadedFile[],
    legacyAgentText?: string,
  ) => {
    sendUserAndStream(sessionId, displayText, attachments, legacyAgentText, userIndex);
  }, [sendUserAndStream]);

  // RI-031：热点雷达 / 选题库「做成内容」不再新开 Chat 会话转发，
  // 直接带入标题、来源、画像、平台、项目/栏目等上下文新建/打开「内容」页稿件，页内用 Skill 辅助创作。
  const handleUseTopic = useCallback((title: string, context?: TopicDraftContext) => {
    if (typeof title !== 'string' || !title.trim()) return;
    const matchedProject = planningOverview?.projects.find((item) => (
      (context?.projectId && item.id === context.projectId)
      || (planningScope.kind === 'project' && item.id === planningScope.id)
    ));
    const matchedAccount = planningScope.kind === 'account'
      ? planningOverview?.accounts.find((item) => item.id === planningScope.id)
      : undefined;
    const projectName = context?.projectName
      || matchedProject?.name
      || (planningScope.kind === 'project' ? planningScope.label : undefined);
    const platform = context?.platform
      || matchedAccount?.platform
      || matchedProject?.accounts?.[0]?.platform;
    const payload = normalizeTopicDraft(title, {
      ...context,
      platform,
      persona: context?.persona || selectedPersona || undefined,
      projectName,
      scopeLabel: context?.scopeLabel || (planningScope.kind !== 'all' ? planningScope.label : undefined),
    });
    setPendingTopicDraft(payload);
    setCurrentPage('outputs');
  }, [selectedPersona, planningScope, planningOverview, setCurrentPage]);

  const handleStopStream = useCallback((sessionId: string) => {
    const pending = finalizers.current.get(sessionId);
    if (pending) { pending.finish(); return; }
    streamCtl.current[sessionId]?.abort();
    // 告诉后端**真正终止**这一轮 agent 并释放会话锁——否则后端进程还在跑、占着锁，下一句会被拦
    void stopChat(sessionId).catch(() => { /* 后端可能已结束，忽略 */ });
    flushTyping(sessionId);   // 停止时立刻把队列余字吐完，保证已到内容不丢
    const a = streamAcc.current[sessionId];
    if (a && (a.content || a.thinking || a.steps.length)) {
      appendAssistant(sessionId, {
        role: 'assistant',
        content: (a.content || '') + '\n\n_（已停止）_',
        thinking: a.thinking || undefined,
        activity: a.steps.join('\n') || undefined,
        questions: a.questions.length ? [...a.questions] : undefined,
      });
    }
    clearStream(sessionId);
    // 关键：清掉「本轮进行中」标记，否则下一句被判为「上一条还没跑完」拦下
    setSessions((prev) => {
      const next = prev.map((s) => (s.id === sessionId ? { ...s, pendingTurnId: undefined } : s));
      saveSessions(next);
      return next;
    });
    try { sessionStorage.removeItem(`follvkit_pending_turn:${sessionId}`); } catch { /* ignore */ }
  }, [appendAssistant, clearStream]);

  const handleSessionRename = useCallback((id: string, title: string) => {
    const t = title.trim();
    if (!t) return;
    setSessions((prev) => {
      const next = prev.map((s) => (s.id === id ? { ...s, title: t } : s));
      saveSessions(next);
      return next;
    });
  }, []);

  const handleSessionArchive = useCallback((id: string, archived: boolean) => {
    setSessions((prev) => {
      const next = prev.map((s) => (s.id === id ? { ...s, archived } : s));
      saveSessions(next);
      return next;
    });
    // 归档当前激活会话 → 切到另一个未归档会话或新建
    if (archived && id === activeSessionId) {
      const rest = sessionsRef.current.filter((s) => s.id !== id && !s.archived);
      if (rest.length) {
        setActiveSessionId(rest[0].id);
      } else {
        const ns = createSession(selectedPersona || undefined);
        setSessions((prev) => { const u = [ns, ...prev]; saveSessions(u); return u; });
        setActiveSessionId(ns.id);
      }
      setCurrentPage('chat');
    }
  }, [activeSessionId, selectedPersona, setCurrentPage]);

  const handleNewChat = useCallback(() => {
    const newSession = createSession(selectedPersona || undefined);
    setSessions((prev) => {
      const updated = [newSession, ...prev];
      saveSessions(updated);
      return updated;
    });
    setActiveSessionId(newSession.id);
    setCurrentPage('chat');
  }, [selectedPersona, setCurrentPage]);

  const handleSessionSelect = useCallback((id: string) => {
    setActiveSessionId(id);
    const target = sessions.find(s => s.id === id);
    if (target) {
      setSelectedPersona(target.persona || '');
    }
    setCurrentPage('chat');
  }, [sessions, setCurrentPage]);

  const handleSessionDelete = useCallback((id: string) => {
    if (!window.confirm('确定删除这条对话？')) return;

    const target = sessionsRef.current.find((s) => s.id === id);
    const wasRunning = Boolean(streamCtl.current[id]);
    const stopped = wasRunning
      ? stopChat(id).catch(() => ({ stopped: false }))
      : Promise.resolve({ stopped: false });
    streamCtl.current[id]?.abort();   // 删除正在流式的会话时中止其流
    clearStream(id);
    try { sessionStorage.removeItem(`follvkit_pending_turn:${id}`); } catch { /* ignore */ }

    if (target?.sessionKey) {
      // Do not delete OpenClaw's session record while its agent is still
      // writing to it; the stop endpoint waits for backend cleanup first.
      void stopped.then(() => deleteRemoteSession(target.sessionKey as string)).catch(() => {});
    }

    setSessions((prev) => {
      const updated = prev.filter((s) => s.id !== id);
      saveSessions(updated);

      if (id === activeSessionId) {
        if (updated.length > 0) {
          setActiveSessionId(updated[0].id);
        } else {
          const newSession = createSession();
          updated.unshift(newSession);
          saveSessions(updated);
          setActiveSessionId(newSession.id);
        }
      }
      return updated;
    });
  }, [activeSessionId, clearStream]);

  // 首次引导：跳过（用通用模式）
  const dismissRecommend = useCallback(() => {
    localStorage.setItem(ONBOARDING_SEEN_KEY, '1');
    setShowRecommend(false);
  }, []);

  // 打开引导向导
  const openWizard = useCallback(() => {
    setShowRecommend(false);
    setShowWizard(true);
  }, []);

  // 画像创建完成
  const handleProfileCreated = useCallback((name: string) => {
    localStorage.setItem(ONBOARDING_SEEN_KEY, '1');
    setShowWizard(false);
    refreshPersonas().then((list) => {
      if (list === null) return;
      setSelectedPersona(name);
      // 用新画像开一个新会话
      const newSession = createSession(name);
      setSessions((prev) => {
        const updated = [newSession, ...prev];
        saveSessions(updated);
        return updated;
      });
      setActiveSessionId(newSession.id);
      setCurrentPage('profile');
    }).catch(() => {});
  }, [refreshPersonas, setCurrentPage]);

  // 画像删除完成：刷新列表 + 若删的是当前选中的则清空选择
  const handleProfileDeleted = useCallback((name: string) => {
    setPersonas((list) => list.filter((p) => p.name !== name));
    setSelectedPersona((cur) => (cur === name ? '' : cur));
    void refreshPersonas().catch(() => {});
  }, [refreshPersonas]);

  // RI-025：范围筛选器下沉到真正按范围生效的 3 个页面（选题库 / 栏目规划 / 账号），
  // 统一复用 App 层的 scope 状态、持久化、失效回退与未保存表单保护。
  const scopeControl = (
    <ScopeSwitcher
      scope={planningScope}
      overview={planningOverview}
      loading={planningLoading}
      error={planningError}
      notice={scopeNotice}
      onSelect={requestScope}
      onAddAccount={() => setAddPlanAccountOpen(true)}
      onCreateProject={() => setCreatePlanProjectOpen(true)}
      onManageOwnership={handleManageOwnership}
      onRetry={() => void refreshPlanningOverview()}
    />
  );

  // 流式生命周期在 App，页面切换随意——ChatPage 可自由卸载/重挂，回来从 props 读流式态即可。
  const renderPage = () => {
    switch (currentPage) {
      case 'watchlist':
        return (
          <WatchlistPage
            persona={selectedPersona}
            onOpenSkills={() => requestPage('skills')}
            onOpenIdeas={() => requestPage('ideas')}
          />
        );
      case 'review':
        return (
          <ReviewPage
            initialTab={reviewTab}
            onTabChange={handleReviewTabChange}
            onOpenPublish={() => requestPage('publish')}
            onOpenOutputs={() => requestPage('outputs')}
            onOpenIdeas={() => requestPage('ideas')}
          />
        );
      case 'series':
        return (
          <SeriesPage
            key={`series-${scopeKey}`}
            scope={planningScope}
            scopeControl={scopeControl}
            overview={planningOverview}
            refreshOverview={refreshPlanningOverview}
            onOpenIdeas={() => requestPage('ideas')}
            onAddAccount={() => setAddPlanAccountOpen(true)}
            onCreateProject={() => setCreatePlanProjectOpen(true)}
            onDirtyChange={setScopeDirty}
          />
        );
      case 'dashboard':
        return (
          <WorkbenchPage
            onOpenContent={openContentFromMedia}
            onOpenPublishAt={openPublishAt}
            onOpenPublishCenter={() => setCurrentPage('publish')}
            onOpenIdeas={() => requestPage('ideas')}
            onOpenTrends={() => setCurrentPage('trends')}
            onOpenWatchlist={() => requestPage('watchlist')}
            onOpenCalendar={openCalendarAt}
          />
        );
      case 'chat':
        return activeSession ? (
          <ChatPage
            apiDirect={apiDirect}
            key={activeSession.id}
            session={activeSession}
            stream={streams[activeSession.id]}
            onSend={(displayText, attachments) => handleSendMessage(activeSession.id, displayText, attachments)}
            onStop={() => handleStopStream(activeSession.id)}
            onResend={(userIndex, displayText, attachments, legacyAgentText) => handleResend(
              activeSession.id, userIndex, displayText, attachments, legacyAgentText,
            )}
            onQuestionAnswered={(qid) => {
              answeredRef.current.add(qid);
              closeQuestion(activeSession.id, { id: qid, status: 'answered' });
              // 已答题从流式状态中移除——切走/切回会话都不再重现（组件内部 state 会在重挂时清零，只藏不移除没用）
              const a = streamAcc.current[activeSession.id];
              if (a) {
                const before = a.questions.length;
                const kept = a.questions.filter((q) => q.id !== qid);
                if (kept.length !== before) {
                  a.questions = kept;
                  setStreams((p) => {
                    const cur = p[activeSession.id];
                    if (!cur) return p;
                    return { ...p, [activeSession.id]: { ...cur, questions: [...kept] } };
                  });
                }
              }
            }}
            onQuestionClosed={(id, status) => closeQuestion(activeSession.id, { id, status })}
          />
        ) : null;
      case 'usage':
        return <UsagePage taskId={usageJump || null} onTaskChange={openUsageTask} />;
      case 'trends':
        return <TrendsPage persona={selectedPersona} onUseTopic={handleUseTopic} />;
      case 'ideas':
        return (
          <IdeasPage
            key={`ideas-${scopeKey}`}
            onUseTopic={handleUseTopic}
            scope={planningScope}
            scopeControl={scopeControl}
            refreshOverview={refreshPlanningOverview}
            onDirtyChange={setScopeDirty}
          />
        );
      case 'calendar':
        return <CalendarPage focusDate={calendarFocus} onFocusHandled={clearCalendarFocus} />;
      case 'publish':
        return (
          <PublishingQueuePage
            persona={selectedPersona}
            focus={publishFocus}
            onFocusHandled={clearPublishFocus}
            onOpenAccounts={() => setCurrentPage('accounts')}
            initialView={publishView}
            onViewChange={handlePublishViewChange}
            onOpenContent={openContentFromMedia}
            onOpenCalendar={() => setCurrentPage('calendar')}
            onOpenContentList={() => setCurrentPage('outputs')}
          />
        );
      case 'breakdown':
        return (
          <BreakdownStudioPage
            persona={selectedPersona}
            onOpenIdeas={() => requestPage('ideas')}
            onOpenSkills={() => requestPage('skills')}
          />
        );
      case 'skills':
        return <SkillPage persona={selectedPersona} />;
      case 'outputs':
        return (
          <ContentWorkspace
            persona={selectedPersona}
            jumpPath={outputsJump}
            onJumpHandled={clearOutputsJump}
            openContentId={contentJump}
            openContentSpecId={contentJumpSpec}
            onOpenContentHandled={clearContentJump}
            initialSubView={outputsSubView}
            onSubViewHandled={clearOutputsSubView}
            pendingTopicDraft={pendingTopicDraft}
            onTopicDraftHandled={clearPendingTopicDraft}
            // 编辑器「去发布」：平台稿已保存并锁进 sessionStorage，
            // 这里把页面切到发布中心，由它读回来接着走审核/提交。
            onOpenPublish={() => setCurrentPage('publish')}
          />
        );
      case 'accounts':
        return (
          <AccountsPage
            key={`accounts-${scopeKey}`}
            scope={planningScope}
            scopeControl={scopeControl}
            overview={planningOverview}
            refreshOverview={refreshPlanningOverview}
          />
        );
      case 'profile':
        return <ProfilePage persona={selectedPersona} onUsePersona={handlePersonaChange} onNewProfile={() => setShowWizard(true)} onDeleted={handleProfileDeleted} loadPersonas={refreshPersonas} />;
      default:
        return null;
    }
  };

  const handlePersonaChange = useCallback((persona: string) => {
    setSelectedPersona(persona);
    setCurrentPage('chat');
    const cur = sessionsRef.current.find((s) => s.id === activeSessionId);
    if (cur && cur.messages.length === 0) {
      setSessions((prev) => {
        const updated = prev.map((s) =>
          s.id === activeSessionId ? { ...s, persona: persona || undefined } : s);
        saveSessions(updated);
        return updated;
      });
      return;
    }
    const newSession = createSession(persona || undefined);
    setSessions((prev) => {
      const updated = [newSession, ...prev];
      saveSessions(updated);
      return updated;
    });
    setActiveSessionId(newSession.id);
  }, [activeSessionId, setCurrentPage]);

  return (
    <div className={shell.shell}>
      <Sidebar
        currentPage={currentPage}
        onPageChange={requestPage}
        sessions={sessions}
        activeSessionId={activeSessionId}
        onSessionSelect={handleSessionSelect}
        onSessionDelete={handleSessionDelete}
        onSessionRename={handleSessionRename}
        onSessionArchive={handleSessionArchive}
        onNewChat={handleNewChat}
        gatewayStatus={gatewayStatus}
        apiDirect={apiDirect}
        agentRuntime={agentRuntime}
        onOpenSettings={() => setSettingsOpen(true)}
        elevated={scopeDirty}
      />
      <main className={shell.main}>
        {sessionSaveError && (
          <div className={shell.banner} role="alert">
            <span className={shell.bannerText}>会话未能写入浏览器存储，内容仍保留在当前页面。请检查存储空间或权限。</span>
            <Button variant="secondary" size="sm" onClick={() => setSessionSaveError(false)}>关闭提示</Button>
          </div>
        )}
        <div className={shell.host}>
          {renderPage()}
        </div>
      </main>

      {/* 首次使用：推荐配置画像 */}
      <Modal
        open={showRecommend}
        onClose={dismissRecommend}
        title="欢迎使用 FollvKit"
        description="配置你的账号画像，生成的内容会更贴合你的风格、受众和平台调性。大约 2 分钟，也可以随时在侧栏「新建画像」补配。"
        footer={(
          <>
            <Button variant="secondary" onClick={dismissRecommend}>先用通用模式</Button>
            <Button variant="primary" onClick={openWizard}>开始配置</Button>
          </>
        )}
      >
        <div className={shell.welcome}>
          <span className={shell.welcomeMark}><IconHand size={24} /></span>
          <p className={shell.welcomeText}>画像会作为每次创作的背景，写好一次，之后都省心。</p>
        </div>
      </Modal>

      {/* 画像配置向导 */}
      {showWizard && (
        <OnboardingWizard onClose={() => setShowWizard(false)} onCreated={handleProfileCreated} />
      )}

      {/* 表单未保存时切换范围：先确认，取消则保留输入 */}
      <Modal
        open={!!pendingScope || !!pendingNav}
        onClose={() => { setPendingScope(null); setPendingNav(null); }}
        title="放弃未保存的修改？"
        description={pendingNav
          ? '当前表单有未保存的内容。离开这一页会清空这些输入。'
          : '当前表单有未保存的内容。切换范围会清空这些输入。'}
        footer={(
          <>
            <Button variant="secondary" onClick={() => { setPendingScope(null); setPendingNav(null); }}>
              取消
            </Button>
            <Button variant="danger" onClick={() => {
              setScopeDirty(false);
              if (pendingScope) applyScope(pendingScope);
              if (pendingNav) setCurrentPage(pendingNav);
              setPendingScope(null);
              setPendingNav(null);
            }}>{pendingNav ? '放弃并离开' : '放弃并切换'}</Button>
          </>
        )}
      >
        <p className={shell.welcomeText}>也可以先关闭表单保存，再继续。</p>
      </Modal>

      {/* 添加经营账号 / 新建内容项目（范围切换器与空状态共用） */}
      <AddAccountDialog
        open={addPlanAccountOpen}
        overview={planningOverview}
        onClose={() => setAddPlanAccountOpen(false)}
        onCreated={(account) => {
          setAddPlanAccountOpen(false);
          applyScope({ kind: 'account', id: account.id, label: `${account.platform} · ${account.display_name}` });
          void refreshPlanningOverview();
        }}
      />
      <CreateProjectDialog
        open={createPlanProjectOpen}
        onClose={() => setCreatePlanProjectOpen(false)}
        onCreated={(project) => {
          setCreatePlanProjectOpen(false);
          applyScope({ kind: 'project', id: project.id, label: project.name });
          setCurrentPage('series');
          void refreshPlanningOverview();
        }}
      />

      {/* 设置（统一入口：模型配置 · 环境安装 · 更多设置） */}
      {settingsOpen && (
        <SettingsPanel
          banner={needModelSetup
            ? '还没有配置模型 —— 请先在设置中配置主流大模型 API Key（无需安装 OpenClaw 即可运行对话与全部 Skill），或在「执行引擎」里选择已检测到的本机 Agent。'
            : ''}
          onClose={() => {
            setSettingsOpen(false);
            setNeedModelSetup(false);
            void fetchStatus().then((data) => {
              setApiDirect(data.transport === 'api');
              setAgentRuntime(data.runtime || 'openclaw');
              setGatewayStatus(data.gateway ? 'connected' : 'disconnected');
            }).catch(() => setGatewayStatus('disconnected'));
          }}
        />
      )}
    </div>
  );
}
