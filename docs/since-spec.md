# SPEC: What changed since

Status: built, 2026-12-16, and run twice on one young repository, the second time working back to an earlier model over 25 commits (step 2). Both runs only had parts to add, so removed and renamed parts, and parts that changed container, in a longer-lived system are still untried. Extends [SPEC.md](../SPEC.md).

## Summary

`/calmview:since` shows how a repository's architecture changed between two points in time. It draws the current map with what was added, changed and removed marked on it, and lists the few changes worth knowing about, each linked to the commits behind it.

It is for someone coming back to a repository after weeks or months away. They knew the system once. They need to know what is different, not to read 200 commits or relearn the whole map.

**Questions it answers, in this order:**

1. What exists now that didn't before, and what is gone?
2. Which paths through the system work differently?
3. Why, and where do I read more?

**Success:** a returning engineer can name the main architectural changes from the page alone, and nothing marked on the map is false.

## Using it

```
/calmview:since [from] [to]
```

| Input | Means |
| --- | --- |
| nothing | Since your last commit on the default branch, found with your local `git config user.email` |
| `2026-09-01`, `"3 months ago"` | The default branch as it stood then (`git rev-list -1 --first-parent --before=…`) |
| `v1.4.0`, `a1b2c3d`, `main~50` | That tag, commit or ref |
| a second value | The end point. Default: the tip of the default branch |

- The reply and the page always state what the input resolved to: "Since 3 Nov 2026 (`a1b2c3d`), 111 commits".
- If your last commit is missing or is already the end point, the command offers the latest tag and one month ago instead of an empty page.
- Uncommitted changes are ignored, and the reply says so.
- The page never shows your email or name, because it may be shared.

## What the reader sees

One standalone HTML page, opening on the Walkthrough. This is its second tab, All changes:

```
 Shop: changes since 3 Nov 2026                          111 commits, 314 files
 Walkthrough   All changes        [Changes] [Details] … [Step through a flow ▾]
 ─────────────────────────────────────────────────────────────────────────────
 Then | Now

  map, with marks                              │ All changes
                                               │  1. Refunds got their own…        #512
   ┌─────────┐      ┌───────────┐              │  2. Webhooks now carry…           #498
   │ Orders  │─────▶│ Refunds + │              │ Flows
   └─────────┘      └───────────┘              │  changed  Make a payment   +2 −1 steps
        │           ┌ ─ ─ ─ ─ ─ ┐              │ Not on the map
        └ ─ ─ ─ ─ ─▶  Old rates −              │  86 files, mostly docs/examples
                    └ ─ ─ ─ ─ ─ ┘              │
```

The names and numbers in this sketch are illustrative.

### Two ways to show the changes

Both use the same data, as two tabs at the start of the map's toolbar, in place of the title and description, which say nothing about the changes. What is under the tabs belongs to the open one: Then and Now for All changes, the steps and text for the Walkthrough. The tabs are about the map, so they go while a flow is open, and closing the flow comes back to the same tab and step. `diff="…"` on the element, or `render.mjs --diff`, pins one and drops the picker.

| Style | Shows | Best for | Weak at |
| --- | --- | --- | --- |
| **Walkthrough** (`tour`) | One headline at a time, its first sentence as the title, with everything else faded | Someone coming back who wants to be told | Looking something up |
| **All changes** (`all`) | One map with everything added, changed and removed marked on it, the list of changes beside it, and Then / Now to flip between | Seeing changes in their place | Many changes at once; changes inside closed containers |

A side-by-side view, a text list and a map of only the changed parts were also built and dropped.

The walkthrough keeps one layout: it opens every container that any headline needs at the start, so from one headline to the next only the highlighting and the text change.

The page opens on the Walkthrough, or on All changes when nothing changed. The rest of this section describes it.

