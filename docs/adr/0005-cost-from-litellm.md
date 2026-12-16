# 0005. Compute cost at load time from the LiteLLM price list

- **Status:** Accepted
- **Date:** 2026-12-14

## Context

Users are mostly on subscription plans, so real cost isn't in the logs. API-equivalent cost is still the best way to compare usage. Prices change and new models appear often.

## Decision

Store only tokens. Compute cost when loading, using LiteLLM's public price JSON (cached 24 h) with a built-in table as fallback, and a family fallback (opus/sonnet/haiku/gpt) for unknown models, which the UI lists as estimated.

## Alternatives

- **Store cost**: Stale or inconsistent across machines when prices change.
- **Only a built-in table**: Out of date with every model release.

## Consequences

One network request to a public URL. Costs are consistent across machines. Cost is labeled "API-equivalent" in the UI.
