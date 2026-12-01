# Run Chamber Memory

Use Node 22 or later and the pinned pnpm. The worker is a separate process with a private SQLite directory. It binds only `127.0.0.1` (port 4771 by default). The OpenChamber extension expects that port. Keep production host settings unchanged until separately approved.

```bash
pnpm install --frozen-lockfile
pnpm build
pnpm check
pnpm test
```

## Worker and provider

Create a private configuration directory, and put worker variables in a `0600` environment file there. Use three different high-entropy base64url secrets (32+ characters); generate with `openssl rand -hex 32`. Pass each token only to the component that uses it.

| Variable | Purpose |
| --- | --- |
| `CHAMBER_MEMORY_TOKEN` | OpenCode host and approved OpenCode import. Required. |
| `CHAMBER_MEMORY_ADMIN_TOKEN` | Optional panel, corrections, forgetting, opt-out, dream controls, and legacy staging. |
| `CHAMBER_MEMORY_READ_TOKEN` | Optional MCP access to personal memory. |
| `CHAMBER_MEMORY_PROVIDER_KEY_FILE` | Optional private token file for the direct provider. File must be regular, nonsymlink and owned by the worker. Do not combine with `CHAMBER_MEMORY_PROVIDER_KEY`. |
| `CHAMBER_MEMORY_DB` | Defaults to `~/.local/state/chamber-memory/memory.db`; parent must be private. |
| `CHAMBER_MEMORY_OWNER` | Owner bound to the configured credentials, default `local`. Use one worker/store per owner when operating for multiple people. |
| `CHAMBER_MEMORY_MODEL` | Learner model ID; required and separate from the active chat selection. |
| `CHAMBER_MEMORY_DREAM_MODEL` | Optional consolidation model. Once at least two live facts exist, one bounded review becomes due daily at or after `CHAMBER_MEMORY_DREAM_HOUR_UTC` (default 03). |
| `CHAMBER_MEMORY_QUIET_MS` | Default 120000. Six pending new turns release the quiet-period delay. |
| `CHAMBER_MEMORY_DAILY_CALLS` | Maximum learner request attempts per UTC day, default 150. The dream job is capped separately. Waiting jobs resume after the UTC day rolls over. |

Choose exactly one model transport:

- **OpenCode broker:** `CHAMBER_MEMORY_OPENCODE_URL` is an explicitly authorized `http://127.0.0.1:PORT`. `CHAMBER_MEMORY_MODEL` uses `provider/model[#variant]`. Set `CHAMBER_MEMORY_OPENCODE_AUTHORIZATION` only when the operator has provisioned access (full Authorization header value). The model must resolve in OpenCode's **global** generation location. It does not use the current chat or open a helper session. The v2.3.2 fixture passed. A v2.4.3 custom provider failure is documented in [DECISIONS.md](DECISIONS.md).
- **Direct compatible provider:** `CHAMBER_MEMORY_PROVIDER_URL` is the approved HTTPS (or local loopback HTTP) base, including `/v1` if required. `CHAMBER_MEMORY_MODEL` is the provider's own model ID. Supply `CHAMBER_MEMORY_PROVIDER_KEY` only if needed. The worker sends no tools and disables redirects. It sends bounded eligible statements and candidate facts to this configured provider.

Start under an operator-managed supervisor or in the foreground:

```bash
node --env-file="$HOME/.config/chamber-memory/worker.env" dist/worker/main.js
```

`GET /health` checks the HTTP process; authenticated `GET /v1/status` reports queue outcomes, classified errors, counted model attempts today and `providerRetryAt` if the provider has paused the queue. It does not report provider dollars or tokens. A rate limit parks learning and dreaming until the provider's `Retry-After`/reset time (five minutes when unknown) without spending a job retry or the local daily allowance. Recall remains available. Other failures retry up to four attempts with backoff; terminal failures retain their eligible input for diagnosis but are not requeued automatically. Successful jobs retain receipts and evidence quotes rather than the original turn payload.

## OpenCode adapter