- **Then / Now in a flow.** A flow that changed has its own switch, beside its toggles. It starts on the side the map shows, and using it leaves the map's alone. Other flows have none: an added or removed flow exists on one side only, and an unchanged one is the same on both.
- **A Then / Now switch,** one control with two halves. Both use one shared layout, so a node stays in the same place when you switch. The Changes toggle hides the marks, and what a part's or connection's panel says about its changes. The map and the flow view each have their own, so hiding them in one leaves the other as it was.
- **All changes,** the side panel. It is as tall as the window has room for, and its list scrolls under a fixed heading, so the map stays in view. It slides in over the map's right side, as step details do in a flow, so opening or closing it never moves or resizes the map; what it covers scrolls into view. Three to seven headlines, most important first. Clicking one fades everything else and opens the containers around what it is about.
- **Flows.** Every added, changed or removed flow. Opening one marks its added and changed steps, and shows removed steps struck through where they used to be.
- **Not on the map.** A count of changed files that no part owns, grouped by folder, so the page doesn't imply it covers everything.
- **A part's panel** adds its old values. A removed part's source links open at the old commit, since the files are gone now.
- **Nothing changed** is a real answer: "The architecture is the same at both points."

### What counts as a change

Only facts about the system are marked. A reworded description isn't a change to the architecture.

| Marked | Ignored |
| --- | --- |
| Part, connection or flow added or removed | Name or description reworded |
| Type, interface, port or protocol changed | `metadata.sources`, `views`, `category`, `start` |
| Connection goes somewhere else | Step wording, `detail` and `messages` examples |
| Part is in another container (shown as changed, where it is now) | Order of elements in the file |
| Flow steps added, removed or rerouted | |

A renamed service shows as one removed and one added in v1 (see Later).

## How it works

```mermaid
flowchart LR
  refs["from, to"] --> now[("Now model")]
  now -->|"nothing usable at from:<br/>walk back, Claude"| then[("Then model")]
  git["git at from"] -->|"model committed there"| then
  then & now --> script["changes.mjs<br/>diff, evidence"]
  log["git log, git diff"] --> script
  script --> file[("changes.json")]
  file --> notes["Headlines<br/>Claude"]
  notes --> render["render.mjs"] --> page["HTML page"]
```

As elsewhere in Calmview, scripts compute the facts. Claude does two jobs: working out the old model when there isn't one, and writing the headlines.

### 1. Get the Now model

If the model's `metadata.generated-from` is behind `to`, run `calmview:model` in incremental mode first. When `to` is the branch tip this updates the repository's model file, as `/calmview:map` does. For any other `to`, the result is a temporary file. With no model at all, run a full one.

### 2. Get the Then model

This is the hard part. **Most repositories won't have an old model.** Of the two repositories checked that have a model beside their code, neither has ever committed it to a branch.

1. **Use the committed one** if the model file exists at `from` and no file its parts own changed between its `generated-from` and `from`. This costs no tokens.
2. **Otherwise walk back from Now.** Check out `from` in a temporary git worktree, and run incremental mode in reverse: start from the Now model and edit only what the changed files say was different then.

Walking back is deliberate. Modelling the old commit from scratch would be simpler, but two independent runs disagree on ids and wording, and each disagreement would show up as a change. Starting from Now, everything untouched is identical by construction.

For each edit Claude records the changed file that justifies it. The old model is never committed.

### 3. Reject false changes

Two models can differ because the code changed, or because the modelling did. In one test, three models of the same repository all cited the same commit. Comparing the older two with the newest reported 3 added connections and 2 to 4 added or changed flows each time, plus an added part in one case. None of it was a code change.

So every marked change needs **evidence**: a file that changed between `from` and `to`.

- A change has evidence when a changed file matches the `sources` of the part, or of either end of the connection. An external system has no `sources`, so it relies on its connections. A flow has evidence when one of its steps' connections does.
- Anything else goes to Claude, which names a changed file that explains it when there is one. This catches changes made in a shared library that no single service owns. The script checks that the file really is in the range.
- What is left is a **model correction**. It is left off the map and counted in one line of the side panel. In a walked-back model it is an error instead, and the edit is undone.

Evidence shows that a relevant file changed, not that it caused the difference. It filters noise; it isn't proof.

### 4. Count what the map misses

Changed files that match no part's `sources`, in either model, are counted by folder. Commits in the range are read too, so headlines can link to them: by pull request when the subject has a number, otherwise by hash. In one service monorepo, only 35 of 111 commits had one.

An earlier version also counted files and commits per part, to show where work happened without the architecture changing. It was dropped: the page is about what changed and why, and a part's history is better read on GitHub.

### 5. Write the headlines

Claude reads the computed changes and the commits behind them, and writes three to seven headlines. Each starts with a short sentence that says what changed, which the side panel shows as its title, followed by the details and, when a commit or pull request gives one, the reason. Each headline names at least one changed element and one commit in the range, and the script rejects one that doesn't. If nothing gives a reason, the headline leaves it out.

