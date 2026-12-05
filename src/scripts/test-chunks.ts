import { assembleTopicMessages, type MirrorTopicMessage } from "../lib/mirror";

function assert(condition: unknown, message: string): void {
  if (!condition) {
    throw new Error(message);
  }
}

function chunk(
  seq: number,
  number: number,
  total: number,
  text: string,
  start: string,
): MirrorTopicMessage {
  return {
    sequence_number: seq,
    consensus_timestamp: `${1000 + seq}.0`,
    message: Buffer.from(text, "utf8").toString("base64"),
    topic_id: "0.0.1",
    chunk_info: {
      number,
      total,
      initial_transaction_id: { account_id: "0.0.2", transaction_valid_start: start, nonce: 0 },
    },
  };
}

function main() {
  const single: MirrorTopicMessage = {
    sequence_number: 1,
    consensus_timestamp: "1.0",
    message: Buffer.from('{"type":"moven-probe-certificate","result":"pass"}', "utf8").toString("base64"),
    topic_id: "0.0.1",
    chunk_info: {
      number: 1,
      total: 1,
      initial_transaction_id: { account_id: "0.0.2", transaction_valid_start: "1.1", nonce: 0 },
    },
  };
  const payload = '{"type":"moven-probe-certificate","result":"pass","trustScore":7.8,"summary":"ok"}';
  const first = chunk(7, 1, 2, payload.slice(0, 40), "7.1");
  const second = chunk(8, 2, 2, payload.slice(40), "7.1");
  const incomplete = chunk(9, 1, 2, '{"type":"partial"', "9.1");

  const assembled = assembleTopicMessages([single, first, second, incomplete]);
  assert(assembled.length === 2, `expected 2 complete messages, got ${assembled.length}`);
  assert(assembled[0].sequence_number === 1, "single message kept");
  assert(assembled[1].sequence_number === 7, "assembled message uses the first chunk sequence");
  assert(assembled[1].consensus_timestamp === first.consensus_timestamp, "assembled message uses the first chunk timestamp");
  const text = Buffer.from(assembled[1].message, "base64").toString("utf8");
  assert(text === payload, text);
  console.log("CHUNKS_TEST_OK");
}

main();
