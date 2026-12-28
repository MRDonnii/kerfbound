import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, X } from 'lucide-react';
import { formatNumber, parseNumber } from './number';

export * from './number';

type Cls = string | false | null | undefined;
export const cx = (...parts: Cls[]) => parts.filter(Boolean).join(' ');

/* ---------- Knapper ---------- */

interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'default' | 'primary' | 'quiet' | 'danger' | 'stop';
  size?: 'sm' | 'md' | 'lg';
  icon?: React.ReactNode;
  busy?: boolean;
  pressed?: boolean;
  block?: boolean;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'default', size = 'md', icon, busy, pressed, block, className, children, disabled, ...rest },
  ref
) {
  return (
    <button
      ref={ref}
      type="button"
      {...rest}
      disabled={disabled || busy}
      aria-pressed={pressed}
      aria-busy={busy || undefined}
      className={cx('btn', `btn-${variant}`, `btn-${size}`, block && 'btn-block', className)}
    >
      {busy ? <span className="spinner" aria-hidden /> : icon}
      {children !== undefined && children !== null && <span className="btn-text">{children}</span>}
    </button>
  );
});

interface IconButtonProps extends Omit<ButtonProps, 'children' | 'icon'> {
  /** Vises som hjælpetekst og læses op af skærmlæsere. */
  label: string;
  shortcut?: string;
  children: React.ReactNode;
}

export const IconButton = React.forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { label, shortcut, children, className, variant = 'quiet', ...rest },
  ref
) {
  return (
    <Button
      ref={ref}
      {...rest}
      variant={variant}
      className={cx('btn-icon', className)}
      aria-label={label}
      title={shortcut ? `${label} (${shortcut})` : label}
      icon={children}
    />
  );
});

/* ---------- Felter ---------- */

export const Field: React.FC<{
  label: React.ReactNode;
  hint?: React.ReactNode;
  error?: string | null;
  className?: string;
  children: (ids: { id: string; describedBy?: string }) => React.ReactNode;
}> = ({ label, hint, error, className, children }) => {
  const id = useId();
  const note = error || hint;
  return (
    <div className={cx('field', error && 'field-invalid', className)}>
      <label htmlFor={id}>{label}</label>
      {children({ id, describedBy: note ? `${id}-note` : undefined })}
      {note && (
        <p id={`${id}-note`} className="field-note" role={error ? 'alert' : undefined}>
          {note}
        </p>
      )}
    </div>
  );
};

interface NumberInputProps {
  value: number | null | undefined;
  /** Kaldes én gang, når brugeren er færdig (Enter, Tab, klik væk eller piletaster). */
  onChange: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
  digits?: number;
  unit?: string;
  prefix?: string;
  disabled?: boolean;
  placeholder?: string;
  id?: string;
  'aria-label'?: string;
  'aria-describedby'?: string;
  className?: string;
}

/**
 * Talfelt, der aldrig ændrer på det, brugeren er ved at skrive. Værdien gives først videre,
 * når feltet forlades. Uden for grænserne rettes den til den nærmeste tilladte, og det vises.
 */
