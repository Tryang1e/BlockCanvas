declare module "proper-lockfile" {
  interface LockOptions {
    realpath?: boolean;
    stale?: number;
    update?: number;
    retries?: number;
    lockfilePath?: string;
    onCompromised?: (error: Error) => void;
  }
  export function lock(file: string, options?: LockOptions): Promise<() => Promise<void>>;
}
