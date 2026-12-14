import type { RawTestCase, TestStatus } from './types';

/** One TeamCity service message: `##teamcity[name key='value' …]`. */
export interface ServiceMessage {
  name: string;
  attributes: Record<string, string>;
}

const START = '##teamcity[';
/** Joins the parts of an id. Not NUL: VS Code refuses a test item id with it. */
const SEP = '\u001f';
/** A longer duration is not a duration: rspec-teamcity 1.1.1 writes a time since the epoch there. */
const MAX_DURATION_MS = 24 * 60 * 60 * 1000;

/**
 * Reads the message on a line of output, or undefined when there is none. Spaces around `=` are allowed, as
 * rspec-teamcity writes them; a message with a single value (`##teamcity[name 'value']`) is not one about a test.
 */
export function parseServiceMessage(line: string): ServiceMessage | undefined {
  const at = line.indexOf(START);
  if (at < 0) return undefined;
  const text = line.slice(at + START.length);
  const head = /^([A-Za-z][\w.]*)/.exec(text);
  if (!head) return undefined;
  const attributes: Record<string, string> = {};
  const attribute = /\s*([\w.-]+)\s*=\s*'((?:\|.|[^|'])*)'/y;
  let i = head[0].length;
  for (;;) {
    attribute.lastIndex = i;
    const m = attribute.exec(text);
    if (!m) break;
    attributes[m[1]] = unescape(m[2]);
    i = attribute.lastIndex;
  }
  if (!/^\s*\]/.test(text.slice(i))) return undefined;
  return { name: head[1], attributes };
}

const ESCAPES: Record<string, string> = { n: '\n', r: '\r', "'": "'", '|': '|', '[': '[', ']': ']', x: '\u0085', l: ' ', p: ' ' };

function unescape(value: string): string {
  return value.replace(/\|(0x[0-9a-fA-F]{4}|u[0-9a-fA-F]{4}|.)/g, (all, e: string) => {
    if (e.length === 5 || e.length === 6) return String.fromCharCode(Number.parseInt(e.slice(-4), 16));
    return ESCAPES[e] ?? all;
  });
}

/** A test that has started and not finished yet. */
interface Running {
  name: string;
  suites: string[];
  /** Files of the suites' location hints, innermost first. */
  suiteFiles: string[];
  file?: string;
  line?: number;
  flowFile?: string;
  status: TestStatus;
  message?: string;
}

/**
 * Reads TeamCity service messages from output that arrives in pieces, and gives each test when it finishes.
 * Messages are paired by flow id and name, as tests may run at the same time (parallel processes, or a runner that
 * writes a flow per file). Path hints: the test's location hint, the flow id when it is a path, then the suites.
 */
export class TeamcityStream {
  private rest = '';
  private readonly running = new Map<string, Running>();
  private readonly suites = new Map<string, { name: string; file?: string }[]>();

  /** Reads the text that arrived; a line that is not complete yet waits for the next push. */
  push(text: string): RawTestCase[] {
    const lines = (this.rest + text).split('\n');
    this.rest = lines.pop() ?? '';
    const out: RawTestCase[] = [];
    for (const line of lines) {
      const message = parseServiceMessage(line.replace(/\r$/, ''));
      if (message) this.handle(message, out);
    }
    return out;
  }

  private handle({ name, attributes: a }: ServiceMessage, out: RawTestCase[]): void {
    const flow = a.flowId ?? '';
    const suites = this.suites.get(flow) ?? [];
    const key = `${flow}${SEP}${a.name ?? ''}`;
    switch (name) {
      case 'testSuiteStarted':
        this.suites.set(flow, [...suites, { name: a.name ?? '', file: location(a.locationHint).file }]);
        return;
      case 'testSuiteFinished':
        this.suites.set(flow, suites.slice(0, -1));
        return;
      case 'testStarted': {
        const { file, line } = location(a.locationHint);
        this.running.set(key, { ...this.started(a.name, flow, suites), file, line });
        return;
      }
      case 'testFailed':
      case 'testIgnored': {
        const test = this.running.get(key);
        const detail = [a.message, a.details].filter(Boolean).join('\n\n') || undefined;
        if (!test) {
          if (name === 'testIgnored') out.push(this.result(this.started(a.name, flow, suites), 'skipped', detail, undefined));
          return;
        }
        test.status = name === 'testFailed' ? 'failed' : 'skipped';
        test.message = detail;
        return;
      }
      case 'testFinished': {
        const test = this.running.get(key) ?? this.started(a.name, flow, suites);
        this.running.delete(key);
        out.push(this.result(test, test.status, test.message, Number.parseFloat(a.duration ?? '')));
        return;
      }
    }
  }

  private started(name: string | undefined, flow: string, suites: { name: string; file?: string }[]): Running {
    const suiteFiles = suites.map((s) => s.file).filter((f): f is string => !!f).reverse();
    return { name: name ?? '', suites: suites.map((s) => s.name), suiteFiles, flowFile: pathLike(flow), status: 'passed' };
  }

  private result(test: Running, status: TestStatus, message: string | undefined, duration: number | undefined): RawTestCase {
    const fileHints = [...new Set([test.file, test.flowFile, ...test.suiteFiles, ...test.suites].filter((h): h is string => !!h))];
    return {
      id: [test.file ?? test.flowFile ?? '', ...test.suites, test.name].join(SEP),
      name: test.name,
      fileHints,
      line: test.line,
      status,
      durationMs: duration !== undefined && Number.isFinite(duration) && duration >= 0 && duration < MAX_DURATION_MS ? duration : undefined,
      message,
    };
  }
}

/** The file and line of a `file://` location hint (`file:///app/spec/a_spec.rb:12`); other schemes give nothing. */
function location(hint: string | undefined): { file?: string; line?: number } {
  const m = hint ? /^file:\/\/(\/.*?)(?::(\d+))?$/.exec(hint) : null;
  if (!m) return {};
  return { file: m[1], line: m[2] ? Number.parseInt(m[2], 10) : undefined };
}

function pathLike(flow: string): string | undefined {
  return flow.includes('/') ? flow : undefined;
}
