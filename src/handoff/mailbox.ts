import {
  FileAgentMailboxStore,
  supersededAgentMailboxDeliveryIds,
  type AgentMailboxDelivery,
  type AgentMailboxStore,
  type AgentReference,
} from "@future-agi/omega-core";
import type { RunPaths } from "../paths.ts";
import { saveInteractiveSession } from "./sessions.ts";

export const SURVEYOR: AgentReference = { id: "agent:surveyor", kind: "agent" };
export const CONVERTER: AgentReference = { id: "agent:converter", kind: "agent" };
export const VERIFIER: AgentReference = { id: "agent:verifier", kind: "agent" };
export const REPORTER: AgentReference = { id: "agent:reporter", kind: "agent" };

export const MAILBOX_OBJECTIVE = "Type tonight's planned files";
const DEFAULT_LEASE_MS = 900_000;

export function mailboxSessionId(night: string): string {
  return `typedawn-${night}`;
}

export interface Verdict {
  ok: boolean;
  summary: string;
  /** Ledger seq numbers that back the verdict; the acknowledgement carries them as `ledger:<seq>`. */
  evidenceSeqs: number[];
}

export interface NightMailboxOptions {
  now?: () => Date;
  leaseMs?: number;
}

/** One mailbox session per night; one thread per file, thread id = file path. */
export class NightMailbox {
  readonly store: AgentMailboxStore;
  readonly sessionId: string;
  private readonly paths: RunPaths;
  private readonly night: string;
  private readonly now: () => Date;
  private readonly leaseMs: number;

  constructor(paths: RunPaths, night: string, options: NightMailboxOptions = {}) {
    this.paths = paths;
    this.night = night;
    this.store = new FileAgentMailboxStore(paths.mailbox);
    this.sessionId = mailboxSessionId(night);
    this.now = options.now ?? (() => new Date());
    this.leaseMs = options.leaseMs ?? DEFAULT_LEASE_MS;
  }

  async open(): Promise<void> {
    if ((await this.store.getSession(this.sessionId)) !== undefined) {
      return;
    }
    await this.store.saveSession({
      id: this.sessionId,
      objective: MAILBOX_OBJECTIVE,
      createdAt: this.now().toISOString(),
      participants: [
        { endpoint: SURVEYOR, role: "main" },
        { endpoint: CONVERTER, role: "worker" },
        { endpoint: VERIFIER, role: "reviewer" },
        { endpoint: REPORTER, role: "observer" },
      ],
    });
    await this.snapshot();
  }

  /** Snapshot after every turn, so recovery always has a saved session to read. */
  async snapshot(): Promise<void> {
    await saveInteractiveSession(this.store, this.sessionId, this.paths.delegatedWork, this.now());
  }

  async deliveriesOf(path: string): Promise<AgentMailboxDelivery[]> {
    return this.store.listDeliveries({ sessionId: this.sessionId, threadId: path });
  }

  /** Open delegations of a thread, not counting originals that recovery re-delivered as a copy. */
  async openDelegations(path: string): Promise<AgentMailboxDelivery[]> {
    const all = await this.store.listDeliveries({ sessionId: this.sessionId, threadId: path, intent: "delegation" });
    const superseded = supersededAgentMailboxDeliveryIds(all);
    return all.filter(
      (delivery) => (delivery.status === "queued" || delivery.status === "claimed") && !superseded.has(delivery.id),
    );
  }

  /** 1. `agent:surveyor` delegates the file, unless an open delegation exists: then that one is reused. */
  async delegate(path: string): Promise<AgentMailboxDelivery> {
    const open = (await this.openDelegations(path))[0];
    if (open !== undefined) {
      return open;
    }
    const at = this.now().toISOString();
    const delivery = await this.store.appendDelivery({
      id: `${this.sessionId}:${path}:delegation:${(await this.deliveriesOf(path)).length}`,
      sessionId: this.sessionId,
      threadId: path,
      requiresAck: true,
      createdAt: at,
      message: { from: SURVEYOR, to: CONVERTER, intent: "delegation", content: `type ${path}`, timestamp: at },
    });
    await this.snapshot();
    return delivery;
  }

