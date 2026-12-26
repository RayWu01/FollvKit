import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import ErrorBoundary from './components/ErrorBoundary.tsx'
import { migrateLegacyBrowserStorage } from './lib/browserStorageMigration'

export const BUILD_ID = 'page-restore-1';

// 一次性迁移旧浏览器存储键，必须在 React 渲染之前执行。
migrateLegacyBrowserStorage();
// 打到控制台，便于确认浏览器加载的是最新前端（排查缓存旧包）
console.log(`%cFollvKit build: ${BUILD_ID}`, 'color:#8b5cf6;font-weight:bold');

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
)
