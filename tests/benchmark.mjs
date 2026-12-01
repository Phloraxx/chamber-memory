// Synthetic retrieval benchmark; optional third argument points to verified local embedding assets.
import assert from "node:assert/strict";
import { MemoryStore } from "../dist/core/store.js";
import { hybridRecall, loadEmbedder } from "../dist/worker/embedding.js";

const size = Number(process.argv[2] ?? 10000);
if (!Number.isInteger(size) || size < 10 || size > 30000)
  throw new Error("Row count must be 10–30000");
const store = new MemoryStore(":memory:");
const owner = "benchmark";
const time = "2026-01-02T00:00:00.000Z";
const topics = [
  [
    "astronomy.exam",
    "My astronomy exam is scheduled for 2031-02-20.",
    "event",
    "When is my astronomy exam?",
  ],
  [
    "lute.teacher",
    "My lute teacher is Mira.",
    "personal",
    "Who is my lute teacher?",
  ],
  [
    "orchids.collection",
    "I grow brassavola orchids.",
    "personal",
    "Which orchids do I grow?",
  ],
  [
    "linear.proofs",
    "I prefer concise linear algebra proofs.",
    "preference",
    "What linear algebra proofs do I prefer?",
  ],
  [
    "raku.kiln",
    "My raku kiln is in the north workshop.",
    "personal",
    "Where is my raku kiln?",
  ],
  [
    "indigo.study",
    "My indigo dyeing seminar is scheduled for 2031-06-02.",
    "event",
    "When is my indigo dyeing seminar?",
  ],
  [
    "neptune.desktop",
    "Project Neptune uses SQLite for its desktop database.",
    "decision",
    "Neptune desktop database",
    "neptune",
  ],
  [
    "quasar.occultations",
    "Project Quasar logs stellar occultations locally.",
    "project",
    "Quasar stellar occultations",
    "quasar",
  ],
  [
    "cello.practice",
    "I practice cello each Friday.",
    "personal",
    "When do I practice cello?",
  ],
  [
    "olivine.dissertation",
    "My olivine dissertation defense is scheduled for 2031-09-09.",
    "event",
    "When is my olivine dissertation defense?",
  ],
];
function learn(i, [key, text, category, _query, project]) {
  const input = {
    source: "synthetic",
    session: `session-${i}`,
    message: `message-${i}`,
    project,
    time,
    text,
  };
  assert.equal(store.enqueue(owner, input, 0), true);
  const claim = store.claim();
  assert.ok(claim);
  assert.equal(
    store.complete(owner, claim, input, [], {
      operations: [
        {
          action: "add",
          key,
          text,
          quote: text,
          scope: project ? "project" : "personal",
          category,
          eventDate:
            category === "event"
              ? text.match(/\d{4}-\d{2}-\d{2}/u)?.[0]
              : undefined,
        },
      ],
    }),
    1,
  );
}
const startSeed = performance.now();
for (let n = 0; n < size; n++) {
  learn(
    n,
    topics[n] ?? [
      `synthetic.spare-${n}`,
      `Synthetic reference ${n} concerns warehouse labels.`,
      "personal",
    ],
  );
}
const seedMs = performance.now() - startSeed;
const cases = topics.map(([key, _text, _category, text, project]) => ({
  key,
  text,
  project,
}));
const unsupported = [
  { text: "When is my robotics exam?" },
  { text: "What is my xylophone teacher's name?" },
  { text: "Project Neptune desktop database", project: "quasar" },
  { text: "Quasar stellar occultations", project: "neptune" },
  { text: "Write me a story about flying." },
];
const acquire = (value) => store.recall(owner, { ...value, limit: 5 });
const queries = cases
  .map(({ text, project }) => ({ text, project }))
  .concat(unsupported);
const timings = [];
let hits = 0;
cases.forEach(({ key, ...value }, i) => {
  if (
    acquire(value).some(
      (fact) =>
        fact.key === key && fact.evidence[0]?.message === `message-${i}`,
    )
  )
    hits++;
});
const abstained = unsupported.filter(
  (value) => acquire(value).length === 0,
).length;
for (let repeat = 0; repeat < 20; repeat++) {
  for (const input of queries) {
    const start = performance.now();
    acquire(input);
    timings.push(performance.now() - start);
  }
}
timings.sort((a, b) => a - b);
const p95 = timings[Math.ceil(timings.length * 0.95) - 1];
console.log(
  JSON.stringify({
    size,
    seedMs,
    recallAt5: `${hits}/${cases.length}`,
    abstained: `${abstained}/${unsupported.length}`,
    warmP95Ms: p95,
    queries: timings.length,
  }),
);
assert.ok(hits / cases.length >= 0.9);
assert.equal(abstained, unsupported.length);
assert.ok(p95 < 250);
if (process.argv[3]) {
  const start = performance.now();
  const embed = await loadEmbedder(process.argv[3]);
  const coldMs = performance.now() - start;
  const dense = hybridRecall(store, embed);
  for (const _topic of topics) await dense.indexOne();
  const paraphrase = { text: "When does my astronomy assessment take place?" };
  const startQuery = performance.now();
  const matches = await dense.recall(owner, paraphrase);
  assert.equal(matches[0]?.key, "astronomy.exam");
  assert.deepEqual(
    await dense.recall(owner, {
      text: "When does my robotics assessment take place?",
    }),
    [],
  );
  console.log(
    JSON.stringify({
      indexedRealVectors: topics.length,
      coldMs,
      lexicalParaphraseHits: acquire(paraphrase).length,
      hybridParaphraseHits: matches.length,
      twoQueryMs: performance.now() - startQuery,
    }),
  );
}
store.close();