export const NumberInput: React.FC<NumberInputProps> = ({
  value, onChange, min, max, step = 1, digits = 2, unit, prefix, disabled, placeholder, className, ...rest
}) => {
  const shown = value === null || value === undefined ? '' : formatNumber(value, digits);
  const [draft, setDraft] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const ref = useRef<HTMLInputElement>(null);

  const limit = (v: number) => Math.min(max ?? Infinity, Math.max(min ?? -Infinity, v));

  const commit = (raw: string) => {
    setDraft(null);
    if (raw.trim() === shown) return setProblem(null);
    const parsed = parseNumber(raw);
    if (parsed === null) {
      setProblem(raw.trim() ? 'Skriv et tal' : null);
      return;
    }
    const next = limit(Number(parsed.toFixed(Math.max(digits, 3))));
    setProblem(
      next === parsed || Math.abs(next - parsed) < 1e-3
        ? null
        : next < parsed ? `Højst ${formatNumber(next, digits)}` : `Mindst ${formatNumber(next, digits)}`
    );
    if (next !== value) onChange(next);
  };

  useEffect(() => {
    if (!problem) return;
    const t = window.setTimeout(() => setProblem(null), 2600);
    return () => window.clearTimeout(t);
  }, [problem]);

  return (
    <span className={cx('num', disabled && 'num-disabled', problem && 'num-problem', className)}>
      {prefix && <span className="num-prefix" aria-hidden>{prefix}</span>}
      <input
        {...rest}
        ref={ref}
        type="text"
        inputMode={min !== undefined && min >= 0 ? 'decimal' : 'text'}
        autoComplete="off"
        enterKeyHint="done"
        disabled={disabled}
        placeholder={placeholder}
        value={draft ?? shown}
        aria-invalid={problem ? true : undefined}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={(e) => draft !== null && commit(e.target.value)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter') {
            commit(e.currentTarget.value);
            e.currentTarget.blur();
          } else if (e.key === 'Escape') {
            setDraft(null);
            const el = e.currentTarget;
            window.requestAnimationFrame(() => el.blur());
          } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault();
            const base = parseNumber(e.currentTarget.value) ?? value ?? 0;
            const delta = step * (e.shiftKey ? 10 : 1) * (e.key === 'ArrowUp' ? 1 : -1);
            const next = limit(Number((base + delta).toFixed(4)));
            setDraft(null);
            if (next !== value) onChange(next);
          }
        }}
      />
      {unit && <span className="num-unit" aria-hidden>{unit}</span>}
      {problem && <span className="num-bubble" role="alert">{problem}</span>}
    </span>
  );
};

export const NumberField: React.FC<NumberInputProps & { label: React.ReactNode; hint?: React.ReactNode }> = ({
  label, hint, ...rest
}) => (
  <Field label={label} hint={hint}>
    {({ id, describedBy }) => <NumberInput {...rest} id={id} aria-describedby={describedBy} />}
  </Field>
);

interface TextInputProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'onChange' | 'value'> {
  value: string;
  onChange: (value: string) => void;
  /** Giv først værdien videre, når feltet forlades. */
  lazy?: boolean;
}

export const TextInput: React.FC<TextInputProps> = ({ value, onChange, lazy, className, ...rest }) => {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <input
      type="text"
      autoComplete="off"
      {...rest}
      className={cx('input', className)}
      value={draft ?? value}
      onChange={(e) => (lazy ? setDraft(e.target.value) : onChange(e.target.value))}
      onBlur={(e) => {
        rest.onBlur?.(e);
        if (lazy && draft !== null) {
          setDraft(null);
          if (draft !== value) onChange(draft);
        }
      }}
      onKeyDown={(e) => {
        rest.onKeyDown?.(e);
        if (lazy && e.key === 'Enter') e.currentTarget.blur();
      }}
    />
  );
};

export interface Option<T extends string> {
  value: T;
  label: string;
  disabled?: boolean;
}

export function Select<T extends string>({
  value, options, onChange, className, ...rest
}: {
  value: T;
  options: readonly Option<T>[] | readonly { group: string; options: readonly Option<T>[] }[];
  onChange: (value: T) => void;
} & Omit<React.SelectHTMLAttributes<HTMLSelectElement>, 'value' | 'onChange'>) {
  const item = (o: Option<T>) => (
    <option key={o.value} value={o.value} disabled={o.disabled}>{o.label}</option>
  );
  return (
    <span className={cx('select', className)}>
      <select {...rest} value={value} onChange={(e) => onChange(e.target.value as T)}>
        {options.map((o) => ('group' in o ? <optgroup key={o.group} label={o.group}>{o.options.map(item)}</optgroup> : item(o)))}
      </select>
      <ChevronDown size={14} aria-hidden />
    </span>
  );
}

export const Switch: React.FC<{
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: React.ReactNode;
  hint?: React.ReactNode;
  disabled?: boolean;
}> = ({ checked, onChange, label, hint, disabled }) => (
  <label className={cx('switch', disabled && 'switch-disabled')}>
    <span className="switch-text">
      {label}
      {hint && <small>{hint}</small>}
    </span>
    <input type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
    <span className="switch-track" aria-hidden />
  </label>
);

