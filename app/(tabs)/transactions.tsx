import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useMemo, useState } from 'react';
import { Modal, Platform, Pressable, ScrollView, StyleSheet, TextInput, useWindowDimensions, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ConfirmActionDialog } from '@/components/ConfirmActionDialog';
import { Screen } from '@/components/Screen';
import { TransactionFilterSelect } from '@/components/TransactionFilterSelect';
import { TransactionDateHeader } from '@/components/TransactionDateHeader';
import { TransactionRow } from '@/components/TransactionRow';
import { AppText, Button, EmptyState, IconCircle, Surface } from '@/components/ui';
import { useFinance } from '@/context/FinanceContext';
import { getErrorMessage } from '@/lib/errors';
import { isTransactionReconciled } from '@/lib/reconciliation';
import { groupTransactionsByDate } from '@/lib/transactionDates';
import { categoryBranchIds, transactionFilterCategories, transactionAmountTotals, transactionCategoryOptions } from '@/lib/transactionCategoryFilters';
import { colors, radii, spacing, typography } from '@/theme';
import type { TransactionType } from '@/types/finance';

type ReconciliationFilter = 'all' | 'unreconciled' | 'reconciled';

const transactionTypeOptions: { label: string; value: TransactionType | null }[] = [
  { label: 'All types', value: null },
  { label: 'Expense', value: 'expense' },
  { label: 'Income', value: 'income' },
  { label: 'Internal transfer', value: 'transfer' },
  { label: 'Card payment', value: 'credit_card_payment' },
  { label: 'Refund', value: 'refund' },
];

function MobileTransactionActions({ visible, matchingCount, onClose, onReconcile }: { visible: boolean; matchingCount: number; onClose: () => void; onReconcile: () => void }) {
  return <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}><View style={styles.actionOverlay}><Pressable style={StyleSheet.absoluteFill} onPress={onClose} /><SafeAreaView edges={['bottom']} style={styles.actionSafe}><View style={styles.actionSheet}><View style={styles.actionHandle} /><View style={styles.actionHeading}><AppText variant="h3">Transaction actions</AppText><Pressable hitSlop={10} onPress={onClose}><Ionicons name="close" size={23} color={colors.ink} /></Pressable></View><Pressable disabled={!matchingCount} onPress={onReconcile} style={({ pressed }) => [styles.actionRow, !matchingCount && styles.actionDisabled, pressed && styles.pressed]}><View style={styles.actionIcon}><Ionicons name="checkmark-done-outline" size={20} color={colors.mintDeep} /></View><View style={styles.actionCopy}><AppText variant="bodyMedium">Reconcile matching</AppText><AppText variant="caption" style={styles.muted}>{matchingCount ? `Mark ${matchingCount} matching ${matchingCount === 1 ? 'transaction' : 'transactions'} as reconciled` : 'No unreconciled transactions in this view'}</AppText></View><Ionicons name="chevron-forward" size={18} color={colors.slate} /></Pressable></View></SafeAreaView></View></Modal>;
}

