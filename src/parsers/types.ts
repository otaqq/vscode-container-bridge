export type TestStatus = 'passed' | 'failed' | 'errored' | 'skipped';

/** One test case as a report gives it, before it is placed in a local file. */
export interface RawTestCase {
  /** Unique within the report. */
  id: string;
  name: string;
  /** Path hints from the report, most specific first: a file attribute, a class name, a suite name. */
  fileHints: string[];
  line?: number;
  status: TestStatus;
  durationMs?: number;
  message?: string;
}

/** A test case placed in a local file (absolute path) when that could be found. Lines are 1-based. */
export interface TestCaseResult extends Omit<RawTestCase, 'fileHints'> {
  file?: string;
  failureLine?: number;
}

export type Severity = 'error' | 'warning' | 'info' | 'hint';

/** A problem in a file. The path is local and absolute; lines and columns are 1-based. */
export interface Problem {
  file: string;
  line?: number;
  column?: number;
  endLine?: number;
  endColumn?: number;
  severity: Severity;
  message: string;
  code?: string;
}