export function Segmented<T extends string>({
  value, options, onChange, label, className,
}: {
  value: T;
  options: readonly { value: T; label: React.ReactNode; title?: string; disabled?: boolean }[];
  onChange: (value: T) => void;
  label: string;
  className?: string;
}) {
  return (
    <div className={cx('segmented', className)} role="group" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          title={o.title}
          disabled={o.disabled}
          aria-pressed={o.value === value}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/* ---------- Opdeling af paneler ---------- */

export const Section: React.FC<{
  title: React.ReactNode;
  actions?: React.ReactNode;
  /** Kan foldes sammen. Tilstanden huskes under denne nøgle. */
  foldKey?: string;
  defaultOpen?: boolean;
  className?: string;
  children: React.ReactNode;
}> = ({ title, actions, foldKey, defaultOpen = true, className, children }) => {
  const key = foldKey ? `kerfbound.fold.${foldKey}` : null;
  const [open, setOpen] = useState(() => {
    if (!key) return true;
    try {
      const saved = localStorage.getItem(key);
      return saved === null ? defaultOpen : saved === '1';
    } catch {
      return defaultOpen;
    }
  });
  const bodyId = useId();
  const toggle = () => {
    setOpen((v) => {
      try { localStorage.setItem(key!, v ? '0' : '1'); } catch { /* privat vindue */ }
      return !v;
    });
  };
  return (
    <section className={cx('section', className)}>
      <header className="section-head">
        {key ? (
          <button type="button" className="section-toggle" aria-expanded={open} aria-controls={bodyId} onClick={toggle}>
            <ChevronDown size={14} aria-hidden />
            {title}
          </button>
        ) : (
          <h3>{title}</h3>
        )}
        {actions && <div className="section-actions">{actions}</div>}
      </header>
      {open && <div id={bodyId} className="section-body">{children}</div>}
    </section>
  );
};

export const Notice: React.FC<{
  tone?: 'info' | 'warn' | 'error' | 'ok';
  action?: React.ReactNode;
  children: React.ReactNode;
}> = ({ tone = 'info', action, children }) => (
  <div className={cx('notice', `notice-${tone}`)} role={tone === 'error' ? 'alert' : undefined}>
    <div>{children}</div>
    {action}
  </div>
);

export const Empty: React.FC<{ title: string; children?: React.ReactNode; action?: React.ReactNode }> = ({ title, children, action }) => (
  <div className="empty">
    <strong>{title}</strong>
    {children && <p>{children}</p>}
    {action}
  </div>
);

/* ---------- Menuer ---------- */

/** Holder en flydende boks inden for vinduet. */
function useKeepInside(ref: React.RefObject<HTMLElement | null>, deps: unknown[]) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.translate = '';
    const r = el.getBoundingClientRect();
    const dx = Math.min(0, window.innerWidth - 8 - r.right) || Math.max(0, 8 - r.left);
    const dy = Math.min(0, window.innerHeight - 8 - r.bottom) || Math.max(0, 8 - r.top);
    if (dx || dy) el.style.translate = `${dx}px ${dy}px`;
  }, deps); // eslint-disable-line react-hooks/exhaustive-deps
}

const focusables = (root: HTMLElement) =>
  Array.from(root.querySelectorAll<HTMLElement>(
    'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'
  )).filter((el) => el.offsetParent !== null || el === document.activeElement);

export interface MenuItem {
  label: string;
  icon?: React.ReactNode;
  shortcut?: string;
  onSelect: () => void;
  disabled?: boolean;
  danger?: boolean;
  checked?: boolean;
}
export type MenuEntry = MenuItem | 'separator' | { heading: string } | false | null | undefined;