  /** 2. `agent:converter` claims the open delegation with a lease and sends a `status` note. */
  async claim(path: string): Promise<AgentMailboxDelivery> {
    const open = (await this.openDelegations(path))[0];
    if (open === undefined) {
      throw new Error(`No open delegation for ${path}`);
    }
    let claimed: AgentMailboxDelivery | undefined = open;
    if (open.status === "queued") {
      claimed = await this.store.claimNextDelivery(
        { sessionId: this.sessionId, threadId: path, toId: CONVERTER.id, intent: "delegation", statuses: ["queued"] },
        CONVERTER,
        { leaseMs: this.leaseMs, now: this.now().toISOString() },
      );
      if (claimed === undefined) {
        throw new Error(`Could not claim the delegation for ${path}`);
      }
    }
    await this.note(path, CONVERTER, SURVEYOR, `started ${path}`);
    return claimed;
  }

  /** 3. The converter hands its result to `agent:verifier` on the same thread. */
  async handoff(path: string, summary: string): Promise<AgentMailboxDelivery> {
    const id = `${this.sessionId}:${path}:handoff`;
    const existing = await this.store.getDelivery(id);
    if (existing !== undefined) {
      return existing;
    }
    const at = this.now().toISOString();
    const delivery = await this.store.appendDelivery({
      id,
      sessionId: this.sessionId,
      threadId: path,
      requiresAck: true,
      createdAt: at,
      message: { from: CONVERTER, to: VERIFIER, intent: "handoff", content: summary, timestamp: at },
    });
    await this.snapshot();
    return delivery;
  }

  /**
   * 4. The verdict is acknowledged with evidence refs, the delegation is closed, originals that
   * recovery superseded are closed, and a `status` note goes back to the surveyor.
   */
  async acknowledge(path: string, verdict: Verdict): Promise<void> {
    const at = this.now().toISOString();
    const evidenceRefs = verdict.evidenceSeqs.map((seq) => `ledger:${seq}`);
    const handoff = await this.store.getDelivery(`${this.sessionId}:${path}:handoff`);
    if (handoff !== undefined && handoff.status !== "acknowledged") {
      await this.store.acknowledgeDelivery(handoff.id, {
        status: verdict.ok ? "handled" : "declined",
        by: VERIFIER,
        at,
        summary: verdict.summary,
        evidenceRefs,
      });
    }
    const all = await this.store.listDeliveries({ sessionId: this.sessionId, threadId: path, intent: "delegation" });
    const superseded = supersededAgentMailboxDeliveryIds(all);
    const copy = all.find((delivery) => delivery.status === "claimed" && !superseded.has(delivery.id));
    if (copy !== undefined) {
      await this.store.acknowledgeDelivery(copy.id, {
        status: verdict.ok ? "handled" : "declined",
        by: CONVERTER,
        at,
        summary: verdict.summary,
        evidenceRefs,
      });
    }
    for (const original of all.filter((delivery) => superseded.has(delivery.id) && delivery.status !== "acknowledged")) {
      const replacement = all.find((delivery) => delivery.parentDeliveryId === original.id);
      await this.store.acknowledgeDelivery(original.id, {
        status: "handled",
        by: CONVERTER,
        at,
        summary: `superseded by ${replacement?.id ?? "its re-delivered copy"}`,
      });
    }
    await this.note(path, CONVERTER, SURVEYOR, `${verdict.ok ? "accepted" : "rejected"} ${path}: ${verdict.summary}`);
  }

  /** A `status` note: it needs no acknowledgement, and the receiver marks it received so it never stays open. */
  private async note(path: string, from: AgentReference, to: AgentReference, text: string): Promise<void> {
    const at = this.now().toISOString();
    const delivery = await this.store.appendDelivery({
      sessionId: this.sessionId,
      threadId: path,
      requiresAck: false,
      createdAt: at,
      message: { from, to, intent: "status", content: text, timestamp: at },
    });
    await this.store.acknowledgeDelivery(delivery.id, { status: "received", by: to, at });
    await this.snapshot();
  }
}
