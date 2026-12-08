# Repository delivery rules

- Make requested changes on a dedicated feature branch based on the latest `master`.
- Run the relevant checks, commit the completed change, and push the feature branch before integrating it.
- Merge into `master` only after validation; do not merge into or push `main` unless the user explicitly asks.
- Treat `main` as the Production source. Never trigger a Production deployment without explicit user authorization.
- Report the branch, commit SHA, checks, push status, merge status, and any deployment that was triggered.
