---
description: Show how this repo's architecture changed between two points in time, as an interactive page
argument-hint: "[from] [to]"
---

Show what changed in this repository's architecture since a point in time, for someone coming back to it.

Arguments: $ARGUMENTS

The first is the start, the second the end. Each is a commit, tag, ref or date ("2026-09-01", "3 months ago"). With none, the start is the user's last commit on the default branch; the end defaults to that branch's tip. Scripts are under this plugin's root. Put every working file in a temporary folder, never in the repo.

1. **Resolve the points.** Find the scope's `*.architecture.json` (several: ask which scope, as `calmview:model` does), then run:

   ```bash
   node <plugin>/scripts/changes.mjs --resolve [--from "<from>"] [--to "<to>"] --now <model> --changed <tmp>/changed.txt
   ```

   Exit code 3 means the script can't pick a start: pass its suggestions on to the user and ask. Otherwise say in one line what the points came to (dates, commits, how many commits between).

2. **Get the model at the end (now).** Follow `calmview:model`. No model yet: run it in full. `metadata.generated-from` behind the end point: run it incrementally over the paths changed between the two. When the end is the branch's tip, update the model file in the repo; otherwise work in a `git worktree` at that commit and keep the result in the temporary folder.

3. **Get the model at the start (then).** If step 1 said `"then": "committed"`, skip this: the script reads it from git. If it said `"walk back"`, work it out from the model of step 2, as *Walking back* in the model skill's `references/conventions.md` says. It gives an earlier model and an evidence file. Never model the old commit from scratch.

4. **Compare.**

   ```bash
   node <plugin>/scripts/changes.mjs --from <from commit> --to <to commit> --now <now> [--then <then> --walked --evidence <evidence.json>] -o <tmp>/<scope>.changes.json
   ```

   With `--walked`, a difference that no changed file explains is an error: undo that edit, or name the file that does explain it. Without it, such a difference is a warning. For each one look for the changed file behind it (often a shared library), name it with `--evidence`, and leave the rest: the page counts them as corrections.

5. **Write the headlines.** Read the differences and the commits behind them (`git show`, and pull requests with `gh` when available). Write three to seven, most important first, fewer when less changed, as `[{ "text", "ids", "commits" }]`:
   - Start with a short sentence, about 10 words, that says what changed: the page shows it as the change's title. Put the details in the next one, and the reason when a commit or pull request gives it. Leave the reason out otherwise; never guess one.
   - `ids` are the parts, connections and flows it is about, and all must be ones that changed. `commits` are in the range.
   - Say what it means for someone who knew the old system ("Orders no longer calls the mailer"), not what was edited. Never name a person.

   Run step 4 again with `--headlines <file>`.

6. **Render.** `node <plugin>/scripts/render.mjs <tmp>/<scope>.changes.json -o <scope>-since-<from date>.html`. Look at it in a browser when one is available. Don't commit it, or the earlier model.

7. **Reply** with the page's path, what the points were, the headlines, anything left out as a correction, and, if there are uncommitted changes, that they aren't included. If the earlier model had to be worked out, add that committing the model makes the next comparison quicker and more reliable.
