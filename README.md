# Agent Review

Review an evolving `PLAN.md` in Mardo. Agent Review keeps annotations in private plugin storage and leaves the source file untouched. It uses `clipboard` for explicit handoffs and patch review, and `files` to check local references on request.

## Install

If your catalog lists Agent Review, you can install it from Terminal.

```sh
mardo plugin install mardo.agent-review
```

## Review a revision

1. Install with `mardo plugin install ./agent-review` from the parent folder. Open a Markdown, MDX or text file in Mardo 1.2.9 or newer.
2. The first open sets a baseline for that file path. Choose **Mark Snapshot as Baseline** in the right-hand Review Drawer whenever you finish a review. This keeps existing annotations.
3. Enable Mardo's **Follow Live Edits** for an external agent's changes. The drawer compares the editor buffer with the baseline. Use **Step Next Change** or **Step Previous Change** in the command palette, or click a change in the drawer. A deletion selects the insertion point.
4. Select a passage or place the caret on a line. Optionally enter a reviewer name in the drawer. Use **Annotate selection**, choose a type and enter a comment. The palette command **Add Review Annotation** uses the default name **Reviewer**. A selection keeps the exact words. An empty selection anchors the line. Click a note to jump back or cycle through matches with **Next Unresolved Annotation**.
5. Filter notes by status, severity and exact reviewer name. Names are case-insensitive. **Copy Structured Review Prompt** copies the visible notes with the file path, one-based line ranges, quoted source, type, severity, author and comments. Review the Markdown for sensitive text before sharing.
6. **Resolve** moves a note out of the default open view. Select **Resolved** to **Reopen** or permanently **Delete** a resolved note. If a passage disappears or its match is uncertain, the last quote remains marked **Detached**. Select the revised passage and click **Attach** on the open note to associate it with that text.

| Type | Intended response |
| --- | --- |
| Correction | Revise the passage |
| Suggestion | Consider an alternative |
| Question | Clarify a decision |
| Verify | Check evidence |
| Approve | Preserve the passage |
| Blocker | Resolve before proceeding |

## Accept changes and prepare agent feedback

Changes show their Markdown heading path. Step to one and choose **Accept Selected Change into Review Baseline**, or accept its row in the drawer. Only that change joins the saved baseline. The remaining changes stay in review. Resolving a comment and accepting a change are separate actions.

Use **Check Local References and Quoted Claims** to test up to 32 references. Select a result to return to the line making the claim.

```markdown
[Parser](src/parse.js#L2-L4) => "return 42"
[[Facts]] => "release candidate"
`src/parse.js#L9`
```

Markdown links resolve beside the current document. Wikilinks and paths in backticks start at the project root unless prefixed with `./`. The check prefers open buffers, skips remote links and traversal, and looks for literal text within the specified lines. It cannot establish factual accuracy. Checks skip source lines longer than 8,192 UTF-16 units and treat targets over 131,072 units as unreadable. Recheck after editing or switching files.

Choose **Copy Agent Feedback Packet with Diff as Markdown** or **Copy Agent Feedback Packet as JSON** to hand off the visible notes, outstanding hunks and available reference results. JSON includes one-based lines and zero-based UTF-16 ranges with an exclusive end. Detached notes have a null range. **Review packets before pasting into Claude Code or Codex.** A diff can include deleted secrets even when the notes are filtered. Use **Copy Structured Review Prompt** for notes alone.

## Review a unified diff

Copy a Git or unified patch and choose **Review Unified Diff from Clipboard**. The command matches the open document against the patch, verifies the original line ranges and shows a native hunk picker. Select a hunk to toggle acceptance. All hunks start rejected. **Copy result** puts the complete text with only the selected changes on the clipboard, replacing the patch there. The source file stays unchanged.

The parser recognizes additions, deletions, copies, renames and binary markers. A creation needs an empty buffer. Paths are labels only. The command never creates, deletes, copies or renames files. Binary changes and metadata-only changes have no text to apply. An untitled buffer can review a single-file patch. Stale text, overlapping hunks and a changed editor revision cancel application. Patches are limited to 4 Mi UTF-16 units and 120,000 lines, with up to 1,000 hunks in the picker.

## Behavior and limits

- Heading paths and reference checks skip leading YAML, quoted lines and code examples. Review notes can still target any of those passages.
- Large revisions run in short steps. A newer edit cancels unfinished comparisons. Reversing the selection or switching between CRLF and LF preserves the selected words. A deleted passage that also appears elsewhere can stay detached so you can choose the right copy.
- The worker coalesces text changes for 90 ms and checks on pause and save. Cursor movement does not re-read the document. It follows Mardo's loaded buffer and has no independent disk watcher.
- A bounded line diff trims common ends before matching the middle. Highly repetitive rewrites may produce coarser hunks. CRLF and LF compare equally. Selection offsets stay in UTF-16 units, with an exclusive end.
- Re-anchoring uses the edit map, exact quotes and neighboring lines. It also recognizes changes in whitespace, case and Unicode composition. Minor wording edits and line reflow require matching context. Ambiguous matches stay detached. Notes sharing a start line share one gutter badge and keep separate highlights.
- Baselines and quoted notes are saved under the document path. Untitled buffers and writes rejected by Mardo's storage quota remain session-only. A warning appears if persistence fails. A new path uses its own review.
- To bound worker cost, review pauses above 1,048,576 UTF-16 units or 40,000 lines. A review accepts 512 notes including resolved notes, with up to 65,536 quoted units apiece. Mardo's storage and clipboard quotas still apply. Capped editors receive no review scene.
- The drawer recycles a fixed pool of rows per animation frame. The synchronous render hook returns the prepared scene or `false`.

## Workflow references

[Plannotator code review](https://plannotator.ai/code-review/) informed the line-specific Markdown feedback. [Claudian's selection discussion](https://github.com/YishenTu/claudian/issues/344) illustrates why the selected passage needs to survive a move into a sidebar. [Claude Code plan review](https://www.reddit.com/r/ClaudeCode/comments/1ro4zk5/) and [Codex anchored review](https://www.reddit.com/r/codex/comments/1vmixjp/) describe the problem of identifying a passage again in a terminal.

## Verify

From this folder, run `node test/critic-torture.test.mjs` or `jsc --watchdog=5000 -m test/critic-torture.test.mjs` to check concurrent revisions, overlapping selections, malformed patches and stale clipboard reads.

Run `node agent-review/test/edge-cases.test.mjs` or `jsc -m agent-review/test/edge-cases.test.mjs` for re-anchoring, overlapping highlights, the drawer, persistence and CRLF patch checks. The benchmark times 50 successive edits to a 5,000-line document with 500 notes, including filtering and Markdown export. The editor double separately verifies persistence and the copied result.

Run `node agent-review/test/run.mjs` from the parent directory on macOS with recent Node. It checks syntax, runs deterministic model, lifecycle and sidebar tests in Node and Apple's `jsc`, and times a single insertion into 20,000 lines. It also checks exact partial patch results, missing final newlines, hostile markup and a 25,000-line hunk stream. The view adapter checks frame coalescing and node reuse without requiring a running Mardo instance.

Run `node agent-review/test/property.test.mjs` or `jsc -m agent-review/test/property.test.mjs` for 512 seeded multi-hunk patches. Node also checks 128 files in both directions with local Git. Each run removes its temporary directory.

Run the end-to-end workflow suite from this plugin folder with `node test/workflow-parity.test.mjs` or `jsc --watchdog=5000 -m test/workflow-parity.test.mjs`. From the repository root, prefix the test path with `agent-review/`. The suite uses an in-memory project and reports mean render time over 10,000 calls.
