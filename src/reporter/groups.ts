import { posix } from "node:path";
import type { Plan, PlanFile } from "../plan.ts";

export const MIN_GROUP_FILES = 5;
export const MAX_GROUP_FILES = 15;

export interface PrGroup {
  /** The group id, also the last part of the branch name and the name of `prs/<group>.md`. */
  name: string;
  /** The folder the group is named after (a parent folder when tiny siblings were merged). */
  folder: string;
  branch: string;
  /** In plan order. */
  files: PlanFile[];
}

interface Bucket {
  folder: string;
  files: PlanFile[];
}

const depth = (folder: string): number => (folder === "" ? 0 : folder.split("/").length);
const lowest = (bucket: Bucket): number => Math.min(...bucket.files.map((file) => file.index));

function groupName(folder: string): string {
  return `dir-${folder === "" || folder === "." ? "root" : folder.split("/").join("__")}`;
}

/** Splits an oversized folder into near-equal chunks of at most `MAX_GROUP_FILES`, in plan order. */
function split(bucket: Bucket): Bucket[] {
  if (bucket.files.length <= MAX_GROUP_FILES) {
    return [bucket];
  }
  const parts = Math.ceil(bucket.files.length / MAX_GROUP_FILES);
  const size = Math.ceil(bucket.files.length / parts);
  return Array.from({ length: parts }, (_, part) => ({ folder: bucket.folder, files: bucket.files.slice(part * size, (part + 1) * size) }));
}

/**
 * Folder groups for the PRs, about 5 to 15 files each: one group per folder, a folder over 15 files is split,
 * folders under 5 files are merged with their small sibling folders under their parent. Deterministic from the plan.
 */
export function planGroups(plan: Plan): PrGroup[] {
  const byFolder = new Map<string, PlanFile[]>();
  for (const file of plan.files) {
    byFolder.set(file.folder, [...(byFolder.get(file.folder) ?? []), file]);
  }
  let buckets: Bucket[] = [...byFolder.entries()].flatMap(([folder, files]) => split({ folder, files }));
  for (;;) {
    const small = buckets.filter((bucket) => bucket.files.length < MIN_GROUP_FILES && bucket.folder !== "");
    const pick = small.sort((a, b) => depth(b.folder) - depth(a.folder) || lowest(a) - lowest(b))[0];
    if (pick === undefined) {
      break;
    }
    const parent = posix.dirname(pick.folder) === "." ? "" : posix.dirname(pick.folder);
    const taken = [pick];
    let count = pick.files.length;
    for (const other of buckets) {
      const near = other.folder === parent || (other.folder !== "" ? (posix.dirname(other.folder) === "." ? "" : posix.dirname(other.folder)) === parent : false);
      if (other !== pick && near && other.files.length < MIN_GROUP_FILES && count + other.files.length <= MAX_GROUP_FILES) {
        taken.push(other);
        count += other.files.length;
      }
    }
    const merged: Bucket = { folder: parent, files: taken.flatMap((bucket) => bucket.files).sort((a, b) => a.index - b.index) };
    buckets = [...buckets.filter((bucket) => !taken.includes(bucket)), merged];
  }
  buckets.sort((a, b) => lowest(a) - lowest(b));
  const totals = new Map<string, number>();
  for (const bucket of buckets) {
    totals.set(bucket.folder, (totals.get(bucket.folder) ?? 0) + 1);
  }
  const seen = new Map<string, number>();
  return buckets.map((bucket) => {
    const nth = (seen.get(bucket.folder) ?? 0) + 1;
    seen.set(bucket.folder, nth);
    const base = groupName(bucket.folder);
    const name = (totals.get(bucket.folder) ?? 1) > 1 ? `${base}-${nth}` : base;
    return { name, folder: bucket.folder, branch: `typedawn/${plan.night}/${name}`, files: bucket.files };
  });
}
