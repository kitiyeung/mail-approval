# ADR 0002: A writing graph-batch call always asks

Status: accepted. Changes one point of [ADR 0001](0001-profiles.md).

## Context

ADR 0001 put writing `graph-batch` calls in the removal gate, which `removal: false` turns off. A batch can carry any
Microsoft Graph request, `POST /me/sendMail` among them, so with removal off a batch could send mail with no card.
ClawHub's scan of 0.1.0 found this.

## Decision

In `ms365-softeria`, a `graph-batch` call asks unless every request in it is a GET, whatever `removal` says. The
removal gate keeps deletes, moves to Deleted Items, and rules that forward, redirect or delete.

## Consequences

- An owner who turns removal off still sees a card for every writing batch.
- Released in 0.1.1.