Build the checkout. Provision `$XDG_CONFIG_HOME/chamber-memory/opencode.json` (fallback `~/.config/chamber-memory/opencode.json`, file mode `0600`, owned by the server user) with exactly `{"token":"<host token>","url":"http://127.0.0.1:4771"}`. The `url` is optional. An explicitly supplied `CHAMBER_MEMORY_TOKEN` and `CHAMBER_MEMORY_URL` in the OpenCode process environment take precedence.

For an **approved isolated host**, add the absolute checkout as a native OpenCode V2 plugin:

```jsonc
{
  "plugins": [
    {
      "package": "/absolute/path/to/chamber-memory",
      "options": { "capture": true, "recall": false }
    }
  ]
}
```

`recall: false` permits shadow learning without competing context injection. `capture: false` disables automatic capture (the env overrides are `CHAMBER_MEMORY_CAPTURE=off` and `CHAMBER_MEMORY_RECALL=off`). Activate recall only in the approved test scope. The plugin inserts a bounded block of quoted evidence in the outgoing request only. No call to the extraction model blocks that request. The optional `chamber_memory_search` tool uses the same project and opt-out checks.

Capture handles marked, successfully answered root conversations. It scans the last 36 completed user inputs of up to 30 recently updated sessions per loaded location every two minutes and on load, plus live idle and successful-execution events. It will not retroactively ingest unmarked, edited or copied prompts; use the explicit import path for old sessions. Deleted live sources remove the matching evidence and unsupported facts; offline deletion reconciliation and host revert tracking are not implemented. Session opt-out stops new learning and recall in that session; use Forget to remove facts already learned. Token rotation invalidates the old admission signatures for catch-up, so let the worker catch up first and reload the plugin after rotation.

## OpenChamber and MCP

Follow [the extension install guide](../extension/README.md) for the native panel, status section, and separate private admin token file. The panel gets the current project ID through the host's approved OpenCode role, without access to the worker's database. Register the server plugin separately for shared/external OpenCode; the extension does not install a competing worker.

For a local client that supports **stdio**, run `node /absolute/path/to/chamber-memory/dist/mcp/main.js` with its read token and optional `CHAMBER_MEMORY_URL`. The worker also exposes **Streamable HTTP** at `/mcp` on the same loopback listener when a distinct read token is configured. HTTP accepts the read token only, and rejects browser Origin headers. Both transports expose `memory_search`, `memory_history` and `memory_status` with the same worker scope enforcement.

The installed gateway accepts upstream URLs, not stdio commands. Its disposable-image check is `node tests/mcp-smoke.mjs --gateway`. Do not register personal memory on the existing gateway until its authenticated client audience has been approved. See [ROLLOUT.md](ROLLOUT.md) for the network and maintenance gates.

## Offline embeddings (optional)

Download public assets from the pinned [Xenova/bge-small-en-v1.5 conversion](https://huggingface.co/Xenova/bge-small-en-v1.5/tree/ea104dacec62c0de699686887e3f920caeb4f3e3) into a local directory: `config.json`, `tokenizer.json`, `tokenizer_config.json`, `onnx/model_quantized.onnx`. Their SHA-256 values are in `src/worker/embedding.ts`. Set `CHAMBER_MEMORY_EMBEDDING_DIR` to that directory. The worker verifies checksums and disables remote model downloads. It indexes one missing vector per idle tick, so a large archive is not embedded on startup. If the model is unavailable, busy or past the recall budget, lexical recall remains available.

## Backup, restore and rollback

- With a private `0700` backup destination, use SQLite's online `.backup` command or an equivalent SQLite backup API. Do not copy just a running WAL database file. Backups contain private memory, including data forgotten after the backup.
- Restore into a **new private directory** while the Chamber Memory worker is stopped, test via the worker, then point `CHAMBER_MEMORY_DB` at the verified copy. Never overwrite the OpenCode, OpenChamber, Magic Context or Mnemosyne source stores.
- Disable the Chamber Memory plugin entry and extension, then stop only the Chamber Memory worker to roll back. Leave its data where it is until explicitly deleted. No change to Magic Context or source archives is needed.
