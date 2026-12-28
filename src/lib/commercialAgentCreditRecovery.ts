import type { AgentCreditTransfer } from './commercialAgentWallets';

const PREFIX = 'boulio.commercial.agent-credit.v1';

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function key(accountId: string, agentId: string): string {
  return `${PREFIX}:${accountId}:${agentId}`;
}

export function readPendingAgentCredit(
  accountId: string,
  agentId: string,
): AgentCreditTransfer | null {
  const raw = globalThis.localStorage.getItem(key(accountId, agentId));

  if (raw === null) return null;

  const value = JSON.parse(raw);

  if (
    !value ||
    value.accountId !== accountId ||
    value.agentId !== agentId ||
    typeof value.operationId !== 'string' ||
    !UUID.test(value.operationId) ||
    !['allocate', 'reclaim'].includes(value.direction) ||
    !Number.isSafeInteger(value.amountCents) ||
    value.amountCents <= 0
  ) {
    throw new Error('INVALID_PENDING_AGENT_CREDIT');
  }

  return value as AgentCreditTransfer;
}

export function savePendingAgentCredit(
  transfer: AgentCreditTransfer,
): void {
  const existing = readPendingAgentCredit(
    transfer.accountId,
    transfer.agentId,
  );

  if (
    existing &&
    (
      existing.operationId !== transfer.operationId ||
      existing.direction !== transfer.direction ||
      existing.amountCents !== transfer.amountCents
    )
  ) {
    throw new Error('PENDING_AGENT_CREDIT_CONFLICT');
  }

  globalThis.localStorage.setItem(
    key(transfer.accountId, transfer.agentId),
    JSON.stringify(transfer),
  );
}

export function clearPendingAgentCredit(
  transfer: AgentCreditTransfer,
): void {
  const existing = readPendingAgentCredit(
    transfer.accountId,
    transfer.agentId,
  );

  if (existing?.operationId === transfer.operationId) {
    globalThis.localStorage.removeItem(
      key(transfer.accountId, transfer.agentId),
    );
  }
}
