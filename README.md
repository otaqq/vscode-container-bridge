# Container Bridge

Run tests, linters and format checks inside the containers your project already uses (Docker Compose, Kubernetes), any number of them from one window, and see the results in VS Code. The Testing panel shows ✓ and ✗ for each test. Failures and lint findings show in the Problems panel and as squiggles in the editor.

![Vitest results in the Testing panel, and a test failure and a tsc error in the Problems panel](images/screenshot.png)

You do not have to start anything by hand. Saving a file runs the checks for that file, and the ▶ buttons in the Testing panel run one file or all of them.

It also starts language servers inside the containers, so completion, go to definition, hover and diagnostics come from the runtime and the dependencies in the container, with the paths mapped to your files.

The extension knows nothing about specific tools. It reads three output formats: **JUnit XML**, **SARIF** and **lines matched by a regular expression**. Your settings say which command to run and which format it prints. That covers RSpec, Vitest, pytest, `go test`, cargo, PHPUnit, busted, ESLint, RuboCop, tsc, Ruff, Prettier and others.

Status: early (0.x). Formerly published as Container Checks (`otaqq.vscode-container-checks`); see the [changelog](CHANGELOG.md) for moving over.

## Why

Test and lint extensions run the tools on the machine where VS Code runs. When the language runtime and the database exist only in containers, those extensions cannot run them.

Dev Containers solve this by moving VS Code into a container. But one window reaches one container, so a multi-root workspace or a project with several containers does not fit. This extension keeps VS Code where it is and sends only the commands into the containers.

## How it works

```mermaid
flowchart LR
  subgraph vscode["VS Code"]
    EXT["Container Bridge"]
  end
  subgraph c["Container"]
    CMD["your command"]
  end
  EXT -- "docker compose exec -T app … / kubectl exec -i … --" --> CMD
  CMD -- "stdout (or ${reportFile})" --> EXT
```

- The command runs inside the container through the `exec` you configure, from the `remoteRoot` folder.
- The extension reads only the command's stdout. Stderr goes to the output channel. If a tool prints its findings on stderr, add `2>&1` to the command.
- Some tools write their report only to a file. Put `${reportFile}` in the command, and the extension will pass a temporary path inside the container. After the command ends, the file is printed on stdout and deleted. Nothing has to be copied back to your machine, which matters because Kubernetes file sync is often one-way.
- Paths in the output are mapped to your files through `localRoot` and `remoteRoot`. Both absolute paths (`/app/src/…`) and relative ones (`./src/…`, `src/…`) are mapped.
- Stopping a run closes stdin and stops the local process. That alone is not enough: `kubectl exec` and `docker compose exec` leave the command running in the container when only the local process stops. So the command runs under a small `sh` guard that stops the command's process group when stdin closes. The container needs `sh`. If the container also has `setsid`, the guard stops the command's child processes too. A stopped run also deletes its `${reportFile}`.
- Give the container an init process that reaps orphans: `init: true` in Docker Compose, `shareProcessNamespace: true` in a Kubernetes Pod (or an image with `tini` as its entrypoint). The guard waits for its own helpers, but a tool can leave child processes behind (Vitest does on every run), and every stopped run leaves the command's children behind. In a container they are handed to process 1, and many development servers (`npm run dev`, foreman) do not reap them: they stay as zombies until the container restarts. Foreman also stops all of its processes when one of these ends.

## Settings

Put the settings in the project's `.vscode/settings.json`. They are read separately for each workspace folder.

```jsonc
{
  "containerBridge.targets": {
    "app": { "exec": "docker compose exec -T app", "localRoot": "backend", "remoteRoot": "/app" },
    "web": { "exec": "docker compose exec -T web", "localRoot": "frontend", "remoteRoot": "/app" }
  },
  "containerBridge.checks": [
    {
      "id": "pytest",
      "kind": "junit",
      "target": "app",
      "tests": "tests/**/test_*.py",
      "run": "pytest -q --junitxml=${reportFile} ${files}",
      "onSave": { "files": "{src,tests}/**/*.py" }
    },
    {
      "id": "ruff",
      "kind": "sarif",
      "target": "app",
      "onSave": { "files": "**/*.py", "run": "ruff check --output-format=sarif ${files}" }
    },
    {
      "id": "vitest",
      "kind": "junit",
      "target": "web",
      "tests": "src/**/*.test.{ts,tsx}",
      "run": "npx vitest run --reporter=junit --outputFile.junit=${reportFile} ${files}",
      "onSave": {
        "files": "src/**/*.{ts,tsx}",
        "run": "npx vitest related --run --passWithNoTests --reporter=junit --outputFile.junit=${reportFile} ${files}"
      }
    },
    {
      "id": "tsc",
      "kind": "regex",
      "target": "web",
      "onSave": { "files": "src/**/*.{ts,tsx}", "run": "npx tsc --noEmit --pretty false" },
      "pattern": { "regexp": "^(.+?)\\((\\d+),(\\d+)\\): (error|warning) (TS\\d+): (.*)$", "file": 1, "line": 2, "column": 3, "severity": 4, "code": 5, "message": 6 }
    },
    {
      "id": "prettier",
      "kind": "regex",
      "target": "web",
      "severity": "warning",
      "onSave": { "files": "src/**/*.{ts,tsx,css}", "run": "npx prettier --check ${files} 2>&1" },
      "pattern": { "regexp": "^\\[warn\\] (\\S+\\.\\w+)$", "file": 1, "message": 1 }
    }
  ]
}
```

