# 0011. Sharing via a Cloudflare Workers adapter

Status: accepted
Date: 2026-12-20

## Context and problem

Reviewers without the tool need to open a round and vote. The free tier should suffice. Cloudflare Pages upload is undocumented, and Vercel Hobby keeps only 3 deployments per project (Sept 2026).

## Considered options

- Cloudflare Workers static assets (documented upload API), Vercel as second adapter.
- Netlify (credits).
- A tunnel.

## Decision outcome

A Cloudflare Workers static-assets adapter, one Worker per user. Shares live under `/s/<128-bit token>/`; share metadata and votes in D1; prototypes on a separate hostname from the vote API. Vercel is the second adapter. The deploy token is stored in the OS keychain via `@napi-rs/keyring`, with a 0600-file fallback.

## Consequences

- Shares are static prototype HTML/CSS only, never app data; links are unguessable and expire.
- Shared snapshot has vote buttons and comments, no login, no tweak panel.
- Two adapters to maintain.

Source: D11 in [architecture.md](../architecture.md).
