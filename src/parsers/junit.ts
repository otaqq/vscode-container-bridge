import type { RawTestCase, TestStatus } from './types';
import { parseXml, type XmlElement } from './xml';

/**
 * Reads a JUnit XML report. Path hints for each case come from `file` on the case or its suites, then the class
 * name, then the suite names; which one is a file is decided later, against the files that exist.
 */
export function parseJunit(output: string): RawTestCase[] | undefined {
  const at = output.search(/<\?xml|<testsuites?[\s/>]/);
  const root = at < 0 ? undefined : parseXml(output.slice(at));
  if (!root || (root.name !== 'testsuites' && root.name !== 'testsuite')) return undefined;
  const cases: RawTestCase[] = [];
  walk(root, [], cases);
  return uniqueIds(cases);
}

/** Joins the parts of an id. Not NUL: VS Code refuses a test item id with it. */
const SEP = '\u001f';

/** Cases with the same suite, class and name (a name written twice in a file) get `#2`, `#3`… after the first. */
function uniqueIds(cases: RawTestCase[]): RawTestCase[] {
  const seen = new Map<string, number>();
  return cases.map((c) => {
    const n = (seen.get(c.id) ?? 0) + 1;
    seen.set(c.id, n);
    return n === 1 ? c : { ...c, id: `${c.id}${SEP}#${n}` };
  });
}

function walk(element: XmlElement, suites: XmlElement[], out: RawTestCase[]): void {
  for (const child of element.children) {
    if (child.name === 'testsuite' || child.name === 'testsuites') walk(child, [...suites, child], out);
    else if (child.name === 'testcase') out.push(testCase(child, suites));
  }
}

function testCase(tc: XmlElement, suites: XmlElement[]): RawTestCase {
  const a = tc.attributes;
  const name = a.name ?? '';
  const classname = a.classname ?? '';
  const suiteNames = suites.map((s) => s.attributes.name).filter((n): n is string => !!n).reverse();
  const suiteFiles = suites.map((s) => s.attributes.file).filter((f): f is string => !!f).reverse();
  const fileHints = unique([a.file, ...suiteFiles, classname, ...suiteNames].filter((h): h is string => !!h));

  const failure = tc.children.find((c) => c.name === 'failure');
  const error = tc.children.find((c) => c.name === 'error');
  const skipped = tc.children.find((c) => c.name === 'skipped');
  const problem = failure ?? error;
  const status: TestStatus = failure ? 'failed' : error ? 'errored' : skipped ? 'skipped' : 'passed';
  const time = Number.parseFloat(a.time ?? '');
  const line = Number.parseInt(a.line ?? '', 10);

  return {
    id: [suiteNames[0] ?? '', classname, name].join(SEP),
    name,
    fileHints,
    line: Number.isFinite(line) ? line : undefined,
    status,
    durationMs: Number.isFinite(time) ? time * 1000 : undefined,
    message: problem ? message(problem) : skipped?.attributes.message,
  };
}

function message(e: XmlElement): string {
  const text = e.text.trim();
  const short = e.attributes.message?.trim();
  if (!text) return short || e.attributes.type || 'failed';
  if (short && !text.includes(short)) return `${short}\n\n${text}`;
  return text;
}

function unique(xs: string[]): string[] {
  return [...new Set(xs)];
}