export default function TransactionsScreen() {
  const { width } = useWindowDimensions();
  const desktop = Platform.OS === 'web' && width >= 1024;
  const { transactions, accounts, categories, spaces, selectedSpaceId, setSelectedSpaceId, setTransactionsReconciled } = useFinance();
  const [query, setQuery] = useState('');
  const [thisMonth, setThisMonth] = useState(false);
  const [forVerificationOnly, setForVerificationOnly] = useState(false);
  const [type, setType] = useState<TransactionType | null>(null);
  const [accountId, setAccountId] = useState<string | null>(null);
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [categorySpaceId, setCategorySpaceId] = useState(selectedSpaceId);
  const [reconciliationFilter, setReconciliationFilter] = useState<ReconciliationFilter>('all');
  const [reconcileOpen, setReconcileOpen] = useState(false);
  const [reconcilingId, setReconcilingId] = useState<string | null>(null);
  const [unreconcileTransactionId, setUnreconcileTransactionId] = useState<string | null>(null);
  const [reconciliationError, setReconciliationError] = useState<string | null>(null);
  const [actionsOpen, setActionsOpen] = useState(false);

  const { relevantCategories, selectedCategory, matchingCategoryIds } = useMemo(() => {
    const relevantCategories = transactionFilterCategories(categories, selectedSpaceId, type);
    const selectedCategory = relevantCategories.find((category) => category.id === categoryId);
    return { relevantCategories, selectedCategory, matchingCategoryIds: selectedCategory ? categoryBranchIds(relevantCategories, selectedCategory.id) : null };
  }, [categories, selectedSpaceId, type, categoryId]);

  // Preserve the other filters when the shared Space selector changes.
  if (categorySpaceId !== selectedSpaceId) {
    setCategorySpaceId(selectedSpaceId);
    setCategoryId(null);
  }

  const filtered = useMemo(() => transactions.filter((item) => {
    const date = new Date(item.transactionDate);
    const now = new Date();
    if (selectedSpaceId && item.spaceId !== selectedSpaceId) return false;
    if (forVerificationOnly && !item.classificationReviewRequired) return false;
    if (thisMonth && (date.getMonth() !== now.getMonth() || date.getFullYear() !== now.getFullYear())) return false;
    if (type && item.type !== type) return false;
    if (accountId && item.accountFromId !== accountId && item.accountToId !== accountId) return false;
    if (matchingCategoryIds && (!item.categoryId || !matchingCategoryIds.has(item.categoryId))) return false;
    if (reconciliationFilter === 'unreconciled' && isTransactionReconciled(item)) return false;
    if (reconciliationFilter === 'reconciled' && !isTransactionReconciled(item)) return false;
    if (query) {
      const category = categories.find((candidate) => candidate.id === item.categoryId)?.name ?? '';
      if (!`${item.counterpartyName ?? ''} ${item.merchant ?? ''} ${category} ${item.notes ?? ''} ${item.originalMessage ?? ''} ${item.createdByName}`.toLowerCase().includes(query.toLowerCase())) return false;
    }
    return true;
  }).sort((a, b) => new Date(b.transactionDate).getTime() - new Date(a.transactionDate).getTime()), [accountId, categories, matchingCategoryIds, forVerificationOnly, query, reconciliationFilter, selectedSpaceId, thisMonth, transactions, type]);

  const verificationCount = transactions.filter((item) => item.classificationReviewRequired && (!selectedSpaceId || item.spaceId === selectedSpaceId)).length;
  const transactionGroups = groupTransactionsByDate(filtered);
  const unreconciledMatching = filtered.filter((item) => !isTransactionReconciled(item));
  const unreconciledCount = transactions.filter((item) => (!selectedSpaceId || item.spaceId === selectedSpaceId) && !isTransactionReconciled(item)).length;

  const toggleReconciled = async (id: string) => {
    const transaction = transactions.find((item) => item.id === id);
    if (!transaction || reconcilingId) return;
    if (isTransactionReconciled(transaction)) {
      setUnreconcileTransactionId(id);
      return;
    }
    setReconcilingId(id); setReconciliationError(null);
    try { await setTransactionsReconciled([id], true); }
    catch (reason) { setReconciliationError(getErrorMessage(reason, 'Unable to update reconciliation.')); }
    finally { setReconcilingId(null); }
  };

  const activeSpaces = spaces.filter((space) => !space.isArchived || space.id === selectedSpaceId).sort((left, right) => left.sortOrder - right.sortOrder);
  const categoryOptions = useMemo(() => transactionCategoryOptions(relevantCategories, spaces), [relevantCategories, spaces]);
  const hasFilters = Boolean(query || thisMonth || forVerificationOnly || type || accountId || selectedCategory || selectedSpaceId || reconciliationFilter !== 'all');
  const resetFilters = () => {
    setQuery(''); setThisMonth(false); setForVerificationOnly(false); setType(null);
    setAccountId(null); setCategoryId(null); setSelectedSpaceId(null); setReconciliationFilter('all');
  };
  const matchingTotals = useMemo(() => transactionAmountTotals(filtered), [filtered]);
  const totalSummary = <View accessibilityLiveRegion="polite" style={styles.totalSummary}><View style={styles.totalCopy}><AppText variant="eyebrow" style={styles.muted}>TOTAL AMOUNT</AppText><AppText variant="caption" style={styles.muted}>{filtered.length} matching {filtered.length === 1 ? 'transaction' : 'transactions'}</AppText></View><View style={styles.totalAmounts}>{matchingTotals.map(({ currency, amount }) => <AppText key={currency} variant={desktop ? 'h2' : 'h3'} style={styles.totalAmount}>{new Intl.NumberFormat('en-PH', { style: 'currency', currency, minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(amount)}</AppText>)}</View></View>;
  const filterCellStyle = [styles.filterCell, desktop ? styles.desktopFilterCell : styles.mobileFilterCell];
  const filterControls = <View style={styles.filtersPanel}>
    <View style={styles.searchToolbar}>
      <View style={styles.search}><Ionicons name="search-outline" size={18} color={colors.slate} /><TextInput accessibilityLabel="Search transactions" value={query} onChangeText={setQuery} placeholder={desktop ? 'Search merchant, payer, notes, or message' : 'Search transactions'} placeholderTextColor={colors.slate} style={styles.input} />{query.length > 0 && <Pressable accessibilityLabel="Clear search" hitSlop={8} onPress={() => setQuery('')}><Ionicons name="close-circle" size={18} color={colors.slate} /></Pressable>}</View>
      {!desktop && <Pressable accessibilityLabel="Transaction actions" onPress={() => setActionsOpen(true)} style={styles.toolbarButton}><Ionicons name="ellipsis-horizontal" size={21} color={colors.slateDark} /></Pressable>}
    </View>
    <View style={styles.filterGrid}>
      <View style={filterCellStyle}><TransactionFilterSelect label="Space" value={selectedSpaceId ?? ''} active={Boolean(selectedSpaceId)} options={[{ value: '', label: 'All Spaces' }, ...activeSpaces.map((space) => ({ value: space.id, label: space.name }))]} onChange={(value) => setSelectedSpaceId(value || null)} /></View>
      <View style={filterCellStyle}><TransactionFilterSelect label="Type" value={type ?? ''} active={Boolean(type)} options={transactionTypeOptions.map((option) => ({ value: option.value ?? '', label: option.label }))} onChange={(value) => { setType((value || null) as TransactionType | null); setCategoryId(null); }} /></View>
      <View style={filterCellStyle}><TransactionFilterSelect label="Account" value={accountId ?? ''} active={Boolean(accountId)} options={[{ value: '', label: 'All accounts' }, ...accounts.map((account) => ({ value: account.id, label: `${account.name}${account.isActive ? '' : ' (inactive)'}` }))]} onChange={(value) => setAccountId(value || null)} /></View>
      <View style={filterCellStyle}><TransactionFilterSelect label="Category" value={selectedCategory?.id ?? ''} active={Boolean(selectedCategory)} options={[{ value: '', label: 'All categories' }, ...categoryOptions]} onChange={(value) => setCategoryId(value || null)} /></View>
      <View style={filterCellStyle}><TransactionFilterSelect label="Date" value={thisMonth ? 'this_month' : ''} active={thisMonth} options={[{ value: '', label: 'All time' }, { value: 'this_month', label: 'This month' }]} onChange={(value) => setThisMonth(value === 'this_month')} /></View>
      <View style={filterCellStyle}><TransactionFilterSelect label="Verification" value={forVerificationOnly ? 'verification' : ''} active={forVerificationOnly} options={[{ value: '', label: 'All transactions' }, { value: 'verification', label: `For verification (${verificationCount})` }]} onChange={(value) => setForVerificationOnly(value === 'verification')} /></View>
      <View style={filterCellStyle}><TransactionFilterSelect label="Reconciliation" value={reconciliationFilter} active={reconciliationFilter !== 'all'} options={[{ value: 'all', label: 'All statuses' }, { value: 'unreconciled', label: `Unreconciled (${unreconciledCount})` }, { value: 'reconciled', label: 'Reconciled' }]} onChange={(value) => setReconciliationFilter(value as ReconciliationFilter)} /></View>
      <View style={[...filterCellStyle, styles.resetCell]}><Button label="Reset filters" icon="refresh-outline" variant="ghost" disabled={!hasFilters} onPress={resetFilters} /></View>
    </View>
    {totalSummary}
    {!desktop && reconciliationError && <View style={styles.mobileError}><Ionicons name="alert-circle-outline" size={16} color={colors.danger} /><AppText variant="caption" style={styles.reconciliationError}>{reconciliationError}</AppText></View>}
  </View>;
  const mobileDateHeaderIndices = transactionGroups.map((_, index) => index * 2 + 1);
  return (
    <Screen scroll={desktop} compactHeader={!desktop} title="Transactions" subtitle={desktop ? `${filtered.length} entries · everything in one place` : `${filtered.length} ${filtered.length === 1 ? 'transaction' : 'transactions'}`} contentStyle={desktop ? styles.wideContent : styles.mobileContent} right={desktop ? <Button label="Add transaction" icon="add" onPress={() => router.push('/manual-transaction')} /> : <Pressable accessibilityLabel="Add transaction" onPress={() => router.push('/manual-transaction')}><IconCircle name="add" size={40} background={colors.mint} /></Pressable>}>
      {desktop ? <>
        {filterControls}
        <View style={styles.reconciliationActions}>{reconciliationError && <AppText variant="caption" style={styles.reconciliationError}>{reconciliationError}</AppText>}{unreconciledMatching.length > 0 && <Button label={`Reconcile ${unreconciledMatching.length} matching`} variant="secondary" icon="checkmark-done-outline" onPress={() => setReconcileOpen(true)} />}</View>
        {filtered.length ? <Surface style={styles.list}><View style={styles.tableHeader}><AppText variant="eyebrow" style={styles.typeHeader}>TYPE</AppText><AppText variant="eyebrow" style={styles.accountHeader}>ACCOUNT</AppText><AppText variant="eyebrow" style={styles.receiverHeader}>COUNTERPARTY / DESTINATION</AppText><AppText variant="eyebrow" style={styles.categoryHeader}>CATEGORY</AppText><AppText variant="eyebrow" style={styles.notesHeader}>NOTES</AppText><AppText variant="eyebrow" style={styles.creatorHeader}>ADDED BY</AppText><AppText variant="eyebrow" style={styles.amountHeader}>AMOUNT</AppText><AppText variant="eyebrow" style={styles.statusHeader}>✓</AppText></View>{transactionGroups.map((group) => <View key={group.key}><TransactionDateHeader transactionDate={group.transactionDate} />{group.items.map((item, index) => <View key={item.id}>{index > 0 && <View style={[styles.separator, styles.desktopSeparator]} />}<TransactionRow transaction={item} desktop onPress={() => router.push(`/transaction/${item.id}`)} onToggleReconciled={() => void toggleReconciled(item.id)} reconciliationBusy={reconcilingId === item.id} /></View>)}</View>)}</Surface> : <Surface><EmptyState icon={forVerificationOnly || reconciliationFilter === 'unreconciled' ? 'checkmark-circle-outline' : 'receipt-outline'} title={forVerificationOnly || reconciliationFilter === 'unreconciled' ? 'All caught up' : 'Nothing here yet'} body={forVerificationOnly ? 'No transactions need verification in this view.' : reconciliationFilter === 'unreconciled' ? 'Every transaction in this view is reconciled.' : 'Try another filter, or add a transaction.'} /></Surface>}
      </> : <>
        <ScrollView style={styles.mobileList} contentContainerStyle={styles.mobileListContent} stickyHeaderIndices={filtered.length ? mobileDateHeaderIndices : undefined} showsVerticalScrollIndicator={false}>
          <View style={styles.mobileFilters}>{filterControls}</View>
          {filtered.length ? transactionGroups.flatMap((group) => [
            <View key={`${group.key}-header`} style={styles.mobileStickyDate}><TransactionDateHeader compact transactionDate={group.transactionDate} /></View>,
            <View key={`${group.key}-rows`} style={styles.mobileRows}>{group.items.map((item, index) => <View key={item.id}>{index > 0 && <View style={styles.mobileSeparator} />}<TransactionRow transaction={item} mobileList onPress={() => router.push(`/transaction/${item.id}`)} onToggleReconciled={() => void toggleReconciled(item.id)} reconciliationBusy={reconcilingId === item.id} /></View>)}</View>,
          ]) : <View style={styles.mobileEmpty}><EmptyState icon={forVerificationOnly || reconciliationFilter === 'unreconciled' ? 'checkmark-circle-outline' : 'receipt-outline'} title={forVerificationOnly || reconciliationFilter === 'unreconciled' ? 'All caught up' : 'Nothing here yet'} body={forVerificationOnly ? 'No transactions need verification in this view.' : reconciliationFilter === 'unreconciled' ? 'Every transaction in this view is reconciled.' : 'Try another filter, or add a transaction.'} /></View>}
        </ScrollView>
      </>}
      {!desktop && <MobileTransactionActions visible={actionsOpen} matchingCount={unreconciledMatching.length} onClose={() => setActionsOpen(false)} onReconcile={() => { setActionsOpen(false); setReconcileOpen(true); }} />}
      <ConfirmActionDialog visible={reconcileOpen} title={`Reconcile ${unreconciledMatching.length} transactions?`} message="This marks every matching transaction as reconciled for all of its linked accounts. Undoing a confirmed reconciliation later requires confirmation." confirmLabel="Mark reconciled" confirmVariant="primary" onClose={() => setReconcileOpen(false)} onConfirm={async () => { await setTransactionsReconciled(unreconciledMatching.map((item) => item.id), true); }} />
      <ConfirmActionDialog visible={Boolean(unreconcileTransactionId)} title="Undo reconciliation?" message="This transaction is already reconciled across its linked accounts. Marking it unreconciled means those account records need to be checked again." confirmLabel="Mark unreconciled" onClose={() => setUnreconcileTransactionId(null)} onConfirm={async () => { if (!unreconcileTransactionId) return; await setTransactionsReconciled([unreconcileTransactionId], false); }} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  wideContent: { maxWidth: 1240, gap: spacing.xl },
  filtersPanel: { gap: spacing.md },
  searchToolbar: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  filterGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.md },
  filterCell: { flexGrow: 1, flexShrink: 1, minWidth: 0 },
  desktopFilterCell: { flexBasis: '23%' },
  mobileFilterCell: { flexBasis: '46%' },
  resetCell: { justifyContent: 'flex-end', alignItems: 'flex-start' },
  mobileFilters: { paddingHorizontal: spacing.xl, paddingTop: spacing.sm, paddingBottom: spacing.lg },
  totalSummary: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: spacing.md, padding: spacing.md, borderRadius: radii.md, backgroundColor: colors.mintWash },
  totalCopy: { gap: spacing.xs },
  totalAmounts: { flexShrink: 1, gap: spacing.xs },
  totalAmount: { color: colors.mintDeep, textAlign: 'right', fontVariant: ['tabular-nums'] },
  mobileContent: { flex: 1, gap: 0, backgroundColor: colors.white },
  toolbarButton: { width: 44, height: 44, borderRadius: radii.md, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.white, alignItems: 'center', justifyContent: 'center' },
  mobileError: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs, borderRadius: radii.sm, backgroundColor: colors.dangerWash, paddingHorizontal: spacing.md, paddingVertical: spacing.sm },
  mobileList: { flex: 1, marginHorizontal: -spacing.xl, backgroundColor: colors.white },
  mobileListContent: { paddingBottom: 112 },
  mobileStickyDate: { paddingTop: spacing.sm, paddingHorizontal: spacing.xl, backgroundColor: colors.softWhite, zIndex: 2 },
  mobileRows: { paddingHorizontal: spacing.xl, backgroundColor: colors.white },
  mobileSeparator: { height: 1, marginLeft: 46, backgroundColor: colors.border },
  mobileEmpty: { backgroundColor: colors.white },
  search: { flex: 1, minWidth: 0, minHeight: 44, borderRadius: radii.md, backgroundColor: colors.white, borderWidth: 1, borderColor: colors.border, flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingHorizontal: spacing.lg },
  input: { flex: 1, minWidth: 0, minHeight: 42, fontFamily: typography.regular, fontSize: 15, color: colors.ink },
  list: { paddingHorizontal: spacing.lg },
  separator: { height: 1, backgroundColor: colors.border, marginLeft: 56 },
  desktopSeparator: { marginLeft: 0 },
  tableHeader: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, minHeight: 44, borderBottomWidth: 1, borderBottomColor: colors.border },
  typeHeader: { width: 52, textAlign: 'center', color: colors.slate },
  accountHeader: { flex: 0.9, minWidth: 100, color: colors.slate },
  receiverHeader: { flex: 1.1, minWidth: 120, color: colors.slate },
  categoryHeader: { width: '14%', minWidth: 100, color: colors.slate },
  notesHeader: { width: '15%', minWidth: 110, color: colors.slate },
  creatorHeader: { width: '10%', minWidth: 88, color: colors.slate },
  amountHeader: { minWidth: 92, textAlign: 'right', color: colors.slate },
  statusHeader: { width: 38, textAlign: 'center', color: colors.slate },
  reconciliationActions: { alignItems: 'flex-end', gap: spacing.sm },
  reconciliationError: { color: colors.danger },
  actionOverlay: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(15, 23, 42, 0.28)' },
  actionSafe: { width: '100%' },
  actionSheet: { gap: spacing.md, paddingHorizontal: spacing.xl, paddingTop: spacing.sm, paddingBottom: spacing.md, borderTopLeftRadius: 24, borderTopRightRadius: 24, backgroundColor: colors.white },
  actionHandle: { width: 38, height: 4, alignSelf: 'center', borderRadius: 2, backgroundColor: colors.borderStrong },
  actionHeading: { minHeight: 42, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  actionRow: { minHeight: 62, flexDirection: 'row', alignItems: 'center', gap: spacing.md, borderRadius: radii.md, backgroundColor: colors.surface, paddingHorizontal: spacing.md },
  actionDisabled: { opacity: 0.48 },
  actionIcon: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.mintWash },
  actionCopy: { flex: 1, gap: 2 },
  muted: { color: colors.slate },
  pressed: { opacity: 0.72 },
});
