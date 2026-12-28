/** R2 layout from DESIGN.md ("Storage"). Shared so the content Worker reads what the app Worker writes. */

export type ManifestEntry = {
  /** Lowercase hex SHA-256 of the file's bytes, which is also its blob name. */
  hash: string;
  size: number;
  contentType: string;
  /** Only for a file rendered at publish: the path of the file it was rendered from. */
  source?: string;
};

export type Manifest = {
  /** Path inside the artifact -> file. */
  files: Record<string, ManifestEntry>;
};

/** Everything of one artifact is under this. The slash matters: "red-fox" is also the start of "red-fox-2". */
export function artifactPrefix(contentId: string): string {
  return `c/${contentId}/`;
}

export function blobKey(contentId: string, hash: string): string {
  return `c/${contentId}/blobs/${hash}`;
}

export function manifestKey(contentId: string, versionId: string): string {
  return `c/${contentId}/versions/${versionId}/manifest.json`;
}

/** Where an uploaded file waits to be published. A lifecycle rule on the bucket deletes it after a day. */
export function uploadKey(uploadId: string): string {
  return `uploads/${uploadId}`;
}

/** An object here, whatever it contains, means the artifact is deleted or taken down, and must not be served. */
export function deletedKey(contentId: string): string {
  return `c/${contentId}/deleted`;
}
