import { useId, type CSSProperties } from 'react';
import { colors, typography } from '@/theme';
import type { TransactionFilterSelectProps } from './TransactionFilterSelect';

const selectStyle: CSSProperties = {
  width: '100%', minWidth: 0, height: 44, boxSizing: 'border-box',
  border: `1px solid ${colors.borderStrong}`, borderRadius: 10,
  backgroundColor: colors.white, color: colors.ink, colorScheme: 'light',
  padding: '0 10px', fontFamily: typography.regular, fontSize: 14,
  cursor: 'pointer', outlineOffset: 3, textOverflow: 'ellipsis',
};

export function TransactionFilterSelect({ label, value, options, onChange, active = false }: TransactionFilterSelectProps) {
  const id = useId();
  const groups = [...new Set(options.flatMap((option) => option.group ? [option.group] : []))];
  const renderOption = (option: typeof options[number]) => <option key={option.value} value={option.value}>{option.label}</option>;
  return <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
    <label htmlFor={id} style={{ fontFamily: typography.medium, fontSize: 12, color: colors.slateDark }}>{label}</label>
    <select id={id} value={value} onChange={(event) => onChange(event.currentTarget.value)} style={{ ...selectStyle, ...(active ? { borderColor: colors.mintDark, backgroundColor: colors.mintWash } : {}) }}>
      {options.filter((option) => !option.group).map(renderOption)}
      {groups.map((group) => <optgroup key={group} label={group}>{options.filter((option) => option.group === group).map(renderOption)}</optgroup>)}
    </select>
  </div>;
}
