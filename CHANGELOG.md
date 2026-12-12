# Changelog

## 0.2.0

- Requires VS Code 1.100 or later (was 1.90).

## 0.1.1

- License changed from Apache-2.0 to MIT.

## 0.1.0

- Commands run in a container through a configured `exec` (`docker compose exec -T`, `kubectl exec -i`), on save and from the Testing panel; stopping a run stops the command in the container.
- Output formats: JUnit XML (Testing panel and Problems), SARIF 2.1.0 and regular-expression patterns (Problems).
- `${files}` and `${reportFile}` placeholders.
