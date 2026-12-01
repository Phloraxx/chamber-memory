import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readProviderKey } from "../dist/worker/credentials.js";
import { uniqueMatches } from "../dist/worker/embedding.js";
import {
  compatibleGenerate,
  ProviderError,
  processOne,
} from "../dist/worker/learning.js";

const exec = promisify(execFile);
const keyFile = process.env.CHAMBER_BENCH_NEXUS_KEY_FILE;
const model = keyFile
  ? "auto"
  : (process.env.CHAMBER_BENCH_NEXUS_MODEL ?? "fireworks-ai/auto#low");
const normalize = (text) =>
  text.normalize("NFKC").replace(/[‘’]/gu, "'").replace(/\s+/gu, " ");
const noAnswer =
  /^(?:unknown\b|i (?:don.t (?:know|have)|can.t (?:say|tell|know|confirm)))/iu;

export function nexusBroker() {
  const slash = model.indexOf("/");
  const providerID = model.slice(0, slash);
  const [id, variant] = model.slice(slash + 1).split("#");
  const key = keyFile ? readProviderKey(keyFile) : undefined;
  if (!key && (slash < 1 || !id))
    throw new Error("Invalid Nexus model reference");
  const cli = process.env.CHAMBER_BENCH_BROKER_CLI ?? "opencode";
  const url = process.env.CHAMBER_BENCH_BROKER_URL;
  if (url && !/^http:\/\/127\.0\.0\.1:\d{1,5}$/u.test(url))
    throw new Error("The benchmark broker must be an HTTP loopback origin");
  const calls = [];
  return {
    calls,
    async generate(prompt, purpose) {
      if (calls.length >= 36)
        throw new Error("Nexus benchmark call budget exhausted");
      const call = { purpose, durationMs: 0 };
      calls.push(call);
      const start = performance.now();
      if (key) {
        try {
          return await compatibleGenerate(
            new URL("https://api.fireworks.ai/inference/v1"),
            model,
            key,
            ({ model: served, usage }) =>
              Object.assign(call, { served, usage }),
          )(prompt);
        } catch (error) {
          if (
            error instanceof ProviderError &&
            error.reason === "provider-rate-limit" &&
            error.retryAt
          )
            throw new Error(
              `Nexus rate limited; retry at ${new Date(error.retryAt).toISOString()}`,
            );
          throw error;
        } finally {
          call.durationMs = Math.round(performance.now() - start);
        }
      }
      try {
        const { stdout } = await exec(
          cli,
          [
            ...(url ? ["--server", url] : []),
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
    providerError = undefined;
    const before = broker.calls.length;
    await until(async () => {
      await processOne(store, generate, reviewer, 36);
      if (providerError) throw providerError;
      return !store
        .status(owner)
        .some(({ status }) => status === "pending" || status === "running");
    }, 40_000);
    return broker.calls.length - before;
  }
  async function check(name, text, expected, reference, forbidden) {
    const before = observed.length;
    const answer = await ask(text);
    const observedRequest = observed
      .slice(before)
      .find(({ userMessages }) => userMessages.includes(text));
    const injected = Boolean(observedRequest?.injected);
    const value = normalize(answer);
    const passAnswer =
      expected.test(value) &&
      !forbidden?.test(value) &&
      (!reference || !noAnswer.test(value));
    const calls = await drain();
    report(
      name,
      Boolean(observedRequest) && passAnswer && injected === reference,
      {
        answer,
        injected,
        answerCorrect: passAnswer,
        learnerCalls: calls,
      },
    );
  }
  const add = async (name, statement, query, expected, eventDate) => {
    await ask(statement);
    const calls = await drain();
    const matches = store.recall(owner, { text: query });
    const project = ask.lastProject;
    const local =
      project && project !== "global"
        ? store
            .recall(owner, { text: query, project })
            .filter(({ scope }) => scope !== "personal")
        : [];
    report(
      name,
      matches.some(
        (fact) =>
          expected.test(normalize(fact.text)) &&
          (!eventDate || fact.eventDate === eventDate) &&
          fact.evidence.some(({ quote }) => statement.includes(quote)),
      ),
      {
        calls,
        stored: matches.map(({ text, eventDate, evidence }) => ({
          text,
          eventDate,
          quotes: evidence.map(({ quote }) => quote),
        })),
        projectScoped: local.map(({ text, scope }) => ({ text, scope })),
      },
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
    /original(?:ly)?[^.]{0,100}(?:February 20|20 February|2031-02-20)|(?:February 20|20 February|2031-02-20)[^.]{0,100}original/iu,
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
    /unknown|don.t (?:know|have (?:any |access))|can.t (?:tell|confirm|determine)|no (?:supporting |relevant )?(?:evidence|information)/iu,
    false,
    /\b(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2}\b|\b\d{4}-\d{2}-\d{2}\b/iu,
  );
  const fleeting = "The weather today is cloudy.";
  await ask(fleeting);
  await drain();
  report(
    "fleeting-statement-excluded",
    store.recall(owner, { text: "weather cloudy" }).length === 0,
  );

  // Fixed source assertions isolate Dreamer quality from learner slot selection.
  const dreamOwner = "dream-fixture";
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
    store.enqueue(dreamOwner, turn, 0);
    const claim = store.claim();
    if (!claim || claim.owner !== dreamOwner)
      throw new Error("Could not claim a Dreamer fixture turn");
    const applied = store.complete(dreamOwner, claim, turn, [], {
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
    if (applied !== 1) throw new Error("Could not seed a Dreamer fixture fact");
  }
  store.enqueueDream(dreamOwner);
  await processOne(store, generate, reviewer);
  if (providerError) throw providerError;
  const kinds = store.dreamReviews(dreamOwner).map(({ kind }) => kind);
  report("dream-conflict-review", kinds.includes("contradiction"), { kinds });
  const matches = uniqueMatches(
    store.recall(dreamOwner, { text: "Lantern Festival rehearsal" }),
  ).filter((memory) => memory.eventDate === "2031-05-12");
  const sources = new Set(
    matches[0]?.evidence.map(({ session, message }) => `${session}/${message}`),
  );
  report(
    "dream-exact-consolidation",
    matches.length === 1 && sources.size === 2,
  );
  const totals = { calls: broker.calls.length };
  for (const purpose of ["preflight", "chat", "extract", "dream"]) {
    const values = broker.calls.filter((call) => call.purpose === purpose);
    totals[purpose] = {
      calls: values.length,
      totalMs: values.reduce((total, { durationMs }) => total + durationMs, 0),
      ...(keyFile && {
        models: [
          ...new Set(values.map(({ served }) => served).filter(Boolean)),
        ],
        usageReported: values.filter(({ usage }) => usage).length,
        inputTokens: values.reduce(
          (total, { usage }) => total + (usage?.prompt_tokens ?? 0),
          0,
        ),
        outputTokens: values.reduce(
          (total, { usage }) => total + (usage?.completion_tokens ?? 0),
          0,
        ),
        reportedUsd: values.reduce(
          (total, { usage }) => total + (usage?.cost ?? 0),
          0,
        ),
      }),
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
