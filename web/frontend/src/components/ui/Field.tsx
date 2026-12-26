import { forwardRef } from 'react';
import type { InputHTMLAttributes, ReactNode, TextareaHTMLAttributes } from 'react';
import styles from './Field.module.css';

interface BaseProps {
  label?: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  className?: string;
}

export interface TextFieldProps extends BaseProps, Omit<InputHTMLAttributes<HTMLInputElement>, 'className'> {}

/** 单行输入：浅底、无边框，聚焦时才显主色描边。 */
export const TextField = forwardRef<HTMLInputElement, TextFieldProps>(function TextField(
  { label, hint, error, className, id, ...rest }, ref,
) {
  const inputId = id ?? (typeof label === 'string' ? `field-${label}` : undefined);
  return (
    <label className={[styles.field, className ?? ''].filter(Boolean).join(' ')} htmlFor={inputId}>
      {label && <span className={styles.label}>{label}</span>}
      <input ref={ref} id={inputId} className={[styles.control, error ? styles.invalid : ''].filter(Boolean).join(' ')} {...rest} />
      {error ? <span className={styles.error}>{error}</span> : hint ? <span className={styles.hint}>{hint}</span> : null}
    </label>
  );
});

export interface TextAreaFieldProps extends BaseProps, Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'className'> {}

export const TextAreaField = forwardRef<HTMLTextAreaElement, TextAreaFieldProps>(function TextAreaField(
  { label, hint, error, className, id, rows = 6, ...rest }, ref,
) {
  const inputId = id ?? (typeof label === 'string' ? `field-${label}` : undefined);
  return (
    <label className={[styles.field, className ?? ''].filter(Boolean).join(' ')} htmlFor={inputId}>
      {label && <span className={styles.label}>{label}</span>}
      <textarea ref={ref} id={inputId} rows={rows} className={[styles.control, styles.textarea, error ? styles.invalid : ''].filter(Boolean).join(' ')} {...rest} />
      {error ? <span className={styles.error}>{error}</span> : hint ? <span className={styles.hint}>{hint}</span> : null}
    </label>
  );
});