### Targets

| Setting | |
|---|---|
| `targets.<name>.exec` | The command that runs a command inside the container. For Docker Compose: `docker compose exec -T <service>` (the service must be running). For Kubernetes: `kubectl -n <namespace> exec -i deploy/<name> --`. Use `-i`, not `-t`. |
| `targets.<name>.localRoot` | The folder, relative to the workspace folder, that the container sees at `remoteRoot`. |
| `targets.<name>.remoteRoot` | An absolute path in the container. Commands and language servers run from there. |
| `targets.<name>.pathMaps` | Optional. More folders that are in both places, as `[{ "local": "vendor/bundle", "remote": "/usr/local/bundle" }]` (`local` relative to the workspace folder, `remote` absolute). Paths in the container under `remote` are mapped to `local`, in check output and for language servers. The longest match wins. |

Each person can send the same checks to a different place by overriding only `targets` in their own settings, for example Kubernetes instead of Docker Compose.

`exec` is shell syntax, run from the workspace folder with the command appended. If you switch between Docker Compose and Kubernetes, point `exec` at a small script that picks the container, instead of editing the settings each time:

```sh
# exec: "sh dev/exec.sh app"   (the switch file and the names are yours)
svc=$1; shift
case "$(cat .dev-mode 2>/dev/null)" in
  docker) exec docker compose exec -T "$svc" "$@" ;;
  *) exec kubectl -n dev exec -i "deploy/$svc" -- "$@" ;;
esac
```

VS Code started from the desktop does not get the PATH your shell sets up. If a command is found in a terminal but fails here with exit code 127 (`command not found`), use its full path or set `PATH` in such a script.

### Checks

| Setting | |
|---|---|
| `id` | A name that is unique in the folder. It is shown in the Testing panel and as the source of problems. |
| `kind` | The output format: `junit`, `sarif` or `regex`. See below. |
| `target` | A name from `targets`. |
| `tests` | For `junit` only. A glob of test files, relative to `localRoot`, that are listed in the Testing panel before they have run. |
| `run` | The command for the ▶ buttons. |
| `onSave.files` | A glob relative to `localRoot`. Saving a matching file runs the check for that file. |
| `onSave.run` | The command for saved files. If it is not set, `run` is used. Use it to choose related tests, for example `vitest related` or a script that maps source files to tests. |
| `pattern` | For `regex` only. See below. |
| `results` | For `junit` only. Follows test runs that were started outside VS Code, for example by a git hook. See below. |
| `stream` | For `junit` only. `teamcity`: shows each test as soon as it finishes, from TeamCity service messages in the output. See below. |
| `severity` | The severity used when the output gives none or gives one the extension does not recognize: `error` (the default), `warning`, `info` or `hint`. |

The commands can use two placeholders:

- `${files}` becomes the files, quoted and relative to `localRoot`. These are the test files for ▶, or the saved files on save. When ▶ runs everything, `${files}` is empty.
- `${reportFile}` becomes a temporary path in the container. The command writes its report there, and the extension reads the report instead of stdout.

### `junit`: JUnit XML

Most test runners can print JUnit XML. Some need a plugin, for example `rspec_junit_formatter` for RSpec or `go-junit-report` for `go test`. Test results go to the Testing panel. A failure also goes to the Problems panel, at the line in its message (for example `spec/a_spec.rb:12`) or else at the test itself.

JUnit XML has no standard field for the file or the line, so the extension uses what is there:

- **File:** the extension tries, in order, the `file` attribute of the test case or its suites, then `classname`, then the suite names. The first one that names an existing file wins. A dotted name such as `tests.test_api.TestApi` matches the test file `tests/test_api.py`.
- **Line:** the extension takes the `line` attribute if there is one. If not, it searches the file for the test's name. If the `line` attribute is off by one from where the name is (pytest counts from 0), the extension uses the line of the name.

Test cases that cannot be placed in a file are listed under the check itself.

### Runs started outside: `results`