### The changes file

`changes.mjs` writes one file that `render.mjs` turns into the page. It is a build output and isn't committed. The page has no access to git, so the file holds everything the page shows and nothing it can work out itself.

```jsonc
{
  "basis": "changes",
  "from": { "input": "main~100", "commit": "a1b2c3d", "date": "2026-11-03" },
  "to":   { "input": "main", "commit": "e4f5a6b", "date": "2026-12-04" },
  "range": { "commits": 111, "files": 314 },
  "notes": [],                                  // e.g. that the start moved to a merge base
  "then": { /* whole CALM model */ },
  "now":  { /* whole CALM model */ },
  "evidence":    { "<element id>": ["packages/…/file.ts"] },
  "unplaced":    { "docs/examples": 44 },
  "commits":     { "c7d8e9f": { "subject": "…", "date": "…", "pr": 512 } },
  "headlines":   [ { "text": "…", "ids": ["…"], "commits": ["…"] } ]
}
```

- **Model corrections aren't listed.** A difference with no `evidence` entry is one, so the page works out which to leave unmarked and how many there are.
- **`unplaced`** counts the files no part owns, by folder. It feeds the "Not on the map" line.
- **`commits`** holds the commits the headlines refer to, once each.

Without Claude, for two models you already have:

```bash
node scripts/changes.mjs --from v1.4.0 --to main --then old.json --now new.json -o since.changes.json
node scripts/render.mjs since.changes.json -o since.html
```

That gives the same page without headlines.

## Where it lives

| Part | Does |
| --- | --- |
| `commands/since.md` | The command: resolves the points, gets both models, has the headlines written, renders |
| `skills/model/references/conventions.md`, Walking back | How to work out the earlier model |
| `scripts/changes.mjs` | Points in time, evidence and commits; writes the changes file |
| `scripts/lib/paths.mjs` | Matches files to parts; shared with the validator |
| `viewer/calmview.js` | `compareModels` (what differs), `readChanges` (less what has no evidence), `mergeModels` (both models on one layout), and the two ways of showing changes |
| `check-calm.mjs --base --changed` | Fails when something the changed paths don't touch was edited, which keeps a walked-back model honest |
| `dev/changes.test.mjs`, `dev/fixtures/shop.mjs` | Tests, and a made-up shop with every kind of change |

- **Both sides share one layout.** The two models are merged into one before layout: what is gone goes back in its old container. A part that changed container is drawn where it is now on both sides, with the old container named in its panel: this is rare, and drawing it in both places took a lot of code. Each side then leaves out what it doesn't have, so nothing shifts between them.
- **Flow steps match by who calls whom, in order,** not by number, since one new step renumbers the rest.
- **Audience views are off** on a changes page: it always shows the full model.
- Proposals are built on it: each option is a changes file from the base to the option, see [proposals-spec.md](proposals-spec.md).

## Edge cases

| Case | Behaviour |
| --- | --- |
| Shallow clone, or a commit that can't be found | Stop, name the commit and suggest `git fetch --unshallow` |
| `from` is not an ancestor of `to` | Compare from their merge base, and say so |
| More than half the parts came or went, such as when `from` predates the code | Still draw it, and say the two versions have little in common |
| Monorepo with several models | One scope per page, chosen as in `calmview:model` |
| `--audience` | Refused in v1. Headlines and commit subjects could name parts the view hides |

## Still to prove

- **Walking back.** Try it on a real repository over 100 or so commits, and have someone who knows the code check the page: no false mark, and no major change missing.
- **The Walkthrough as the way in.** Show the page to someone coming back to a repository they know.

## Not in scope

- Line-level code diffs. The page links to the commits.
- Statistics on contributors, or on how much each part was worked on.
- Updating itself. It is a snapshot between two commits.

## Later

- **Renames.** Pair a removed and an added part when git sees most of the files under one move to the other, and show "renamed from".
- **In CI.** The same page for one pull request, or a release-to-release page attached to each release.
- **A timeline** with more than two points. It needs a model at each, so it only becomes cheap once models are committed regularly.

## Open questions

1. **Is "your last commit" the right default start?** It fits returning authors, but not someone who only reviews. The alternative is to always ask.
