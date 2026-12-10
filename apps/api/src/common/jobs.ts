/** Position of the current try within a queued job's retry budget. */
export interface AttemptInfo {
  /** 1-based number of this attempt. */
  attempt: number;
  maxAttempts: number;
}

export const isFinalAttempt = (info: AttemptInfo): boolean => info.attempt >= info.maxAttempts;

export const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err)).slice(0, 500);