const MenuList: React.FC<{ entries: MenuEntry[]; onClose: () => void; label: string; style?: React.CSSProperties; className?: string }> = ({
  entries, onClose, label, style, className,
}) => {
  const ref = useRef<HTMLDivElement>(null);
  useKeepInside(ref, [entries.length]);
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>('[role^="menuitem"]:not(:disabled)')?.focus({ preventScroll: true });
  }, []);
  return (
    <div
      ref={ref}
      className={cx('menu', className)}
      role="menu"
      aria-label={label}
      style={style}
      onKeyDown={(e) => {
        e.stopPropagation();
        const items = Array.from(ref.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]:not(:disabled)') ?? []);
        const at = items.indexOf(document.activeElement as HTMLElement);
        const go = (i: number) => {
          e.preventDefault();
          items[(i + items.length) % items.length]?.focus();
        };
        if (e.key === 'ArrowDown') go(at + 1);
        else if (e.key === 'ArrowUp') go(at - 1);
        else if (e.key === 'Home') go(0);
        else if (e.key === 'End') go(items.length - 1);
        else if (e.key === 'Escape' || e.key === 'Tab') {
          e.preventDefault();
          onClose();
        }
      }}
    >
      {entries.map((entry, i) => {
        if (!entry) return null;
        if (entry === 'separator') return <hr key={i} />;
        if ('heading' in entry) return <div key={i} className="menu-heading">{entry.heading}</div>;
        return (
          <button
            key={i}
            type="button"
            role={entry.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
            aria-checked={entry.checked}
            disabled={entry.disabled}
            className={cx(entry.danger && 'menu-danger')}
            onClick={() => {
              onClose();
              entry.onSelect();
            }}
          >
            <span className="menu-icon" aria-hidden>{entry.icon}</span>
            <span className="menu-label">{entry.label}</span>
            {entry.shortcut && <kbd>{entry.shortcut}</kbd>}
            {entry.checked !== undefined && <span className={cx('menu-check', entry.checked && 'on')} aria-hidden />}
          </button>
        );
      })}
    </div>
  );
};

export const MenuButton: React.FC<{
  label: React.ReactNode;
  /** Navn til skærmlæser, når knappen kun er et ikon. */
  ariaLabel?: string;
  icon?: React.ReactNode;
  entries: MenuEntry[];
  align?: 'left' | 'right';
  variant?: ButtonProps['variant'];
  disabled?: boolean;
  chevron?: boolean;
  className?: string;
}> = ({ label, ariaLabel, icon, entries, align = 'left', variant = 'quiet', disabled, chevron = true, className }) => {
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const open = at !== null;
  const show = () => {
    const r = trigger.current?.getBoundingClientRect();
    if (r) setAt({ left: align === 'right' ? r.right : r.left, top: r.bottom + 6 });
  };
  const close = useCallback(() => setAt(null), []);
  const closeAndReturn = useCallback(() => {
    setAt(null);
    trigger.current?.focus({ preventScroll: true });
  }, []);
  return (
    <div className={cx('menu-host', className)}>
      <Button
        ref={trigger}
        variant={variant}
        icon={icon}
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={ariaLabel}
        title={ariaLabel}
        className={cx(!label && !chevron && 'btn-icon')}
        onClick={() => (open ? close() : show())}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            show();
          }
        }}
      >
        {label || chevron ? <>{label}{chevron && <ChevronDown size={13} aria-hidden />}</> : null}
      </Button>
      {at && (
        <FloatingMenu
          left={at.left} top={at.top} alignRight={align === 'right'} owner={trigger}
          entries={entries} label={ariaLabel ?? String(label)} onDismiss={close} onClose={closeAndReturn}
        />
      )}
    </div>
  );
};

/** Menu ved et punkt på skærmen (højreklik eller langt tryk). */
export const ContextMenu: React.FC<{ x: number; y: number; entries: MenuEntry[]; label: string; onClose: () => void }> = ({
  x, y, entries, label, onClose,
}) => <FloatingMenu left={x} top={y} entries={entries} label={label} onDismiss={onClose} onClose={onClose} />;

/**
 * Tegnes øverst på siden, så menuen aldrig klippes af det, den åbnes fra.
 * `onDismiss`: der blev trykket et andet sted. `onClose`: der blev valgt noget eller trykket Esc.
 */
function FloatingMenu({ left, top, alignRight, owner, entries, label, onDismiss, onClose }: {
  left: number; top: number; alignRight?: boolean; owner?: React.RefObject<HTMLElement | null>;
  entries: MenuEntry[]; label: string; onDismiss: () => void; onClose: () => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const outside = (e: Event) => {
      const target = e.target as Node;
      if (!host.current?.contains(target) && !owner?.current?.contains(target)) onDismiss();
    };
    document.addEventListener('pointerdown', outside, true);
    window.addEventListener('blur', onDismiss);
    window.addEventListener('resize', onDismiss);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('blur', onDismiss);
      window.removeEventListener('resize', onDismiss);
    };
  }, [onDismiss, owner]);
  return createPortal(
    <div ref={host} onContextMenu={(e) => e.preventDefault()}>
      <MenuList
        entries={entries} onClose={onClose} label={label}
        style={alignRight ? { right: window.innerWidth - left, left: 'auto', top } : { left, top }}
      />
    </div>,
    document.body
  );
}

