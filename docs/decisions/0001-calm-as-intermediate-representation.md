# 0001. Keep an intermediate representation, in CALM

- Status: Accepted
- Date: 2026-12-07

## Context

The tool turns a repository into an architecture page. It could have Claude write a diagram (Mermaid, D2) or the page directly, or it could have Claude write a model and render the page from it with a script.

## Decision

Keep an intermediate representation, and use FINOS [CALM](https://calm.finos.org/) as its format. The committed model is the product; the HTML is a deterministic view of it.

### Why an IR at all

- **Diffs become semantic.** Two model files compared by stable id give "relationship `wallet-api -> auth` removed", not a pixel or Mermaid-text diff.
- **Rendering is code, not tokens.** A script builds the HTML from the model. Claude never regenerates the viewer, so output is reproducible and cheap.
- **Incremental updates.** After the first run, Claude edits only the nodes whose source paths changed, instead of re-reading the repo.

### Why CALM

- Open FINOS standard with a JSON Schema and the `calm validate` CLI, so others can check the published model.
- Flows are first-class, which C4-style tools mostly treat as an afterthought.
- Hierarchy is native: `composed-of` for containment, `detailed-architecture` to link a node to its own file. That maps onto zoom levels and onto multi-repo systems.
- Tooling to borrow from: `calm docify`, the VS Code extension's visualizer, CALM Hub.

### Alternatives considered

| Option | Strength | Why not |
| --- | --- | --- |
| LikeC4 | Compact DSL, model plus views, dynamic (sequence) views, good web renderer | Not a standard; relationship ids change when a folder moves or an edge is inserted, which rules out semantic diffs |
| Structurizr DSL (C4) | Native zoom levels, well known to models | Rendering tied to Structurizr tooling; flows only as dynamic views |
| Custom YAML | Shortest to write and read | We own the schema, validator and every future tool |
| Mermaid / D2 | Models write them fluently | A diagram, not a model: no ids to diff, no drill-down |

## Consequences

CALM is weaker than it looks in three places, and the spec works around each:

- **Flows are thin.** A flow is an ordered list of relationship ids with a description per step: no branching, no alt/loop, no message name beyond free text. Richer stepping needs conventions in `metadata` (flow links, step detail).
- **No views or layout.** The viewer derives zoom levels from `composed-of` and `detailed-architecture`, and audience views live in our own `metadata.views` ([0004](0004-audience-views-in-model-metadata.md)).
- **Less familiar to models.** Far fewer examples in training data than C4 or Mermaid, so extraction leans on the validator and the bundled reference notes.
