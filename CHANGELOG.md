# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed
- **File > Get Many** and **Folder > Get Many** with **Return All** now fail explicitly on
  repeated continuation cursors, cursor cycles, malformed list envelopes, or a missing
  `nextCursor` when `hasMore` is `true`, instead of looping or returning a partial list as
  complete. Empty pages with a fresh cursor still continue.

## [1.2.1] - 2026-12-01

The node and credential icons look cleaner in n8n's dark theme. The node's behaviour is unchanged.

### Changed
- The dark-theme icon has a much softer inner shadow (5% instead of 40%, half the blur),
  so the white logo no longer shows a grey rim around its edges.

## [1.2.0] - 2026-11-16

The Qontext API now requires a `mode` on hybrid and regex search, and both answer
passages or whole files with full file metadata. Without `mode` they answer 400, so
every **Search** node on 1.1.1 fails: By Regex since late October, By Meaning since
2026-11-11. This release sends `mode` and makes search work again.

**Update your expressions when you update the node.** 1.1.1 never received the new
response shape: the API sends it only to a request that carries `mode`, which 1.1.1
never sent. So the result changes below reach a workflow the moment it runs on this
version, and not before.

### Breaking
- Every search has a new **Return** field that sends `mode`:
  - `Files` (the default, and what a saved 1.1.1 workflow gets): one item per
    matching file with the whole file in `text`, as 1.1.1 returned. **Limit** counts
    files.
  - `Passages`: one item per matching passage, with the passage in `text`. A file
    with several matching passages yields several items, so a following node such
    as **File → Update Content** runs once per passage. **Limit** counts passages.
- **By Meaning** now ranks files by their best-matching passage, so the order can
  change.
- **By Regex** matches the pattern against passages, not lines, and anchors apply to
  passage boundaries. `matches` (with `line` and `text`) is gone. With Return =
  Files, `text` is the whole file instead of the matched lines.
- Every result carries `kind`: `"file"` (whole file in `text`) or `"passage"`.
- `file.fileId` is now `file.id`, and `file.url` is gone. An expression reading
  `{{ $json.file.fileId }}` finds nothing; read `{{ $json.file.id }}`.
- `file` now holds the same metadata **File → Get** returns: `name`, `parentId`,
  `parentPath`, `protected`, `lastChangeId`, `createdAt` and `updatedAt` besides
  `object`, `id` and `path`.
- By Meaning refuses a whitespace-only **Query** with 400 `invalid_request`.

These API changes apply whatever node version is installed:
- `folder_protected` is gone. Every protection refusal answers 409 `file_protected`,
  including a folder delete over a protected folder or file. An IF node or error
  branch testing `{{ $json.code }}` for `folder_protected` never matches again; test
  for `file_protected`.
- **Folder → Update** can now be refused with 409 `file_protected` when a move would
  take a file out from under a protected folder.
- **Folder → Delete** with Recursive can now be refused with 422 `too_many_edits` when
  the folder holds more files and folders than one delete accepts.

### Added
- **By Keyword** search: ranks by how well the wording matches, for names, codes and
  exact terms. Best match first.
- **By Semantic Similarity** search: ranks by meaning only, ignoring wording. Best
  match first.
- **Expand Query** on By Meaning (default on): turn it off to search only the query as
  written.

### Changed
- The README documents the protection refusal on folder delete and move, now always
  `file_protected` (`folder_protected` is gone), and `too_many_edits` (422) for a
  recursive folder delete over the deletion limit.

## [1.1.1] - 2026-10-21

The Qontext API now tells the matched file apart from the external records it came
from. Search results name the file in `file` and list those records in `sources`.

### Breaking
- Search results no longer carry `source`. An expression reading
  `{{ $json.source.path }}` or `{{ $json.source.fileId }}` finds nothing; read
  `{{ $json.file.path }}` or `{{ $json.file.fileId }}`. `file` has the same members and
  is present even when **Include Sources** is off.
- `sources` is new: with **Include Sources** on, an array of the external records the
  file came from, each with `integration`, `dataType` and `sourceId`. It is `[]` for a
  file written by hand.

These took effect when the API changed, whatever node version is installed.

### Changed
- **Include Sources** now says what it controls: the external records, not the file.
  The parameter and its default are unchanged.

## [1.1.0] - 2026-09-24

