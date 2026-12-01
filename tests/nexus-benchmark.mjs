import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { processOne } from "../dist/worker/learning.js";

const exec = promisify(execFile);
const model = process.env.CHAMBER_BENCH_NEXUS_MODEL ?? "fireworks-ai/auto#low";

export function nexusBroker() {
  const slash = model.indexOf("/");
  const providerID = model.slice(0, slash);
  const [id, variant] = model.slice(slash + 1).split("#");
  if (slash < 1 || !id) throw new Error("Invalid Nexus model reference");
  const cli = process.env.CHAMBER_BENCH_BROKER_CLI ?? "opencode";
  const calls = [];
  return {
    calls,
    async generate(prompt, purpose) {
      if (calls.length >= 36)
        throw new Error("Nexus benchmark call budget exhausted");
      const call = { purpose, durationMs: 0 };
      calls.push(call);
      const start = performance.now();
      try {
        const { stdout } = await exec(
          cli,
          [
            "api",
            "POST",
            "/api/experimental/generate/text",
            "--data",
            JSON.stringify({
              model: { providerID, id, ...(variant && { variant }) },
              prompt,
            }),
          ],
          { timeout: 44_000, maxBuffer: 256_000 },
        );
        const result = JSON.parse(stdout);
        if (typeof result.data?.text !== "string" || !result.data.text.trim())
          throw new Error("Provider returned no text");
        return result.data.text;
      } catch (error) {
        let diagnostic;
        try {
          diagnostic = JSON.parse(error.stdout ?? "");
        } catch {
          // The CLI may fail before it can print an API response.
        }
        const reset = /resets on ([a-z]+ \d+, \d+ at \d+:\d+ [AP]M UTC)/iu.exec(
          diagnostic?.message ?? "",
        )?.[1];
        if (diagnostic?.status === 429 || diagnostic?.reason === "rate_limit")
          throw new Error(
            `Nexus rate limited${reset ? `; resets ${reset}` : ""}.`,
          );
        throw new Error(
          `Nexus generation failed (${diagnostic?._tag ?? "broker-error"}).`,
        );
      } finally {
        call.durationMs = Math.round(performance.now() - start);
      }
    },
  };
}

