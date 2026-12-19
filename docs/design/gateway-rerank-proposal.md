# Proposal: a `/v1/rerank` route in the Gateway

Status: proposal only. Nothing in `cail-model-api` has changed. BUILD-PLAN-4 phase 4, item 2.

## Why the Notebook would use it

Chat retrieval fuses an int8 vector scan and FTS5 BM25 by reciprocal rank and keeps the top 12
(`worker/src/store/NotebookStore.ts`, `search`). Phase 4 item 1 now indexes each passage with its
source title and section heading. That is the first half of Anthropic's contextual-retrieval result.
The second half is a cross-encoder reranker over the fused list, which their measurements credit with
most of the remaining gain (top-20 retrieval failures down 49% with context, 67% with a reranker).

The Gateway catalog has no reranker today, so the Notebook cannot try one without a Gateway route.

## The route

`POST /v1/rerank`, authenticated and billed like `/v1/embeddings`. The person's allowance pays.

Request (the shape Cohere, Jina and vLLM use):

```json
{ "model": "bge-reranker-base", "query": "…", "documents": ["…", "…"], "top_n": 12 }
```

Response:

```json
{ "results": [{ "index": 3, "relevance_score": 0.91 }, …], "usage": { "prompt_tokens": 5120 } }
```

Implementation notes for `cail-model-api`:

- Forward to Workers AI `@cf/baai/bge-reranker-base` (`{ query, contexts: [{ text }], top_k }`) and map
  its result back. The Workers AI price is $0.0031 per million input tokens. Reranking 40 passages
  of about 250 tokens costs about $0.00003.
- Limits: at most 64 documents, each truncated to 2,000 characters, query at most 1,000 characters.
  The model's own token limit is not published. Measure it before setting these limits.
- A catalog row: `{ id: "bge-reranker-base", capabilities: ["rerank"], tier: "advanced" }`. The
  Notebook finds the model in the catalog and does not hard-code it.
- Usage is recorded under the caller's credential, the same as embeddings. Request text is never logged.
- Errors use the same envelope and codes as `/v1/embeddings` (`quota_exceeded`, `invalid_request`,
  `upstream_unavailable`).

## How the Notebook would use it

Behind a variable `RERANK_MODEL`, unset by default:

1. `search` returns the fused top 40 rather than 12.
2. One `/v1/rerank` call orders them, and the top 12 continue as today.
3. If the call fails or times out (deadline 2 seconds), the fused order is used. Quota errors stop
   the turn, as embeddings do.

Two reranks per turn at most (the first search and one planned search), so a turn costs at most
about $0.0001 more.

## The gate

The reranker is turned on only if the harness (`npm run eval:all`) shows all three of these:

- key-passage recall at 12 rises on the English public set;
- it rises on the stress set;
- it does not fall on the Spanish set. `bge-reranker-base` is an English and Chinese model, and no
  multilingual reranker on Workers AI has been checked.

If it fails, the variable stays unset and the result goes in `docs/eval/`. Study aids and the planner
do not depend on it.

## Open questions for the Gateway owners

- Whether to expose the Workers AI model directly or put it behind the same provider abstraction as
  chat models, so a multilingual reranker can be swapped in later.
- Whether rerank calls count against the same allowance line as embeddings, or get their own.
