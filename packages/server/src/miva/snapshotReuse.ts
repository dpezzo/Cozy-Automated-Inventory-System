import { getRepository } from "../db";
import { storedFileExists } from "../storage/fileStorage";
import type { UploadResult } from "../domain/uploadService";
import { pullMivaSnapshotFromApi } from "./mivaProducts";

/** Within this long, a Miva pull is reused by automatic runs instead of pulling again (Cale, 2026-12-18). */
export const SNAPSHOT_REUSE_MS = 60 * 60 * 1000;

/**
 * For automatic (autopilot and scheduled download) runs: reuse the newest API
 * pull of the active Miva store if it is under an hour old, otherwise pull a
 * fresh one. Several vendor files arriving close together then share one pull.
 * The manual "Pull" buttons always pull.
 */
export async function pullMivaSnapshotUnlessRecent(userId: string, now: Date = new Date()): Promise<UploadResult> {
  const repo = getRepository();
  const site = await repo.getMivaActiveSite();
  const since = new Date(now.getTime() - SNAPSHOT_REUSE_MS).toISOString();
  const recent = (await repo.listFiles("miva_snapshot", since)).find(
    (f) => f.sourceSite === site && storedFileExists(f.storagePath),
  );
  if (recent) return { file: recent, duplicateOf: null };
  return pullMivaSnapshotFromApi(userId);
}
