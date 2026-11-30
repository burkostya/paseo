# Fork extensions

This fork is based on upstream `v0.18.2` (`7762ce06398a365a31befd507da9319d0175b6b6`).
The following extensions build on that release.

| Extension                | What the fork keeps                                                                                                                                                                              | Remove when upstream provides                                                                                                   |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| Shared diff comparison   | Host-owned project defaults and workspace overrides, automatic base selection, and shared counters for upstream Changes modes. Older fork clients can still request the working-tree comparison. | Equivalent persistent settings, base selection, counters, and support for saved settings and legacy requests.                   |
| Desktop/Sway attention   | A window attention request through the desktop bridge and Sway urgency.                                                                                                                          | Equivalent desktop attention and Sway integration.                                                                              |
| Workspace hierarchy      | Manual nesting, ordering, collapse, and subtree archive and restore. Placement is separate from workspace origin, with compatibility for old records and clients.                                | Equivalent manual placement and subtree lifecycle, with a way to carry forward the saved layout.                                |
| Agent profile identity   | Profile ID survives creation, reload, fork, and serialization. The upstream catalog and model picker resolve that ID.                                                                            | The launch profile ID persists across the same agent lifecycle.                                                                 |
| Layered configuration    | Ordered `.conf.d` layers, deletion masks, and writes to the layer that owns each setting.                                                                                                        | Equivalent layered reads, deletion semantics, and write ownership for configuration fields.                                     |
| Existing worktree import | Batch import from the project, duplicate prevention, and restoration of an archived entry. Git discovery and single-worktree selection use upstream behavior.                                    | The project can import multiple existing worktrees and reuse archived entries through the workspace lifecycle.                  |
| Continue after error     | Continue uses the upstream send path and reports pending sends and errors.                                                                                                                       | Equivalent continuation with pending and error states.                                                                          |
| Pi command rewind        | Durable checkpoints and history projection for commands without a user message.                                                                                                                  | The Pi adapter can rewind across the same command boundaries.                                                                   |
| Replica cache            | A shared writer coordinates concurrent saves and retries failed persistence after a delay. Upstream owns read, eviction, and transcript rules.                                                   | Equivalent write coordination and retry behavior.                                                                               |
| Git and Jujutsu          | VCS provider selection, checkout observation, and branch publication. Git worktrees use the upstream lifecycle and Jujutsu working copies use the VCS provider.                                  | Equivalent selection, observation, publication, and working-copy lifecycle through upstream APIs.                               |
| Plannotator              | The plugin persists review state and can start independent Guide agents through Paseo.                                                                                                           | Equivalent persistent reviews and independent Guide agents, or upstream plugin interfaces that cover the remaining integration. |

## Upstream-owned behavior

Use the upstream Markdown renderer, usage tracking, workspace drafts, agent reload, and Codex
command catalog. Pi discovery, ordinary command execution, and compaction also use upstream paths.
Use upstream worktree discovery, workspace sorting and filtering, and the model catalog.

The Mermaid npm patch and its Nix postinstall step were retired in `v0.18.2`. The bundled Markdown
package renders the diagrams covered by the fork's desktop regression test.

The composer prompt history and workspace MRU shortcuts were retired in `v0.10.2`. Upstream owns
Codex command routing as of `v0.10.2`, and plan cards, live Pi reasoning grouping, and Pi overlap
reconciliation as of `v0.15.2`.

## Rebase checklist

Check each extension against the target upstream tag. Keep wire changes backward-compatible, and
gate features that require a newer host at the owning boundary. Use upstream Nix runtime tracing
for the `node-pty` addon.
