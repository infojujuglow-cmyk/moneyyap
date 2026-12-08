import { router } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Platform, Pressable, StyleSheet, TextInput, View } from 'react-native';
import { Screen } from '@/components/Screen';
import { AppText, Button, Chip, Surface } from '@/components/ui';
import { useFinance } from '@/context/FinanceContext';
import { approveAgentImport, failAgentImport, listAgentImports, rejectAgentImport, submitAgentImport, type AgentImport } from '@/services/agent-imports';
import { colors, spacing } from '@/theme';

type Edit = { type: AgentImport['type']; source_kind: AgentImport['source_kind']; amount: string; currency: string; merchant: string; transaction_date: string; notes: string; settlement_status: AgentImport['settlement_status']; space_id: string; account_from_id: string | null; account_to_id: string | null; category_id: string | null };
const editOf = (i: AgentImport): Edit => ({ type: i.type, source_kind: i.source_kind, amount: String(i.amount), currency: i.currency, merchant: i.merchant ?? '', transaction_date: i.transaction_date, notes: i.notes ?? '', settlement_status: i.settlement_status, space_id: i.space_id, account_from_id: i.account_from_id, account_to_id: i.account_to_id, category_id: i.category_id });

export default function AgentInboxScreen() {
  const { workspaceId, spaces, accounts, categories, refreshFinance } = useFinance();
  const [items, setItems] = useState<AgentImport[]>([]);
  const [status, setStatus] = useState<'pending' | 'all'>('pending');
  const [selected, setSelected] = useState<string | null>(null);
  const [edit, setEdit] = useState<Edit | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [batch, setBatch] = useState('');
  const reload = useCallback(async () => {
    if (!workspaceId) return;
    try { setItems(await listAgentImports(workspaceId)); setError(''); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not load imports'); }
  }, [workspaceId]);
  useEffect(() => { const timer = setTimeout(() => { void reload(); }, 0); return () => clearTimeout(timer); }, [reload]);
  const visible = useMemo(() => status === 'all' ? items : items.filter((i) => i.status === 'pending' || i.status === 'duplicate'), [items, status]);
  const choose = (item: AgentImport) => { setSelected(item.id === selected ? null : item.id); setEdit(editOf(item)); };
  async function approve(item: AgentImport, changes: Record<string, unknown> = {}) {
    setBusy(true);
    try { await approveAgentImport(item.id, changes); await reload(); await refreshFinance(); setSelected(null); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not record transaction'); }
    finally { setBusy(false); }
  }
  async function reject(item: AgentImport) {
    setBusy(true);
    try { await rejectAgentImport(item.id); await reload(); setSelected(null); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not reject import'); }
    finally { setBusy(false); }
  }
  async function markFailed(item: AgentImport) {
    setBusy(true);
    try { await failAgentImport(item.id, 'Payment failed or did not settle'); await reload(); setSelected(null); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not mark import failed'); }
    finally { setBusy(false); }
  }
  async function bulkApprove() {
    const pending = items.filter((i) => i.status === 'pending');
    setBusy(true);
    let failed = 0;
    for (const item of pending) { try { await approveAgentImport(item.id); } catch { failed++; } }
    await reload(); await refreshFinance();
    setBusy(false); setError(failed ? `${failed} items need individual review.` : '');
  }
  async function importBatch() {
    setBusy(true);
    try {
      const parsed: unknown = JSON.parse(batch);
      if (!Array.isArray(parsed) || parsed.length < 1 || parsed.length > 20) throw new Error('Paste a JSON array of 1–20 transactions.');
      for (const item of parsed) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('Each entry must be an object.');
        await submitAgentImport({ ...item, workspace_id: workspaceId });
      }
      setBatch(''); await reload();
    } catch (e) { setError(e instanceof Error ? e.message : 'Import failed'); }
    finally { setBusy(false); }
  }
  return <Screen title="Transaction Inbox" subtitle="Review external proposals before they affect balances" right={<Button label="AI agents" variant="secondary" onPress={() => router.push('/ai-agents' as never)} />}>
    <View style={styles.tabs}><Chip label={`To review (${items.filter((i) => i.status === 'pending' || i.status === 'duplicate').length})`} selected={status === 'pending'} onPress={() => setStatus('pending')} /><Chip label="All history" selected={status === 'all'} onPress={() => setStatus('all')} /><Button label="Refresh" variant="ghost" onPress={() => void reload()} /></View>
    {error ? <AppText style={styles.error}>{error}</AppText> : null}
    {status === 'pending' && visible.length > 1 ? <Button label="Approve all pending" variant="secondary" disabled={busy} onPress={() => void bulkApprove()} /> : null}
    {visible.length === 0 ? <Surface style={styles.card}><AppText variant="h3">Nothing to review</AppText><AppText style={styles.muted}>Imported transactions will appear here.</AppText></Surface> : null}
    {visible.map((item) => <Surface key={item.id} style={styles.card}>
      <Pressable onPress={() => choose(item)} style={styles.row}>
        <View style={styles.grow}><AppText variant="bodyMedium">{item.merchant || item.source_provider}</AppText><AppText variant="caption" style={styles.muted}>{(item.source_kind === 'standard' ? item.type : item.source_kind).replaceAll('_', ' ')} · {item.source_provider} · {new Date(item.transaction_date).toLocaleString()}</AppText><AppText variant="caption" style={styles.muted}>{item.status.toUpperCase()} · {item.reference_number || item.source_message_id || 'No reference'}</AppText></View>
        <AppText variant="bodyMedium">{item.currency} {Number(item.amount).toLocaleString(undefined, { minimumFractionDigits: 2 })}</AppText>
      </Pressable>
      <AppText variant="caption" style={styles.muted}>Imported {new Date(item.imported_at).toLocaleString()} · {item.connection_id ? `Agent ${item.connection_id.slice(0, 8)}` : 'Web batch import'}{item.confidence !== null ? ` · ${Math.round(item.confidence * 100)}% confidence` : ''}</AppText>
      {item.review_reason ? <AppText variant="caption" style={styles.muted}>{item.review_reason}</AppText> : null}
      {item.id === selected && (item.status === 'pending' || item.status === 'duplicate') && edit ? <View style={styles.editor}>
        <AppText variant="bodyMedium">Review and edit</AppText>
        <AppText variant="caption" style={styles.muted}>Payment status · confirm from your statement before recording</AppText><View style={styles.tabs}>{(['unknown','pending','failed','settled'] as const).map((s) => <Chip key={s} label={s} selected={edit.settlement_status === s} onPress={() => setEdit({ ...edit, settlement_status: s })} />)}</View>
        <AppText variant="caption" style={styles.muted}>Source kind</AppText><View style={styles.tabs}>{(['standard','card_purchase','cash_withdrawal','bank_charge'] as const).map((kind) => <Chip key={kind} label={kind.replaceAll('_', ' ')} selected={edit.source_kind === kind} onPress={() => setEdit({ ...edit, source_kind: kind })} />)}</View>
        <View style={styles.tabs}>{(['expense', 'income', 'transfer', 'credit_card_payment', 'refund'] as const).map((type) => <Chip key={type} label={type.replaceAll('_', ' ')} selected={edit.type === type} onPress={() => setEdit({ ...edit, type, category_id: null, account_from_id: type === 'income' || type === 'refund' ? null : edit.account_from_id, account_to_id: type === 'expense' ? null : edit.account_to_id })} />)}</View>
        <View style={styles.fields}><Field label="Amount" value={edit.amount} onChange={(amount) => setEdit({ ...edit, amount })} /><Field label="Currency" value={edit.currency} onChange={(currency) => setEdit({ ...edit, currency: currency.toUpperCase() })} /><Field label="Merchant / counterparty" value={edit.merchant} onChange={(merchant) => setEdit({ ...edit, merchant })} /><Field label="Date and time (ISO)" value={edit.transaction_date} onChange={(transaction_date) => setEdit({ ...edit, transaction_date })} /><Field label="Notes" value={edit.notes} onChange={(notes) => setEdit({ ...edit, notes })} /></View>
        <AppText variant="caption" style={styles.muted}>Space</AppText><View style={styles.tabs}>{spaces.filter((s) => !s.isArchived).map((s) => <Chip key={s.id} label={s.name} selected={edit.space_id === s.id} onPress={() => setEdit({ ...edit, space_id: s.id, category_id: null })} />)}</View>
        {edit.type !== 'income' && edit.type !== 'refund' ? <><AppText variant="caption" style={styles.muted}>From account</AppText><View style={styles.tabs}>{accounts.filter((a) => a.isActive).map((a) => <Chip key={a.id} label={a.name} selected={edit.account_from_id === a.id} onPress={() => setEdit({ ...edit, account_from_id: a.id })} />)}</View></> : null}
        {edit.type !== 'expense' ? <><AppText variant="caption" style={styles.muted}>To account</AppText><View style={styles.tabs}>{accounts.filter((a) => a.isActive && (edit.type !== 'credit_card_payment' || a.type === 'credit_card')).map((a) => <Chip key={a.id} label={a.name} selected={edit.account_to_id === a.id} onPress={() => setEdit({ ...edit, account_to_id: a.id })} />)}</View></> : null}
        {edit.type === 'expense' || edit.type === 'income' || edit.type === 'refund' ? <><AppText variant="caption" style={styles.muted}>Category</AppText><View style={styles.tabs}>{categories.filter((c) => !c.isArchived && c.spaceId === edit.space_id && c.type === (edit.type === 'income' ? 'income' : 'expense')).map((c) => <Chip key={c.id} label={c.name} selected={edit.category_id === c.id} onPress={() => setEdit({ ...edit, category_id: c.id })} />)}</View></> : null}
        <View style={styles.actions}><Button label={item.status === 'duplicate' ? 'Record anyway' : 'Record transaction'} disabled={busy} onPress={() => void approve(item, { ...edit, amount: Number(edit.amount) })} /><Button label="Reject" variant="danger" disabled={busy} onPress={() => void reject(item)} /><Button label="Mark failed" variant="secondary" disabled={busy} onPress={() => void markFailed(item)} /></View>
      </View> : null}
      {item.id === selected && item.status === 'recorded' && item.transaction_id ? <Button label="Open transaction" variant="ghost" onPress={() => router.push(`/transaction/${item.transaction_id}` as never)} /> : null}
    </Surface>)}
    {Platform.OS === 'web' ? <Surface style={styles.card}><AppText variant="h3">Batch import fallback</AppText><AppText style={styles.muted}>Paste a JSON array of up to 20 proposals. Each item needs a unique request_key, source_provider, space_id, type, amount, currency, transaction_date, and account ID. Every item uses the same review queue.</AppText><TextInput multiline value={batch} onChangeText={setBatch} placeholder='[{"request_key":"...","source_provider":"..."}]' style={[styles.input, styles.batch]} /><Button label="Import for review" disabled={busy || !batch.trim()} onPress={() => void importBatch()} /></Surface> : null}
  </Screen>;
}

function Field({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  return <View style={styles.field}><AppText variant="caption" style={styles.muted}>{label}</AppText><TextInput value={value} onChangeText={onChange} style={styles.input} /></View>;
}
const styles = StyleSheet.create({
  tabs: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, alignItems: 'center' },
  card: { padding: spacing.lg, gap: spacing.sm }, row: { flexDirection: 'row', gap: spacing.md, alignItems: 'center' }, grow: { flex: 1 },
  muted: { color: colors.slate }, error: { color: colors.danger }, editor: { gap: spacing.md, borderTopWidth: 1, borderTopColor: colors.border, paddingTop: spacing.md },
  fields: { gap: spacing.sm }, field: { gap: 4 }, input: { borderWidth: 1, borderColor: colors.borderStrong, borderRadius: 12, padding: spacing.sm, color: colors.ink, backgroundColor: colors.white },
  batch: { minHeight: 130, textAlignVertical: 'top' }, actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
});
