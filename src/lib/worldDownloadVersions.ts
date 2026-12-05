export const WORLD_DOWNLOAD_VERSIONS = ["1.21.11", "26.1", "26.2", "26.3"] as const;
export type WorldDownloadVersion = (typeof WORLD_DOWNLOAD_VERSIONS)[number];

export function isWorldDownloadVersion(value: unknown): value is WorldDownloadVersion {
  return typeof value === "string" && WORLD_DOWNLOAD_VERSIONS.some(version => version === value);
}
