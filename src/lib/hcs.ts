import { TopicId, TopicMessageSubmitTransaction, type Client } from "@hiero-ledger/sdk";
import { hashscanTopicUrl, hashscanTransactionByTimestampUrl, hashscanTransactionUrl } from "./hashscan";

export type CertificateSubmitResult = {
  topicId: string;
  sequence: string;
  transactionId: string;
  consensusTimestamp?: string;
  hashscanTopic: string;
  hashscanTransaction: string;
  hashscanMessage: string;
};

export async function submitCertificate(
  client: Client,
  topicId: string,
  certificate: unknown,
): Promise<CertificateSubmitResult> {
  const response = await new TopicMessageSubmitTransaction()
    .setTopicId(TopicId.fromString(topicId))
    .setMessage(JSON.stringify(certificate))
    .execute(client);
  const receipt = await response.getReceipt(client);
  const sequence = receipt.topicSequenceNumber?.toString();
  if (!sequence) {
    throw new Error("The topic message was submitted but no sequence number was returned.");
  }

  const transactionId = response.transactionId.toString();
  let consensusTimestamp: string | undefined;
  try {
    const record = await response.getRecord(client);
    consensusTimestamp = record.consensusTimestamp?.toString() || undefined;
  } catch {
    // The transaction link still works if the record is delayed.
  }
  const hashscanMessage = consensusTimestamp
    ? hashscanTransactionByTimestampUrl(consensusTimestamp)
    : hashscanTransactionUrl(transactionId);
  return {
    topicId,
    sequence,
    transactionId,
    consensusTimestamp,
    hashscanTopic: hashscanTopicUrl(topicId),
    hashscanTransaction: hashscanMessage,
    hashscanMessage,
  };
}
