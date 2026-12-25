# Git

<!-- Base rules from Mega. Change them only under Project Rules. -->

Read before you commit, branch, merge, tag, or open a pull request.

## Branches

| Branch | Purpose | From | Merges into |
| --- | --- | --- | --- |
| `main` (or `master`) | Releases only | - | - |
| `development` | Integration | `main` | `main`, merge commit |
| `cycle/<slug>` | One product cycle | `development` | `development`, merge commit |
| `fix/<slug>`, `chore/<slug>` | Small change outside a cycle | `development` | `development`, squash |
| `hotfix/<slug>` | Urgent production fix | `main` | `main`, then `main` back into `development` |

When `development` does not exist, create it from `main`.

## Rules

- Never commit directly to `main`, `master`, or `development`, and never force
  push them.
- Update your branch by merging `development` into it. Do not rebase pushed
  commits.
- Delete a branch, local and remote, after it is merged. Delete an unmerged
  branch only on request.
- Release: pull request from `development` to `main`, then an annotated
  `vX.Y.Z` tag on `main`. The tag deploys.
- Commit messages follow Conventional Commits.
- Push, open a pull request, merge, or tag only when the user asks.
- Stage named paths only. Never commit secrets or `.env`.

## Project Rules

- There is no `development` branch, and it is not created. Branch `cycle/<slug>`,
  `fix/<slug>`, and `chore/<slug>` from `main` and merge them back into `main`;
  cycles use a merge commit.
- The repository has no version tags. A tag does not deploy anything here: see
  [cicd.md](cicd.md).
- The commit scope is the cycle slug, for example
  `fix(review-vetapp): <summary>`. The summary may be in Russian.
