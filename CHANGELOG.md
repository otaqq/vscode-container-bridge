# Changelog

## Unreleased

- `stream: "teamcity"` on a `junit` check: shows each test as soon as it finishes, from TeamCity service messages in the output of `run` and `onSave.run` and in the `results` log. The JUnit report at the end replaces what was shown.

## 0.5.0

- `results` on a `junit` check: follows test runs that were started outside VS Code, for example by a git hook. A log file on this machine starts the run and shows its output as it grows; removing the file ends the run, and the JUnit reports in the container become its results.

## 0.4.1

- **Restart Language Server** starts a server that gave up starting (its container was down). It failed with "Client is not running and can't be stopped".

## 0.4.0

- Language servers in the containers (`containerBridge.languageServers`): started through a target's `exec` when the folder opens, with the paths mapped between `localRoot` and `remoteRoot`. Command **Container Bridge: Restart Language Server**.
- `pathMaps` on a target: more folders that are in both places, used for check output and language servers.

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