/* ---------- Vinduer ---------- */

let openModals = 0;
/** Sandt, når et vindue er åbent. Så skal genveje til tegnefladen være slået fra. */
export const isModalOpen = () => openModals > 0;

export const Modal: React.FC<{
  title: React.ReactNode;
  onClose: () => void;
  /** sm 440, md 640, lg 960, full næsten hele skærmen */
  size?: 'sm' | 'md' | 'lg' | 'full';
  /** Faste knapper i bunden. De er altid synlige, også på små skærme. */
  footer?: React.ReactNode;
  /** Fast række under titlen, fx faner. */
  toolbar?: React.ReactNode;
  /** Fast højde, så vinduet ikke hopper, når indholdet skifter. */
  steady?: boolean;
  /** Luk ikke ved klik udenfor eller Esc (fx mens noget gemmes). */
  locked?: boolean;
  className?: string;
  children: React.ReactNode;
}> = ({ title, onClose, size = 'md', footer, toolbar, steady, locked, className, children }) => {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const close = useRef(onClose);
  close.current = onClose;
  const lock = useRef(locked);
  lock.current = locked;

  useEffect(() => {
    openModals += 1;
    const back = document.activeElement as HTMLElement | null;
    const box = ref.current!;
    if (!box.contains(document.activeElement)) {
      (box.querySelector<HTMLElement>('[data-autofocus]') ?? box).focus({ preventScroll: true });
    }
    const onKey = (e: KeyboardEvent) => {
      const layers = document.querySelectorAll('.modal');
      if (layers[layers.length - 1] !== box) return;
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault();
        if (!lock.current) close.current();
      } else if (e.key === 'Tab') {
        const items = focusables(box);
        if (items.length === 0) return e.preventDefault();
        const first = items[0];
        const last = items[items.length - 1];
        const active = document.activeElement;
        if (e.shiftKey && (active === first || active === box)) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && active === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      openModals -= 1;
      document.removeEventListener('keydown', onKey);
      back?.focus?.({ preventScroll: true });
    };
  }, []);

  return createPortal(
    <div
      className="modal-back"
      onPointerDown={(e) => e.target === e.currentTarget && !locked && onClose()}
    >
      <div
        ref={ref}
        className={cx('modal', `modal-${size}`, steady && 'modal-steady', className)}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
      >
        <header className="modal-head">
          <h2 id={titleId}>{title}</h2>
          <IconButton label="Luk" shortcut="Esc" onClick={onClose} disabled={locked}><X size={18} /></IconButton>
        </header>
        {toolbar && <div className="modal-toolbar">{toolbar}</div>}
        <div className="modal-body">{children}</div>
        {footer && <footer className="modal-foot">{footer}</footer>}
      </div>
    </div>,
    document.body
  );
};

export function Tabs<T extends string>({
  value, tabs, onChange, label, className,
}: {
  value: T;
  tabs: readonly { id: T; label: string; icon?: React.ReactNode; badge?: React.ReactNode }[];
  onChange: (id: T) => void;
  label: string;
  className?: string;
}) {
  return (
    <div
      className={cx('tabs', className)}
      role="tablist"
      aria-label={label}
      onKeyDown={(e) => {
        const dir = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
        if (!dir) return;
        e.preventDefault();
        const i = (tabs.findIndex((t) => t.id === value) + dir + tabs.length) % tabs.length;
        onChange(tabs[i].id);
        (e.currentTarget.children[i] as HTMLElement).focus();
      }}
    >
      {tabs.map((t) => (
        <button
          key={t.id}
          type="button"
          role="tab"
          aria-selected={t.id === value}
          tabIndex={t.id === value ? 0 : -1}
          onClick={() => onChange(t.id)}
        >
          {t.icon}
          <span>{t.label}</span>
          {t.badge}
        </button>
      ))}
    </div>
  );
}

/** Kopierer tekst, også når siden er åbnet over almindelig http på netværket. */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (window.isSecureContext && navigator.clipboard) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Falder tilbage til den gamle metode.
  }
  const area = document.createElement('textarea');
  area.value = text;
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.append(area);
  area.select();
  const ok = document.execCommand('copy');
  area.remove();
  return ok;
}
