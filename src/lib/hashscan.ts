export function hashscanAccountUrl(accountId: string): string {
  return `https://hashscan.io/testnet/account/${accountId}`;
}

export function hashscanTopicUrl(topicId: string, sequence?: string | number): string {
  const base = `https://hashscan.io/testnet/topic/${topicId}`;
  return sequence === undefined ? base : `${base}/${sequence}`;
}

export function hashscanTransactionUrl(transactionId: string): string {
  const path = transactionId.replace("@", "-").replace(/\.(\d+)$/, "-$1");
  return `https://hashscan.io/testnet/transaction/${path}`;
}
