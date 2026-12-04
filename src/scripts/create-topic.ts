import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { TopicCreateTransaction } from "@hiero-ledger/sdk";
import { TOPIC_FILE } from "../lib/constants";
import { loadOperator } from "../lib/env";
import { createTestnetClient } from "../lib/hedera";

type TopicRecord = {
  topicId: string;
  network: "testnet";
  hashscan: string;
};

function hashscanTopicUrl(topicId: string): string {
  return `https://hashscan.io/testnet/topic/${topicId}`;
}

async function readExisting(): Promise<TopicRecord | undefined> {
  try {
    const raw = await readFile(TOPIC_FILE, "utf8");
    return JSON.parse(raw) as TopicRecord;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") {
      return undefined;
    }
    throw error;
  }
}

async function main() {
  const force = process.argv.includes("--force");
  const existing = await readExisting();

  if (existing?.topicId && !force) {
    console.log(`Topic already saved at ${TOPIC_FILE}: ${existing.topicId}`);
    console.log(`HashScan: ${existing.hashscan ?? hashscanTopicUrl(existing.topicId)}`);
    console.log("Run again with --force to create a new topic.");
    return;
  }

  const { operatorId, operatorKey } = loadOperator();
  const client = createTestnetClient(operatorId, operatorKey);

  try {
    const tx = await new TopicCreateTransaction()
      .setTopicMemo("Moven certificates")
      .execute(client);
    const receipt = await tx.getReceipt(client);
    const topicId = receipt.topicId?.toString();

    if (!topicId) {
      throw new Error("Topic was created but no topic ID was returned.");
    }

    const record: TopicRecord = {
      topicId,
      network: "testnet",
      hashscan: hashscanTopicUrl(topicId),
    };

    await mkdir(dirname(TOPIC_FILE), { recursive: true });
    await writeFile(TOPIC_FILE, `${JSON.stringify(record, null, 2)}\n`);

    console.log(`Created HCS topic: ${topicId}`);
    console.log(`Saved to ${TOPIC_FILE}`);
    console.log(`HashScan: ${record.hashscan}`);
    console.log("You can also set HCS_TOPIC_ID in .env to this value.");
  } finally {
    client.close();
  }
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : "Failed to create the topic.";
  console.error(message);
  process.exit(1);
});