The Qontext API renamed three request members and adopted its change vocabulary: a
change is **accepted**, never landed or merged; two versions of one file are
**combined**; a change waiting for someone is **in review**, never blocked or pending.
This release sends the new names and uses the same words.

### Breaking
- **Update Content** answers a change in review with `"status": "in_review"`, not
  `"blocked"`. An IF node testing `{{ $json.status }}` for `blocked` never matches again;
  test for `in_review`, or branch on `{{ $json.object }}` as the README recommends — that
  did not change.
- Other output members were renamed by the API and reach your workflow unchanged, so
  an expression reading the old name finds nothing:
  - File: `folderPath` → `parentPath`. `parentId` is new on files, `parentPath` on folders.
  - Search sources: `type` → `object`.
  - Error codes: `pending_changes` → `changes_in_review`; `invalid_change_id` is folded
    into `invalid_id`.

These took effect when the API changed, whatever node version is installed.

### Changed
- The node sends the API's new request names: `parent_id` on **File > Get Many** by
  folder, `name` on **File > Create** in a folder, `parentId` on **File > Update > Move**.
  1.0.2 still works only through deprecated aliases the API will remove. The node's
  fields are unchanged, so saved workflows keep their values.
- Descriptions, notices and the output hint say accepted, combined, in review and live.

## [1.0.2] - 2026-09-14

Review feedback from n8n on 1.0.1. The node itself is unchanged.

### Fixed
- The codex file's `node` field is now the fully-qualified `@qontext/n8n-nodes-qontext.qontext`.
  It carried only the package name, so n8n had nothing tying the codex metadata — the
  categories and the documentation links — to the node whose `name` is `qontext`.

## [1.0.1] - 2026-09-10

Review feedback from n8n on 1.0.0. The node's parameters are unchanged apart from the
two Limit defaults.

### Changed
- **Search > By Meaning** and **Search > By Regex** now default **Limit** to 50, n8n's
  standard and the same default the Get Many operations already used. Workflows saved on
  1.0.0 keep the limit they stored.
- Every resource locator mode now carries `default: ''`. `node-param-default-missing`
  reads a mode as a node parameter and asks for a default; n8n ignores one here, and the
  locator's own default is unchanged, so this is a lint fix with no effect on the field.
  The community-package scan lints the source with inline configuration off, so the
  `eslint-disable` comments that used to stand in these builders did not reach it.

## [1.0.0] - 2026-09-10

The Qontext API was rebuilt. This release replaces the node's entire operation set to
match it.

### Removed (breaking)
- **Ingestion** resource. `POST /v1/ingestion/any`, `/v1/ingestion/unstructured` and
  `/v1/ingestion/website` no longer exist server-side, so all three operations returned
  404. Write files with **File > Create** instead.
- **Retrieval** resource. Superseded by **Search > By Meaning**, which searches the same
  content and returns the file each result came from.
- **Vault ID** from every operation. The workspace is now implicit in the API key and
  never appears in a request.

- **Existing API keys stop working.** Keys issued before this release were scoped to a
  vault, and vaults no longer exist. Every credential saved on 0.1.5 has to be replaced
  with a key issued by the current API — there is no upgrade path that keeps one.

- **Domain** from the credential, renamed to **Base URL** (`domain` → `baseUrl`). The
  property name is the storage key, so the old value is left behind; since the key has
  to be re-entered anyway, the Base URL is on screen at the same moment and can be set
  with it.

Workflows using the removed operations must be rebuilt. The node's internal version
stays at 1, so existing nodes pick up the new operation list on upgrade.

### Added
- **File** resource: Create, Get, Get Many, Update (rename / move / set protected),
  Update Content, Delete.
- **Folder** resource: Create, Get, Get Many, Update (rename or move), Delete.
- **Search** resource: By Meaning (hybrid) and By Regex (RE2 line matching).
- Every file and folder ID field is now a resource locator with more than one mode.
  **By ID** (the default) validates the `doc_…` / `dir_…` shape in the editor, so a wrong
  prefix is an inline error instead of a `400 invalid_id`. Only the bare `doc_…` form is
  accepted, since the API rejects the composite version id (`doc_…-cmit_…`) on every file
  endpoint. **From List** is a dropdown of paths that stores the
  ID, so a later rename or move does not break the workflow. **By Path** names the
  subject of an operation directly and resolves to an ID before the request, at the cost
  of one extra request per item; it is offered only where the operation has no other path
  route. Fields where the root is a legal answer offer **/ (Root)** in the dropdown, since
  the root has neither an ID nor an addressable path; those fields open on **From List**
  and are required, so picking the root is an explicit answer rather than what an
  untouched field happens to mean.
