import { IconAlert } from './icons';
import Button from './ui/Button';
import styles from './ErrorBoundary.module.css';
import { Component } from 'react';
import type { ErrorInfo, ReactNode } from 'react';

interface Props { children: ReactNode }
interface State { hasError: boolean; message: string }

/** 全局错误边界：任一渲染期异常不再白屏整个应用。 */
export default class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false, message: '' };

  static getDerivedStateFromError(err: Error): State {
    return { hasError: true, message: err.message };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('FollvKit UI error:', error, info);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className={styles.wrap}>
          <div className={styles.icon}><IconAlert size={24} /></div>
          <h2 className={styles.title}>页面出错了</h2>
          <p className={styles.text}>{this.state.message}</p>
          <Button variant="primary" onClick={() => window.location.reload()}>刷新页面</Button>
        </div>
      );
    }
    return this.props.children;
  }
}
