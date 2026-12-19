import {
  FileOmegaDelegatedWorkArtifactStore,
  createOmegaInteractiveWorkerSessionFromMailboxSnapshot,
  isOmegaInteractiveWorkerSession,
  type AgentMailboxStore,
  type OmegaInteractiveWorkerSession,
} from "@future-agi/omega-core";
import { renameSync, rmSync } from "node:fs";

/**
 * What `omega delegated-work interactive-session-save` does, in the library: snapshot the mailbox
 * session as an interactive worker session in a delegated-work store. A store keeps a record per id
 * and refuses a changed record under the same id, so the file always holds exactly one record: the
 * latest snapshot (built beside it, then renamed). Recovery then never sees a stale older snapshot.
 */
export async function saveInteractiveSession(
  mailbox: AgentMailboxStore,
  mailboxSessionId: string,
  storePath: string,
  capturedAt: Date,
): Promise<OmegaInteractiveWorkerSession> {
  const snapshot = await mailbox.snapshot(mailboxSessionId);
  const session = createOmegaInteractiveWorkerSessionFromMailboxSnapshot(snapshot, {
    capturedAt: capturedAt.toISOString(),
  });
  const temp = `${storePath}.next`;
  rmSync(temp, { force: true });
  await new FileOmegaDelegatedWorkArtifactStore(temp).save({
    artifact: session,
    id: `interactive-${mailboxSessionId}`,
    source: "typedawn",
  });
  renameSync(temp, storePath);
  return session;
}

export async function loadInteractiveSessions(storePath: string): Promise<OmegaInteractiveWorkerSession[]> {
  const records = await new FileOmegaDelegatedWorkArtifactStore(storePath).list({ kind: "interactive_worker_session" });
  return records.map((record) => record.artifact).filter(isOmegaInteractiveWorkerSession);
}
