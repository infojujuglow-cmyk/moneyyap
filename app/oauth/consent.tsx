import { useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { Screen } from '@/components/Screen';
import { AppText, Button, Chip, Surface } from '@/components/ui';
import { useAuth } from '@/context/AuthContext';
import { useFinance } from '@/context/FinanceContext';
import { supabase } from '@/lib/supabase';
import { colors, spacing } from '@/theme';

type Details = { authorization_id: string; client: { id: string; name: string; uri: string }; scope: string; redirect_uri: string };
export default function OAuthConsentScreen() {
  const params = useLocalSearchParams<{ authorization_id?: string }>();
  const authorizationId = typeof params.authorization_id === 'string' ? params.authorization_id : '';
  const { session } = useAuth();
  const { workspaceId, availableWorkspaces, switchWorkspace, spaces, accounts } = useFinance();
  const [details, setDetails] = useState<Details | null>(null);
  const [spaceIds, setSpaceIds] = useState<string[]>([]);
  const [accountIds, setAccountIds] = useState<string[]>([]);
  const [canWrite, setCanWrite] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (Platform.OS !== 'web' || !supabase || !authorizationId || !session) return;
    let active = true;
    supabase.auth.oauth.getAuthorizationDetails(authorizationId).then(({ data, error: issue }) => {
      if (!active) return;
      if (issue) { setError(issue.message); return; }
      if (data && 'redirect_url' in data) { window.location.assign(data.redirect_url); return; }
      if (data && 'authorization_id' in data) setDetails(data);
    });
    return () => { active = false; };
  }, [authorizationId, session]);
  async function decide(approve: boolean) {
    if (Platform.OS !== 'web' || !supabase || !details || !session || !workspaceId) return;
    setBusy(true); setError('');
    try {
      if (approve) {
        if (!spaceIds.length || !accountIds.length) throw new Error('Choose at least one Space and account.');
        const proposed = {
          user_id: session.user.id, oauth_client_id: details.client.id,
          client_name: details.client.name.slice(0, 120), workspace_id: workspaceId,
          allowed_space_ids: spaceIds, allowed_account_ids: accountIds,
          scopes: canWrite ? ['context:read', 'transactions:write'] : ['context:read'],
          mode: canWrite ? 'review_all' : 'read_only', status: 'active',
        } as const;
        const { data: existing, error: readError } = await supabase.from('agent_connections').select('id')
          .eq('user_id', session.user.id).eq('oauth_client_id', details.client.id).eq('workspace_id', workspaceId).maybeSingle();
        if (readError) throw readError;
        const { error: saveError } = existing
          ? await supabase.from('agent_connections').update({ client_name: proposed.client_name, allowed_space_ids: spaceIds, allowed_account_ids: accountIds, scopes: [...proposed.scopes], mode: proposed.mode, status: proposed.status }).eq('id', existing.id)
          : await supabase.from('agent_connections').insert({ ...proposed, scopes: [...proposed.scopes] });
        if (saveError) throw saveError;
      }
      const { data, error: consentError } = approve
        ? await supabase.auth.oauth.approveAuthorization(details.authorization_id, { skipBrowserRedirect: true })
        : await supabase.auth.oauth.denyAuthorization(details.authorization_id, { skipBrowserRedirect: true });
      if (consentError) throw consentError;
      if (data?.redirect_url) window.location.assign(data.redirect_url);
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not complete authorization'); }
    finally { setBusy(false); }
  }
  if (Platform.OS !== 'web') return <Screen title="AI agent authorization"><AppText>Open this approval link in your browser.</AppText></Screen>;
  return <Screen title="Connect an AI agent" subtitle="Choose exactly what this assistant may access">
    <Surface style={styles.card}>
      <AppText variant="h3">{details?.client.name || 'Loading authorization…'}</AppText>
      {details ? <><AppText style={styles.muted}>Requested OAuth scopes: {details.scope}</AppText><AppText style={styles.muted}>Redirect: {details.redirect_uri}</AppText></> : null}
      {error ? <AppText style={styles.error}>{error}</AppText> : null}
      <AppText variant="bodyMedium">Workspace</AppText><View style={styles.chips}>{availableWorkspaces.map((w) => <Chip key={w.id} label={w.name} selected={workspaceId === w.id} onPress={() => { setSpaceIds([]); setAccountIds([]); void switchWorkspace(w.id); }} />)}</View>
      <AppText variant="bodyMedium">Allowed Spaces</AppText><View style={styles.chips}>{spaces.filter((s) => !s.isArchived).map((s) => <Chip key={s.id} label={s.name} selected={spaceIds.includes(s.id)} onPress={() => setSpaceIds((old) => old.includes(s.id) ? old.filter((x) => x !== s.id) : [...old, s.id])} />)}</View>
      <AppText variant="bodyMedium">Allowed accounts</AppText><View style={styles.chips}>{accounts.filter((a) => a.isActive).map((a) => <Chip key={a.id} label={a.name} selected={accountIds.includes(a.id)} onPress={() => setAccountIds((old) => old.includes(a.id) ? old.filter((x) => x !== a.id) : [...old, a.id])} />)}</View>
      <AppText variant="bodyMedium">Permissions</AppText><View style={styles.chips}><Chip label="Read context only" selected={!canWrite} onPress={() => setCanWrite(false)} /><Chip label="Propose transactions" selected={canWrite} onPress={() => setCanWrite(true)} /></View>
      <AppText style={styles.muted}>New proposals wait in Transaction Inbox. Automatic recording can be enabled later in AI agent settings.</AppText>
      <View style={styles.actions}><Button label="Allow access" disabled={busy || !details} onPress={() => void decide(true)} /><Button label="Deny" variant="secondary" disabled={busy || !details} onPress={() => void decide(false)} /></View>
    </Surface>
  </Screen>;
}
const styles = StyleSheet.create({ card: { padding: spacing.xl, gap: spacing.md, maxWidth: 680 }, chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }, actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }, muted: { color: colors.slate }, error: { color: colors.danger } });
