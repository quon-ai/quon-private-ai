# QUON browser extension

Redacts personal data in what you type and attach on claude.ai and chatgpt.com
before it reaches the site. Detection runs on your own QUON server; the
extension has none of its own.

It replaces the site's message box with a QUON box. A message is sent to your
server's `/scrub`, the names, addresses and numbers found in it are replaced
with placeholders such as `[PERSON_1]`, and only the redacted text is put into
the site's own editor and sent. In the answer, the placeholders are shown with
the original values again, on your screen only.

## What you need

- A QUON server with connect tokens on: `API_TOKENS_ENABLED=true`, see
  [Browser extension (connect tokens)](../docs/self-hosting.md#browser-extension-connect-tokens).
- Name detection on that server: `GLINER_ENABLED=true`. Without it the
  extension still redacts what the server's patterns find (e-mail addresses,
  IBANs, phone numbers), shows every message for review before it is sent, and
  does not accept documents.
- A connect key, created in QUON under Settings -> Detection -> Browser
  extension. The key can call `/scrub` and nothing else.
- A Chromium browser (Chrome, Brave, Edge). Manifest V3.

## Build and install

The extension bundles the app's redaction code from `../src`, so both folders
need their packages:

```bash
npm ci                    # in the repository root
cd extension && npm ci
npm run build             # writes extension/dist
```

Open `chrome://extensions`, turn on developer mode, choose "Load unpacked" and
pick `extension/dist`. The options page opens: enter your server's address
(`https://quon.example.org/api`, or `http://localhost:8000` for a local
backend) and the connect key. The browser asks once for permission to reach
that address.

## Using it

- **Messages.** Type in the QUON box and press Enter. "Prüfen" / "Review"
  shows the redacted text first; there you can release a value or redact more
  by selecting it.
- **Documents.** PDF, DOCX, CSV/TSV and text files are read in the browser,
  redacted, and attached as a Markdown copy under a neutral name. The original
  file never reaches the site. A document is attached only when name detection
  was complete for it; otherwise its card says why and offers to try again.
- **Per type.** The options page has a checkbox per entity type, like QUON's
  own settings. **Amounts and dates are not redacted by default**, so that a
  question about a contract or an invoice stays answerable; a labelled date of
  birth is reduced to its year. Tick both to redact them.
- **Per site.** The toolbar button switches QUON off for one site, after a
  confirmation, for 30 minutes or until you switch it back on. Off means no
  QUON code runs there and what you write goes out as typed; the toolbar
  badge shows it.

## What it does and does not guarantee

- **Fail closed.** If the server is unreachable, not ready, or rejects the
  key, nothing is sent and the draft stays in the box. If name detection is
  off, still loading, or was skipped for a text, a message is shown for review
  instead of being sent, and a document is not attached.
- **What the guards cover.** While a site is on, its requests are blocked by a
  network rule unless the tab is guarded. Typing into the site's own editor, or
  into any other multi-line editor on the page, is redirected to the QUON box.
  So is text pasted or dropped from outside, wherever on the page it lands,
  and every file that comes in through a file input, a paste or a drop. This
  holds inside shadow roots too. A file picker on an input that is not part of
  the page is not opened.
- **What they do not cover.** Single-line fields such as search or "rename
  chat": what you type or paste there goes to the site as typed. A file input
  that the page listens on before it opens the picker and then takes out of
  the page, and file inputs of a frame the page creates itself, can still
  hand the page a file. Text that
  reaches the site's editor by a path no guard can cancel (dictation, an input
  method, another extension) is removed again, and the tab stops sending until
  you resume in the QUON bar, but the site's scripts may have seen it in
  between. The guards are built for a site that changes its markup, not for
  one that works against the extension.
- **The site's page is not ours.** The selectors for each site live in
  `src/content/sites/` and are checked by hand against the live page. When a
  site changes its composer, the QUON box may not appear or a send may fail;
  it then fails closed, and the selector contract needs an update.
- **Detection is your server's.** What is found depends on its configuration;
  see [detection evaluation](../docs/detection-evaluation.md).
- **Placeholders stay local.** The mapping from placeholder to value is kept
  in the extension's own storage per conversation and deleted after the
  retention period set in the options (90 days by default); that of a draft
  that was never sent after one day.

## Tests

```bash
npm run typecheck
npm test                  # unit tests
npm run e2e               # Chromium with the built extension, local copies of
                          # both sites and a mock server
npm run e2e:real          # the same against a real quon-scrubber-service
GLINER_ENABLED=0 npm run e2e:real   # a server without name detection
```

The end-to-end tests cannot run against the live sites: they need a login and
block automated browsers. `tests/fixtures/` holds a local page per site that
copies the parts of the markup and behaviour the extension depends on.
`scripts/probe-backend.sh` starts a local server and builds a variant that is
already connected to it, for trying the extension on the live sites by hand
with synthetic text.

## Licence

The repository's licence applies: see [LICENSE](../LICENSE).