- Cursor pagination on both Get Many operations, with **Return All** to follow
  `nextCursor` to the end, a manual **Cursor** field, and **Simplify** to choose between
  one item per record and the raw `{ hasMore, nextCursor, data }` envelope.
- Optimistic concurrency on **File > Update Content** via **Base Change ID**. Note a
  protected file, or an edit colliding on the same lines, answers 202 with a blocked
  change instead of the edited file — see the README, the output shape differs.
- **File > Update Content** now says so in the editor too: a notice on the operation, and
  a hint on the output pane after a run, both pointing at the `object` field to branch on.
  The 202 is a success, so nothing else in the UI distinguishes it.

### Fixed
- Return All could loop forever if a page ever reported more results without handing
  back a cursor; it now also requires the cursor.
- The list filters were a collection that let two mutually exclusive filters be sent
  together, which the API rejects. They are now one **Filter By** choice.
- **Cursor** was offered alongside **Filter By: Path** on both Get Many operations, and
  the API rejects that pair — a path addresses at most one item, so it issues no cursor.
  Cursor now shows only for the filters that actually page.
- IDs are URL-encoded before being placed in a request path.
- Domain and API Key are marked required on the credential.
- A node left on a resource removed in this release now stops with an explanation
  naming its replacement, instead of sending a bare request and reporting `Cannot GET /`.
- Credential documentation URL and the node's codex metadata pointed at
  `docs.qontext.ai/get_started`, which 404s. Now `get-started`.
- Codex node identifier was `n8n-nodes-base.Qontext`. Community nodes use the bare
  package name, so it is now `@qontext/n8n-nodes-qontext`.

### Changed
- ID fields keep **By ID** as their default mode, so an ID pasted from an earlier
  response — or supplied by an AI Agent using this node as a tool — still works as a
  plain string. The dropdown's filter narrows the page already loaded rather than
  querying the server, because the API has no text search over paths.
- Upgraded `@n8n/node-cli` to 0.47, which brings the `@n8n/eslint-plugin-community-nodes`
  verification rules (42 of them) into the lint gate, and extended `npm run lint` to
  cover `package.json`. The previous 0.1.0 pin ran none of them.
- Publishing now runs from the CLI's own workflow: triggered by a version tag, driven by
  `npm run release`, and authenticated by OIDC when no `NPM_TOKEN` is set. CI moved to
  Node 22, which a transitive dependency of the toolchain requires.
- **File > Get** now answers the file's content alongside its metadata, following the
  API's new `FileWithContent` read. `content` and `lastChangeId` come off the same
  revision, so a Get feeds **Update Content** directly. The other operations are
  unchanged and still answer the file without its text.
- `package.json` description now matches what the node does.
- Field descriptions follow the API reference wording, and no longer state the content
  length limit, which the API reports in its own error.

## [0.1.5] - 2026-03-30

### Fixed
- Incorrect URL field description in the Ingest Website operation

## [0.1.4] - 2026-03-26

### Fixed
- `additionalFields` routing for the retrieval `limit` and `depth` parameters, which
  were not overriding the request body defaults

## [0.1.3] - 2026-03-25

### Changed
- Style improvements across the node definitions

## [0.1.2] - 2026-03-25

### Changed
- Removed npm overrides and updated the node description

## [0.1.1] - 2026-02-11

### Changed
- Renamed `knowledgeGraphId` to `vaultId` throughout

## [0.1.0] - 2026-01-28

### Added
- Initial release of the Qontext n8n community node
- **Retrieval Operations**:
  - Get Context: Retrieve relevant context from a vault based on a prompt
- **Ingestion Operations**:
  - Ingest Data with Metadata: Ingest structured/unstructured data with source tracking
  - Ingest Unstructured Text: Ingest plain text without metadata
  - Ingest Website: Ingest website content with single page or deep crawl options
- Qontext API credentials support with API key authentication
- Support for all major data source integrations (HubSpot, Web, Gmail, GoogleDrive, API, Notion, Gong)
- Configurable retrieval parameters (limit, depth)
- Comprehensive README documentation
