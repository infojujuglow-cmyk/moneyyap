import { router } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Screen } from '@/components/Screen';
import { AppText, Button, Chip, Surface } from '@/components/ui';
import { useFinance } from '@/context/FinanceContext';
import { useAuth } from '@/context/AuthContext';
import { supabase } from '@/lib/supabase';
import { listAgentConnections, revokeAgentConnection, updateAgentConnection, type AgentConnection } from '@/services/agent-imports';
import { colors, spacing } from '@/theme';

export default function AiAgentsScreen() {
  const { session } = useAuth();
  const { workspaceId, spaces, accounts } = useFinance();
  const [connections, setConnections] = useState<AgentConnection[]>([]);
  const [grants, setGrants] = useState<{ client: { id: string; name: string } }[]>([]);
  const [grantId, setGrantId] = useState<string | null>(null);
  const [newSpaceIds, setNewSpaceIds] = useState<string[]>([]);
  const [newAccountIds, setNewAccountIds] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    if (!workspaceId) return;
    try {
      setConnections(await listAgentConnections(workspaceId));
      const { data } = await supabase?.auth.oauth.listGrants() ?? { data: null };
      setGrants(data ?? []); setError('');
    }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not load connections'); }
  }, [workspaceId]);
  useEffect(() => { const timer = setTimeout(() => { void load(); }, 0); return () => clearTimeout(timer); }, [load]);
  async function update(id: string, changes: Parameters<typeof updateAgentConnection>[1]) {
    setBusy(true);
    try { await updateAgentConnection(id, changes); await load(); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not update connection'); }
    finally { setBusy(false); }
  }
  async function revoke(connection: AgentConnection) {
    setBusy(true);
    try { await revokeAgentConnection(connection); await load(); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not revoke agent'); }
    finally { setBusy(false); }
  }
  async function addWorkspaceAccess() {
    const grant = grants.find((g) => g.client.id === grantId);
    if (!grant || !supabase || !session || !workspaceId || !newSpaceIds.length || !newAccountIds.length) {
      setError('Choose an agent, Space, and account first.'); return;
    }
    setBusy(true);
    try {
      const proposal = {
        user_id: session.user.id, oauth_client_id: grant.client.id, client_name: grant.client.name.slice(0, 120),
        workspace_id: workspaceId, allowed_space_ids: newSpaceIds, allowed_account_ids: newAccountIds,
        scopes: ['context:read', 'transactions:write'], mode: 'review_all', status: 'active',
      };
      const existing = connections.find((c) => c.oauth_client_id === grant.client.id);
      const { error: issue } = existing
        ? await supabase.from('agent_connections').update({ allowed_space_ids: newSpaceIds, allowed_account_ids: newAccountIds, scopes: proposal.scopes, mode: proposal.mode, status: proposal.status }).eq('id', existing.id)
        : await supabase.from('agent_connections').insert(proposal);
      if (issue) throw issue;
      setGrantId(null); setNewSpaceIds([]); setNewAccountIds([]); await load();
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not authorize workspace'); }
    finally { setBusy(false); }
  }
  return <Screen title="AI agents" subtitle="Control what connected assistants can read and propose" right={<Button label="Transaction Inbox" variant="secondary" onPress={() => router.push('/agent-inbox' as never)} />}>
    {error ? <AppText style={styles.error}>{error}</AppText> : null}
    {connections.length === 0 ? <Surface style={styles.card}><AppText variant="h3">No connected agents</AppText><AppText style={styles.muted}>An agent can request access through MoneyYap’s MCP endpoint. You’ll choose its accounts and Spaces on the consent screen.</AppText></Surface> : null}
    {grants.filter((g) => !connections.some((c) => c.oauth_client_id === g.client.id && c.status !== 'revoked')).length ? <Surface style={styles.card}>
      <AppText variant="h3">Add this workspace to an authorized agent</AppText><AppText style={styles.muted}>Choose an existing OAuth grant, then select the Spaces and accounts it can access here. New access starts in Review all mode.</AppText>
      <View style={styles.chips}>{grants.filter((g) => !connections.some((c) => c.oauth_client_id === g.client.id && c.status !== 'revoked')).map((g) => <Chip key={g.client.id} label={g.client.name} selected={grantId === g.client.id} onPress={() => setGrantId(g.client.id)} />)}</View>
      {grantId ? <><AppText variant="bodyMedium">Spaces</AppText><View style={styles.chips}>{spaces.filter((s) => !s.isArchived).map((s) => <Chip key={s.id} label={s.name} selected={newSpaceIds.includes(s.id)} onPress={() => setNewSpaceIds((old) => old.includes(s.id) ? old.filter((x) => x !== s.id) : [...old, s.id])} />)}</View>
        <AppText variant="bodyMedium">Accounts</AppText><View style={styles.chips}>{accounts.filter((a) => a.isActive).map((a) => <Chip key={a.id} label={a.name} selected={newAccountIds.includes(a.id)} onPress={() => setNewAccountIds((old) => old.includes(a.id) ? old.filter((x) => x !== a.id) : [...old, a.id])} />)}</View>
        <Button label="Allow this workspace" disabled={busy || !newSpaceIds.length || !newAccountIds.length} onPress={() => void addWorkspaceAccess()} /></> : null}
    </Surface> : null}
    {connections.map((item) => <Surface key={item.id} style={styles.card}>
      <View style={styles.row}><AppText variant="h3">{item.client_name}</AppText><AppText style={styles.muted}>{item.status}</AppText></View>
      <AppText variant="caption" style={styles.muted}>Spaces: {item.allowed_space_ids.map((id) => spaces.find((s) => s.id === id)?.name || id).join(', ')}</AppText>
      <AppText variant="caption" style={styles.muted}>Accounts: {item.allowed_account_ids.map((id) => accounts.find((a) => a.id === id)?.name || id).join(', ')}</AppText>
      <AppText variant="caption" style={styles.muted}>Scopes: {item.scopes.join(', ')} · Last activity: {item.last_activity_at ? new Date(item.last_activity_at).toLocaleString() : 'None'}</AppText>
      <AppText variant="bodyMedium">Allowed Spaces</AppText><View style={styles.chips}>{spaces.filter((s) => !s.isArchived).map((s) => <Chip key={s.id} label={s.name} selected={item.allowed_space_ids.includes(s.id)} onPress={() => { const next = item.allowed_space_ids.includes(s.id) ? item.allowed_space_ids.filter((x) => x !== s.id) : [...item.allowed_space_ids, s.id]; if (next.length) void update(item.id, { allowed_space_ids: next }); }} />)}</View>
      <AppText variant="bodyMedium">Allowed accounts</AppText><View style={styles.chips}>{accounts.filter((a) => a.isActive).map((a) => <Chip key={a.id} label={a.name} selected={item.allowed_account_ids.includes(a.id)} onPress={() => { const next = item.allowed_account_ids.includes(a.id) ? item.allowed_account_ids.filter((x) => x !== a.id) : [...item.allowed_account_ids, a.id]; if (next.length) void update(item.id, { allowed_account_ids: next }); }} />)}</View>
      <AppText variant="bodyMedium">Permissions</AppText><View style={styles.chips}><Chip label="Read only" selected={!item.scopes.includes('transactions:write')} onPress={() => void update(item.id, { scopes: ['context:read'], mode: 'read_only' })} /><Chip label="May propose" selected={item.scopes.includes('transactions:write')} onPress={() => void update(item.id, { scopes: ['context:read', 'transactions:write'], mode: 'review_all' })} /></View>
      <AppText variant="bodyMedium">Recording mode</AppText><View style={styles.chips}>
        <Chip label="Review all" selected={item.mode === 'review_all'} onPress={() => void update(item.id, { mode: 'review_all' })} />
        <Chip label="Auto eligible" selected={item.mode === 'auto_eligible'} onPress={() => void update(item.id, { mode: 'auto_eligible' })} />
        <Chip label="Read only" selected={item.mode === 'read_only'} onPress={() => void update(item.id, { mode: 'read_only' })} />
      </View>
      <View style={styles.chips}>{item.status === 'active' ? <Button label="Pause" variant="secondary" disabled={busy} onPress={() => void update(item.id, { status: 'paused' })} /> : item.status === 'paused' ? <Button label="Resume" variant="secondary" disabled={busy} onPress={() => void update(item.id, { status: 'active' })} /> : null}
        {item.status !== 'revoked' ? <Button label="Revoke" variant="danger" disabled={busy} onPress={() => void revoke(item)} /> : null}</View>
    </Surface>)}
  </Screen>;
}
const styles = StyleSheet.create({ card: { padding: spacing.lg, gap: spacing.sm }, muted: { color: colors.slate }, error: { color: colors.danger }, row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: spacing.sm }, chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm } });
