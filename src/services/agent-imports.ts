import { supabase } from '@/lib/supabase';

export type AgentImport = {
  id: string; connection_id: string | null; workspace_id: string; space_id: string;
  source_provider: string; source_message_id: string | null; reference_number: string | null;
  merchant: string | null; transaction_date: string; amount: number; currency: string;
  settlement_status: 'settled' | 'pending' | 'failed' | 'unknown';
  type: 'expense' | 'income' | 'transfer' | 'credit_card_payment' | 'refund';
  source_kind: 'standard' | 'card_purchase' | 'cash_withdrawal' | 'bank_charge';
  account_from_id: string | null; account_to_id: string | null; category_id: string | null;
  confidence: number | null; review_reason: string | null; notes: string | null;
  status: 'pending' | 'recorded' | 'duplicate' | 'rejected' | 'failed';
  transaction_id: string | null; imported_at: string; decided_at: string | null;
};

export type AgentConnection = {
  id: string; client_name: string; oauth_client_id: string; workspace_id: string;
  allowed_space_ids: string[]; allowed_account_ids: string[]; scopes: string[];
  mode: 'review_all' | 'auto_eligible' | 'read_only';
  status: 'active' | 'paused' | 'revoked'; created_at: string; last_activity_at: string | null;
};

function api() { if (!supabase) throw new Error('Connect MoneyYap to Supabase first.'); return supabase; }
function value<T>(data: T, error: { message: string } | null): T { if (error) throw new Error(error.message); return data; }

export async function listAgentImports(workspaceId: string): Promise<AgentImport[]> {
  const { data, error } = await api().from('agent_imports').select('*').eq('workspace_id', workspaceId)
    .order('imported_at', { ascending: false }).limit(200);
  return value(data ?? [], error) as AgentImport[];
}
export async function listAgentConnections(workspaceId: string): Promise<AgentConnection[]> {
  const { data, error } = await api().from('agent_connections').select('*').eq('workspace_id', workspaceId)
    .order('created_at', { ascending: false });
  return value(data ?? [], error) as AgentConnection[];
}
export async function updateAgentConnection(id: string, changes: Partial<Pick<AgentConnection, 'status' | 'mode' | 'allowed_space_ids' | 'allowed_account_ids' | 'scopes'>>) {
  const { error } = await api().from('agent_connections').update(changes).eq('id', id);
  value(null, error);
}
export async function revokeAgentConnection(connection: AgentConnection) {
  await updateAgentConnection(connection.id, { status: 'revoked' });
  const { data, error } = await api().from('agent_connections').select('id').eq('oauth_client_id', connection.oauth_client_id).neq('status', 'revoked').limit(1);
  value(null, error);
  if (!data?.length) {
    const { error: revokeError } = await api().auth.oauth.revokeGrant({ clientId: connection.oauth_client_id });
    value(null, revokeError);
  }
}
export async function submitAgentImport(payload: Record<string, unknown>): Promise<AgentImport> {
  const { data, error } = await api().rpc('agent_submit_import', { p_connection_id: null, p_payload: payload });
  return value(data, error) as AgentImport;
}
export async function approveAgentImport(id: string, changes: Record<string, unknown> = {}): Promise<AgentImport> {
  const { data, error } = await api().rpc('agent_approve_import', { p_id: id, p_changes: changes });
  return value(data, error) as AgentImport;
}
export async function rejectAgentImport(id: string): Promise<AgentImport> {
  const { data, error } = await api().rpc('agent_reject_import', { p_id: id });
  return value(data, error) as AgentImport;
}
export async function failAgentImport(id: string, reason: string): Promise<AgentImport> {
  const { data, error } = await api().rpc('agent_fail_import', { p_id: id, p_reason: reason });
  return value(data, error) as AgentImport;
}
