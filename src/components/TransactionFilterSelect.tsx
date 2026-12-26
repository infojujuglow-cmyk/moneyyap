import { Ionicons } from '@expo/vector-icons';
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { colors, radii, spacing } from '@/theme';
import { AppText } from './ui';

export interface TransactionFilterOption {
  value: string;
  label: string;
  group?: string;
}

export interface TransactionFilterSelectProps {
  label: string;
  value: string;
  options: TransactionFilterOption[];
  onChange: (value: string) => void;
  active?: boolean;
}

// Native fallback expands in the page, without a modal or selection sheet.
export function TransactionFilterSelect({ label, value, options, onChange, active = false }: TransactionFilterSelectProps) {
  const [expanded, setExpanded] = useState(false);
  return <View style={styles.field}>
    <AppText variant="caption" style={styles.label}>{label}</AppText>
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ expanded }} onPress={() => setExpanded(!expanded)} style={[styles.control, active && styles.active]}>
      <AppText variant="caption" numberOfLines={1} style={styles.value}>{options.find((option) => option.value === value)?.label ?? options[0]?.label}</AppText>
      <Ionicons name={expanded ? 'chevron-up' : 'chevron-down'} size={15} color={colors.slate} />
    </Pressable>
    {expanded && <ScrollView style={styles.menu} nestedScrollEnabled keyboardShouldPersistTaps="handled">
      {options.map((option, index) => <View key={option.value}>
        {option.group && option.group !== options[index - 1]?.group && <AppText variant="caption" style={styles.group}>{option.group}</AppText>}
        <Pressable accessibilityRole="button" accessibilityState={{ selected: value === option.value }} onPress={() => { onChange(option.value); setExpanded(false); }} style={[styles.option, value === option.value && styles.active]}>
          <AppText variant="caption" style={styles.value}>{option.label}</AppText>
          {value === option.value && <Ionicons name="checkmark" size={16} color={colors.mintDeep} />}
        </Pressable>
      </View>)}
    </ScrollView>}
  </View>;
}

const styles = StyleSheet.create({
  field: { gap: 6 },
  label: { color: colors.slateDark },
  control: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingHorizontal: spacing.md, borderWidth: 1, borderColor: colors.borderStrong, borderRadius: radii.sm, backgroundColor: colors.white },
  value: { flex: 1, color: colors.ink },
  active: { backgroundColor: colors.mintWash, borderColor: colors.mintDark },
  menu: { maxHeight: 240, borderWidth: 1, borderColor: colors.borderStrong, borderRadius: radii.sm, backgroundColor: colors.white },
  option: { minHeight: 44, padding: spacing.md, flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  group: { padding: spacing.sm, color: colors.slate, backgroundColor: colors.surface },
});
