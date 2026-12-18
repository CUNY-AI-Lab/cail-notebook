# CAIL Notebook: agent instructions

## Commands

- Node 24.7+ (`cail-identity` 6 verifies ML-DSA with Web Crypto).
- `npm ci`, then `npm run check` before every push. It runs: both typechecks, `scripts/check-logging.sh`,
  `scripts/verify-release.mjs` (config), the Worker tests (Vitest in workerd), the client tests,
  the client build, and `wrangler deploy --dry-run`.
- Before pushing, scan the range you are pushing: `gitleaks detect --source . --redact --log-opts="<base>..HEAD"`.

## Rules

- Push to `main` is not a deploy. Releases are manual (the workflow's `workflow_dispatch` with an
  exact commit), then read back with `node scripts/verify-release.mjs --deployed`.
- No content in logs. Operational events go through `worker/src/logging.ts` (`@cuny-ai-lab/cail-log`)
  only; never put a question, source text, title, file name, web address, subject, token or provider
  body in an event. `route` is a template (`{id}`), `error_type` a code or a packed count slug.
- Only `worker/src/store/address.ts` turns a subject and notebook ID into a Durable Object stub. Every
  notebook route checks in D1 first that the caller owns the notebook or it is shared with them (by
  email handle or class, from Admission's `AdmissionSharing`, or a membership from an emailed
  invitation or an older link), then
  addresses the OWNER's object; anyone else gets a 404. If Admission is unreachable, shared access
  fails closed; owners are never affected. Owner-only routes
  (rename, delete, sharing) answer members 403. Conversations are scoped to their author inside the
  object. Never send a subject or a sharing handle to the browser: people are shown by the email the owner typed.
- The Gateway is reached only through `env.GATEWAY`; a global `fetch` to the tools host from this
  zone answers 404.
- `worker/src/store/schema.ts` migrations are append-only; `test/fixtures/schema-v1.json` freezes v1.
- Prompts live in `worker/src/prompts/`; changes show up as snapshot diffs in `test/prompts.test.ts`.
- Tests first for behaviour changes. Do not weaken the isolation suite (`test/isolation.test.ts`).
- Commit messages end with a `Co-Authored-By:` line naming the agent.
