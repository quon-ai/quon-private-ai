# Extension latency ledger

Time from pressing Enter (or attaching a file) until the fixture provider has
received the redacted copy. Real `quon-scrubber-service`, synthetic German text,
unique per run (no cache), median of 3. Measured with `scripts/e2e-real.sh`
(`tests/real/latency.spec.ts`). Append a row block per measurement; never edit old ones.

## 2026-12-14 — Apple M5, 10 cores, local backend, finance profile

| case | GLiNER off | GLiNER on |
| --- | ---: | ---: |
| typed, 400 characters | 109 ms | 479 ms |
| typed, 2,000 characters | 214 ms | 1,637 ms |
| typed, 8,000 characters | 527 ms | 3,491 ms |
| 3-page PDF, 90 table rows (extract + redact + attach) | 784 ms | 4,297 ms |

A small server is slower (QUON measured 1.0-1.2 s for 400 characters on
4 vCPU with GLiNER); expect the right column times 2-3 there. Before the
pre-scrub fix of the same day, a pre-scrub queued behind each send and the
8,000-character case took 8.9 s.

## 2026-12-14 (later) — same machine, after documents wait for the send

Documents are now redacted on arrival and attached when the message is sent,
so the PDF row measures extract + redact only (until the card is ready). GLiNER on.

| case | GLiNER on |
| --- | ---: |
| typed, 400 characters | 426 ms |
| typed, 2,000 characters | 1,318 ms |
| typed, 8,000 characters | 2,906 ms |
| 3-page PDF, 90 table rows (extract + redact) | 3,792 ms |
