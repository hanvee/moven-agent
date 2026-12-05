export function hashscanAccountUrl(accountId: string): string {
  return `https://hashscan.io/testnet/account/${accountId}`;
}

export function hashscanTopicUrl(topicId: string): string {
  return `https://hashscan.io/testnet/topic/${topicId}`;
}

/** HashScan shows an HCS message on the transaction page for its consensus timestamp. */
export function hashscanTransactionByTimestampUrl(consensusTimestamp: string): string {
  return `https://hashscan.io/testnet/transaction/${consensusTimestamp}`;
}

export function hashscanTransactionUrl(transactionId: string): string {
  const path = transactionId.replace("@", "-").replace(/\.(\d+)$/, "-$1");
  return `https://hashscan.io/testnet/transaction/${path}`;
}
