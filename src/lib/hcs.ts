import { TopicId, TopicMessageSubmitTransaction, type Client } from "@hiero-ledger/sdk";
import { hashscanTopicUrl, hashscanTransactionUrl } from "./hashscan";

export type CertificateSubmitResult = {
  topicId: string;
  sequence: string;
  transactionId: string;
  hashscanTopic: string;
  hashscanTransaction: string;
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
  return {
    topicId,
    sequence,
    transactionId,
    hashscanTopic: hashscanTopicUrl(topicId, sequence),
    hashscanTransaction: hashscanTransactionUrl(transactionId),
  };
}
