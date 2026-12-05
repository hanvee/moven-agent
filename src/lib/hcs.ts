import { TopicId, TopicMessageSubmitTransaction, type Client } from "@hiero-ledger/sdk";
import { appendFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { PENDING_CERTS_FILE } from "./constants";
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

export type CertificateFailure = {
  topicId: string;
  error: string;
  savedTo: string;
};

export type CertificateOutcome = CertificateSubmitResult | CertificateFailure;

export function certificateFailed(outcome: CertificateOutcome): outcome is CertificateFailure {
  return "error" in outcome;
}

/**
 * Post a certificate without ever throwing. The SDK already retries safely inside one
 * submit. Retrying here could post the same certificate twice, so a failure is saved to
 * a local file instead and the probe still returns its report.
 */
export async function submitCertificateSafe(
  client: Client,
  topicId: string,
  certificate: unknown,
  deps: {
    submit?: typeof submitCertificate;
    file?: string;
  } = {},
): Promise<CertificateOutcome> {
  const submit = deps.submit ?? submitCertificate;
  const file = deps.file ?? PENDING_CERTS_FILE;
  try {
    return await submit(client, topicId, certificate);
  } catch (error) {
    const detail = error instanceof Error ? error.message : "The certificate could not be posted.";
    try {
      await mkdir(dirname(file), { recursive: true });
      await appendFile(
        file,
        `${JSON.stringify({ savedAt: new Date().toISOString(), topicId, error: detail, certificate })}\n`,
      );
    } catch {
      // The report is still returned even if the local copy cannot be saved.
    }
    return {
      topicId,
      error: `${detail}. The certificate may not be on the topic. A copy was saved locally.`,
      savedTo: file,
    };
  }
}
