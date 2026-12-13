# Changelog

## 0.3.0

- Renamed from Container Checks (`otaqq.vscode-container-checks`) to Container Bridge (`otaqq.vscode-container-bridge`). It is a new extension ID: install Container Bridge and uninstall Container Checks.
- Settings moved from `containerChecks.*` to `containerBridge.*` (`targets` and `checks` are unchanged otherwise), and the command from `containerChecks.showOutput` to `containerBridge.showOutput`. The old settings are not read.

## 0.2.0

- Requires VS Code 1.100 or later (was 1.90).

## 0.1.1

- License changed from Apache-2.0 to MIT.

## 0.1.0

- Commands run in a container through a configured `exec` (`docker compose exec -T`, `kubectl exec -i`), on save and from the Testing panel; stopping a run stops the command in the container.
- Output formats: JUnit XML (Testing panel and Problems), SARIF 2.1.0 and regular-expression patterns (Problems).
- `${files}` and `${reportFile}` placeholders.
