interface ToggleSwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  ariaLabel?: string;
  disabled?: boolean;
  variant?: 'default' | 'reader';
  className?: string;
}

/**
 * Tactile matte pill toggle switch inspired by Uiverse gentle-parrot-87:
 * matte charcoal track when off, glowing solid accent capsule when on.
 */
export function ToggleSwitch({
  checked,
  onChange,
  ariaLabel,
  disabled = false,
  variant = 'default',
  className = '',
}: ToggleSwitchProps) {
  const offClass = variant === 'reader' ? 'bg-white/15 hover:bg-white/25' : 'ky-toggle-off';

  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={() => {
        if (!disabled) onChange(!checked);
      }}
      className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full p-1 transition-all duration-200 ease-out focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ky-accent-ring)] disabled:cursor-not-allowed disabled:opacity-45 ${
        checked ? 'ky-toggle-on' : offClass
      } ${className}`}
    >
      <span
        aria-hidden="true"
        className={`h-4 w-4 rounded-full bg-white shadow-sm transition-transform duration-200 ease-out ${
          checked ? 'translate-x-5' : 'translate-x-0'
        }`}
      />
    </button>
  );
}
