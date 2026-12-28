export interface ExecutionWorkbookData {
  executionId?: string;
  projectName?: string;
  environment?: string;
  timezone?: string;
  startTime?: string | number | Date;
  endTime?: string | number | Date;
  duration?: number;
  browser?: string;
  gitBranch?: string;
  gitCommit?: string;
  gitWorkingTreeChanges?: boolean;
  htmlReportReference?: string;
  generatedAt?: string | number | Date;
  counts?: Record<string, number>;
  businessBlockerCount?: number;
  tests?: Array<{
    id?: string;
    title?: string;
    file?: string;
    status?: string;
    duration?: number;
    steps?: Array<Record<string, unknown>>;
    errors?: Array<Record<string, unknown>>;
    attachments?: Array<{
      name?: string;
      type?: string;
      path?: string;
      exists?: boolean;
      [key: string]: unknown;
    }>;
    [key: string]: unknown;
  }>;
}

export function writeExecutionWorkbook(
  execution: ExecutionWorkbookData,
  outputDirectory: string
): Promise<string>;

export function getGitMetadata(cwd?: string): {
  branch: string;
  commit: string;
  hasWorkingTreeChanges?: boolean;
};
export function defaultOutputDirectory(environment?: string): string;
