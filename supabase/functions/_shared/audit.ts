// One way for every server function to write the audit trail: through v2.audit_write, which takes
// who did it by id and looks the login up itself, so an entry cannot name a login that does not
// match. A failed write is logged, never silent, and handed back for callers that must act on it.
// deno-lint-ignore no-explicit-any
type Rpc = { rpc: (fn: string, args: Record<string, unknown>) => any };

export async function writeAudit(
  v2: Rpc,
  actorId: string,
  action: string,
  entity: string,
  ref: string,
  detail: Record<string, unknown>,
) {
  const { error } = await v2.rpc('audit_write', {
    p_actor: actorId,
    p_action: action,
    p_entity: entity,
    p_ref: ref,
    p_detail: detail,
  });
  if (error) console.error('audit entry not written', action, ref, error.message);
  return { error };
}
