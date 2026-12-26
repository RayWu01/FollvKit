import { forwardRef } from 'react';
import type { ButtonHTMLAttributes, ReactNode } from 'react';
import styles from './Button.module.css';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** 图标放在文字左侧 */
  icon?: ReactNode;
  /** 图标放在文字右侧 */
  trailingIcon?: ReactNode;
  /** 撑满父容器宽度 */
  block?: boolean;
  /** 只显示图标（需自带 aria-label） */
  iconOnly?: boolean;
}

/**
 * 基础按钮。变体语义：
 * - primary  每屏/每区块最多一个，主行动
 * - secondary 白底 + 描边，常规操作
 * - ghost    透明无边框，工具栏与行内快捷操作
 * - danger   删除、清空
 */
const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', size = 'md', icon, trailingIcon, block, iconOnly, className, children, type = 'button', ...rest },
  ref,
) {
  const classes = [
    styles.button,
    styles[variant],
    styles[size],
    block ? styles.block : '',
    iconOnly ? styles.iconOnly : '',
    className ?? '',
  ].filter(Boolean).join(' ');

  return (
    <button ref={ref} type={type} className={classes} {...rest}>
      {icon && <span className={styles.icon}>{icon}</span>}
      {!iconOnly && children != null && <span className={styles.label}>{children}</span>}
      {trailingIcon && <span className={styles.icon}>{trailingIcon}</span>}
    </button>
  );
});

export default Button;