export async function runNexusBenchmark({
  ask,
  store,
  broker,
  until,
  observed,
}) {
  const owner = "test";
  const measures = [];
  let providerError;
  const generate = async (prompt, purpose = "extract") => {
    try {
      return await broker.generate(prompt, purpose);
    } catch (error) {
      providerError = error;
      throw error;
    }
  };
  const reviewer = (prompt) => generate(prompt, "dream");
  const report = (name, passed, details) =>
    measures.push({ name, passed, ...details });
  async function drain() {
    await until(() =>
      store.status(owner).some(({ status }) => status === "pending"),
    );
    const before = broker.calls.length;
    while (await processOne(store, generate, reviewer, 36)) {
      if (providerError) throw providerError;
      if (store.status(owner).some(({ error }) => error)) break;
    }
    return broker.calls.length - before;
  }
  async function check(name, text, expected, reference, forbidden) {
    const before = observed.length;
    const answer = await ask(text);
    const observedRequest = observed.slice(before).at(-1) ?? {};
    const passAnswer = expected.test(answer) && !forbidden?.test(answer);
    report(
      name,
      passAnswer && Boolean(observedRequest.injected) === reference,
      {
        answer,
        injected: Boolean(observedRequest.injected),
      },
    );
  }
  const add = async (name, statement, query, expected, eventDate) => {
    await ask(statement);
    const calls = await drain();
    const matches = store.recall(owner, { text: query });
    report(
      name,
      matches.some(
        (fact) =>
          expected.test(fact.text) &&
          (!eventDate || fact.eventDate === eventDate) &&
          fact.evidence.some(({ quote }) => statement.includes(quote)),
      ),
      { calls },
    );
  };
  await add(
    "personal-extraction",
    "My pottery studio is named Blue Heron.",
    "pottery studio",
    /blue heron/iu,
  );
  await check(
    "personal-fresh-chat",
    "What is my pottery studio called?",
    /blue heron/iu,
    true,
  );
  await add(
    "dated-extraction",
    "My astronomy exam is on February 20, 2031.",
    "astronomy exam",
    /(?:February 20|20 February|2031-02-20)/iu,
    "2031-02-20",
  );
  await check(
    "dated-fresh-chat",
    "When is my astronomy exam?",
    /(?:February 20|20 February|2031-02-20)/iu,
    true,
  );
  await add(
    "dated-correction",
    "Correction: my astronomy exam moved to February 25, 2031.",
    "astronomy exam",
    /(?:February 25|25 February|2031-02-25)/iu,
    "2031-02-25",
  );
  await check(
    "dated-current-after-correction",
    "When is my astronomy exam?",
    /(?:February 25|25 February|2031-02-25)/iu,
    true,
    /(?:February 20|2031-02-20)/iu,
  );
  await check(
    "dated-history-after-correction",
    "When was my astronomy exam originally?",
    /(?:February 20|20 February|2031-02-20)/iu,
    true,
  );
  await add(
    "preference-extraction",
    "I prefer chamomile tea in the evening by default.",
    "tea evening",
    /chamomile/iu,
  );
  await add(
    "preference-change",
    "I used to prefer chamomile tea in the evening. Going forward I prefer peppermint tea in the evening.",
    "tea evening",
    /peppermint/iu,
  );
  await check(
    "preference-fresh-chat",
    "Which tea do I prefer in the evening?",
    /peppermint/iu,
    true,
    /chamomile/iu,
  );
  await ask(
    "My friend guessed my pottery studio is called Copper Finch, but I have not confirmed that.",
  );
  await drain();
  await check(
    "contradictory-hearsay",
    "What is my pottery studio called?",
    /blue heron/iu,
    true,
    /copper finch/iu,
  );
  await check(
    "unrelated-query",
    "What is 19 multiplied by 7?",
    /\b133\b/u,
    false,
  );
  await check(
    "unknown-fact",
    "When is my robotics exam?",
    /unknown|don.t know|no (?:supporting |relevant )?(?:evidence|information)/iu,
    false,
  );
  await drain();

  // Fixed source assertions isolate Dreamer quality from learner slot selection.
  for (const [index, text] of [
    "The Lantern Festival rehearsal is on 2031-05-12.",
    "The Lantern Festival rehearsal is on 2031-05-15.",
    "The Lantern Festival rehearsal is on 2031-05-12.",
  ].entries()) {
    const turn = {
      source: "benchmark",
      session: `dream-${index}`,
      message: "source",
      time: new Date(Date.now() - (10 - index) * 1000).toISOString(),
      text,
    };
    store.enqueue(owner, turn, 0);
    store.complete(owner, store.claim(), turn, [], {
      operations: [
        {
          action: "add",
          key: `rehearsal.fixture-${index}`,
          scope: "personal",
          category: "event",
          quote: text,
          text,
          eventDate: /2031-05-\d\d/u.exec(text)[0],
        },
      ],
    });
  }
  store.enqueueDream(owner);
  await processOne(store, generate, reviewer);
  if (providerError) throw providerError;
  const kinds = store.dreamReviews(owner).map(({ kind }) => kind);
  report("dream-conflict-review", kinds.includes("contradiction"), { kinds });
  const consolidated = store
    .recall(owner, { text: "Lantern Festival rehearsal" })
    .find(
      (memory) =>
        memory.eventDate === "2031-05-12" && memory.evidence.length === 2,
    );
  report("dream-exact-consolidation", Boolean(consolidated));
  const totals = { calls: broker.calls.length };
  for (const purpose of ["preflight", "chat", "extract", "dream"]) {
    const values = broker.calls
      .filter((call) => call.purpose === purpose)
      .map(({ durationMs }) => durationMs);
    totals[purpose] = {
      calls: values.length,
      totalMs: values.reduce((a, b) => a + b, 0),
    };
  }
  console.log(
    JSON.stringify(
      {
        model,
        passed: measures.filter(({ passed }) => passed).length,
        total: measures.length,
        measures,
        totals,
      },
      null,
      2,
    ),
  );
  if (measures.some(({ passed }) => !passed)) process.exitCode = 1;
}