A test run can also start outside VS Code, for example in a `pre-push` hook. `results` lets the Testing panel follow such a run while it goes on, and show its results when it ends:

```jsonc
"results": {
  "log": "tmp/test-results/rspec.log",
  "report": "/tmp/test-results/rspec*.xml"
}
```

- `log` is a glob relative to the workspace folder, on this machine. The command that starts the run writes its output there and removes the file when it ends.
- `report` is a glob in the container, absolute or relative to `remoteRoot`. The test runner writes its JUnit XML there.

When a matching log file appears, the Testing panel starts a run, and the run's output shows the log as it grows. When the file is removed, or its folder is removed, the extension reads the reports once through the target's `exec`, then ends the run. Reports older than the run are skipped. A check with `results` needs no `run`.

The extension watches the log with VS Code's file watcher, so it costs nothing while no run is going on. It runs nothing in the container until the log is removed.

### Each test as it finishes: `stream`

A JUnit report is written when the whole run ends. With `"stream": "teamcity"`, the Testing panel also shows each test as soon as it finishes, from [TeamCity service messages](https://www.jetbrains.com/help/teamcity/service-messages.html#Reporting+Tests) (`##teamcity[testFinished …]`) in the output. The extension reads them from the stdout of `run` and `onSave.run`, and from the `results` log. The JUnit report at the end then replaces what was shown, so it is still needed.

Many test runners can print these messages with a plugin, next to the JUnit report:

```jsonc
// RSpec, with the rspec-teamcity gem
"run": "bundle exec rspec --format RspecJunitFormatter --out ${reportFile} --require rspec/teamcity --format Spec::Runner::Formatter::TeamcityFormatter ${files}",
"stream": "teamcity"

// Vitest, with the vitest-teamcity-reporter package
"run": "npx vitest run --reporter=junit --outputFile.junit=${reportFile} --reporter=vitest-teamcity-reporter ${files}",
"stream": "teamcity"
```

- **File and line:** the extension takes them from the test's `locationHint` when it is a `file://` URL (`file:///app/spec/a_spec.rb:12`). If not, it tries the `flowId` when it is a path, then the suite names, as for JUnit.
- **Tests that run at the same time:** messages are paired by `flowId` and test name. A runner without `flowId` that runs in parallel processes (for example `parallel_rspec`) can show a test with the same name in the wrong place for a while. The report at the end puts it right.
- The first test of a file that finishes replaces the file's tests from earlier runs.

### `sarif`: SARIF 2.1.0

Each result becomes a problem. The level maps as follows: `error` → error, `warning` → warning, `note` → info and `none` → hint. The `ruleId` becomes the problem's code. Results without a location are skipped.

### `regex`: regular expressions

Use `regex` for tools that print one finding per line, or a file line followed by finding lines. `pattern` works like a VS Code problem matcher. It is one object, or an array for findings that span several lines. Each object has `regexp` plus the numbers of the capture groups for `file`, `line`, `column`, `endLine`, `endColumn`, `severity`, `message` and `code`. Set `"loop": true` on the last object of an array if it repeats. Colour codes (ANSI) are removed before matching.

- **Severity:** the extension reads the captured severity as a word or a letter. `error`, `fatal`, `E` and `F` → error. `warning` and `W` → warning. `info`, `note`, `I` and `N` → info. `hint` and `H` → hint. Anything else, for example RuboCop's `C`, falls back to `severity`.
- **Message:** if the pattern has no `message` group, the problem has a generic message.
- **Lines:** if the pattern has no `line` group, the problem is placed on the first line of the file.

An example for ESLint's default `stylish` output, where a file name line is followed by finding lines:

```jsonc
"pattern": [
  { "regexp": "^(/\\S.*)$", "file": 1 },
  { "regexp": "^\\s+(\\d+):(\\d+)\\s+(error|warning)\\s+(.*?)\\s{2,}(\\S+)$", "line": 1, "column": 2, "severity": 3, "message": 4, "code": 5, "loop": true }
]
```

### Which problems are replaced

- If the command uses `${files}`, a run replaces only the problems in those files, and in the files whose tests ran.
- A run started outside (`results`) replaces only the problems in the files whose tests ran.
- Otherwise the command checks the whole project, as `tsc` does, and a run replaces all of the check's problems.

## Language servers

```jsonc
{
  "containerBridge.languageServers": [
    {
      "id": "ruby-lsp",
      "target": "app",
      "run": "bundle exec ruby-lsp",
      "languages": ["ruby", "erb"]
    }
  ]
}
```

| Setting | |
|---|---|
| `id` | A name. The server's output channel is `<id> [<folder>]`. |
| `target` | A name in `containerBridge.targets`. |
| `run` | The command that starts the server, run in the container from `remoteRoot`. The server must speak LSP on stdin and stdout. |
| `languages` | Language ids of the files the server handles. Only files inside the target's `localRoot` are sent to it, so two targets can each run a server for the same language. |
| `files` | Optional. A glob relative to `localRoot`, to send only some of those files. |
| `initializationOptions` | Optional. Sent as it is in the `initialize` request. |
| `settings` | Optional. The server's answer when it asks for its settings (`workspace/configuration`), looked up by section: `{ "rubyLsp": { … } }` answers the section `rubyLsp`. A section that is not there gets `null`; VS Code's own settings are not read. |

- A server starts when its folder opens, and stops when the folder closes or the server is removed from the settings. Changing a server's settings or its target restarts it. A server that exits is started again (up to 4 times in 3 minutes), and **Container Bridge: Restart Language Server** restarts one by hand. After that the server is left stopped (for example, its container was down when the folder opened): start it with the same command once the container is up.
- Paths are mapped both ways: the server sees `remoteRoot` as its root and only workspace folder, and the files at their paths in the container; locations it returns are mapped back to your files. File change events for files outside the target are not sent.
- `exec` must not allocate a TTY (`docker compose exec -T`, `kubectl exec -i`), or the LSP messages break.
- The server runs on the server's own terms: its add-ons, formatter and linters are the ones installed in the container. Features of a language extension that are not LSP (a test explorer, custom commands) are not available this way.
- Locations outside `localRoot` and `pathMaps`, such as a dependency installed only in the container, stay as paths in the container, and VS Code cannot open them.
- On stop the server gets `shutdown` and `exit`, then stdin closes. If the local process is still there a few seconds later, its process group is stopped.

For JavaScript and TypeScript there are two ways, and the project picks one:

- Install the dependencies where VS Code can read them (for example copy `node_modules` out of the image) and use VS Code's built-in TypeScript support and the ESLint and Prettier extensions. They run on the Node that comes with VS Code, so the machine needs no Node.
- Or run the servers in the container (for example `vtsls --stdio`) as language servers here. VS Code's built-in TypeScript support then also runs; turn its features off in the settings, or disable it for the workspace. Choose this when the dependencies include native binaries for the container's platform that cannot run on your machine.

## Notes

- Runs cover whole files. ▶ on one test runs the test's whole file.
- Files saved while a check runs are collected and checked when the run finishes.
- A command counts as failed when it exits with a non-zero code and prints nothing the extension can read: no JUnit or SARIF document, or no line that matches the pattern. The problems stay as they were, a notification appears, and for tests the Testing panel marks the files as errored.
- The "Container Bridge" output channel shows the commands, their stderr and their exit codes, and when language servers start and stop. The status bar shows what is running.
- Linux and macOS only, because the commands run through `sh`.

## Development

Tools come from [mise](https://mise.jdx.dev/); run `mise install` first.

```sh
npm ci
npm test                  # unit tests (formats, paths, the guard)
npm run test:integration  # the extension in a real VS Code (downloaded to .vscode-test/)
npm run typecheck
npm run build             # dist/extension.js
npm run package           # .vsix
```

The integration tests open a VS Code window, so they need a display (use `xvfb-run -a npm run test:integration` on a
server). They run on a copy of `test/integration/fixture`, a workspace whose checks run local shell commands (`exec` is
`env`) instead of a container: a test listing, a run from the Testing panel, a check run on save, and a stopped run. The
language server tests start a small server (`test/integration/fixture/lsp/server.js`, needs `node` on `PATH`) whose
`remoteRoot` is a symbolic link elsewhere, so that every path it sees has to be mapped.
`VSCODE_VERSION` picks the VS Code version (default `stable`); CI also runs them on the oldest version in `engines`.

The oldest VS Code in `engines` is 1.100: the integration tests use mocha 12, which is ESM-only and loads only where
VS Code's Node can `require()` ES modules (1.99 and older fail). `overrides` in `package.json` lift mocha's `glob` and
vsce's `minimatch` to versions without known advisories; after updating mocha or vsce, check whether they are still
needed (`npm ls <name>`, `npm audit`).

`images/screenshot.png` is taken by `sh images/screenshot/screenshot.sh` (Hyprland and grim): it opens a copy of
`images/demo` in VS Code, runs the checks and saves a file with a type error, then takes the window.

Pushing a tag `v1.2.3` (the version in `package.json`) releases: the VSIX goes to a GitHub release, to the Visual Studio
Marketplace by [Trusted Publishing](https://code.visualstudio.com/api/working-with-extensions/publishing-extension)
(a policy on the publisher `otaqq` names this repository and the workflow `release.yml`; no token), and to Open VSX
when the secret `OVSX_PAT` is set.

## License

MIT
