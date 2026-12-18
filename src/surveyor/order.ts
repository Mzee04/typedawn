/** Maps each file path to the file paths it imports. Imports of unknown paths are ignored. */
export type ImportGraph = ReadonlyMap<string, readonly string[]>;

export interface OrderResult {
  /** Leaves first: a file comes after everything it imports. */
  order: string[];
  /** Import cycles (components with more than one file), each sorted by path. */
  cycles: string[][];
}

function byPath(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function cleanGraph(graph: ImportGraph): Map<string, string[]> {
  const clean = new Map<string, string[]>();
  for (const [file, imports] of graph) {
    const known = imports.filter((target) => graph.has(target) && target !== file);
    clean.set(file, [...new Set(known)].sort(byPath));
  }
  return clean;
}

class ComponentFinder {
  readonly components: string[][] = [];
  private counter = 0;
  private readonly graph: ReadonlyMap<string, readonly string[]>;
  private readonly indices = new Map<string, number>();
  private readonly lowlinks = new Map<string, number>();
  private readonly stack: string[] = [];
  private readonly onStack = new Set<string>();

  constructor(graph: ReadonlyMap<string, readonly string[]>) {
    this.graph = graph;
  }

  run(nodes: readonly string[]): void {
    for (const node of nodes) {
      if (!this.indices.has(node)) {
        this.visit(node);
      }
    }
  }

  private visit(node: string): void {
    this.indices.set(node, this.counter);
    this.lowlinks.set(node, this.counter);
    this.counter += 1;
    this.stack.push(node);
    this.onStack.add(node);
    for (const next of this.graph.get(node) ?? []) {
      this.visitEdge(node, next);
    }
    if (this.lowlinks.get(node) === this.indices.get(node)) {
      this.closeComponent(node);
    }
  }

  private visitEdge(node: string, next: string): void {
    if (!this.indices.has(next)) {
      this.visit(next);
      this.lower(node, this.lowlinks.get(next));
    } else if (this.onStack.has(next)) {
      this.lower(node, this.indices.get(next));
    }
  }

  private lower(node: string, candidate: number | undefined): void {
    const current = this.lowlinks.get(node) ?? Number.POSITIVE_INFINITY;
    this.lowlinks.set(node, Math.min(current, candidate ?? Number.POSITIVE_INFINITY));
  }

  private closeComponent(root: string): void {
    const members: string[] = [];
    let member: string | undefined;
    do {
      member = this.stack.pop();
      if (member !== undefined) {
        this.onStack.delete(member);
        members.push(member);
      }
    } while (member !== undefined && member !== root);
    this.components.push(members.sort(byPath));
  }
}

interface Condensed {
  components: string[][];
  dependencies: Set<number>[];
  dependents: number[][];
}

function condense(graph: Map<string, string[]>): Condensed {
  const finder = new ComponentFinder(graph);
  finder.run([...graph.keys()].sort(byPath));
  const components = finder.components.sort((a, b) => byPath(a[0] ?? "", b[0] ?? ""));
  const owner = new Map<string, number>();
  components.forEach((members, id) => members.forEach((member) => owner.set(member, id)));
  const dependencies = components.map(() => new Set<number>());
  const dependents = components.map((): number[] => []);
  components.forEach((members, id) => {
    for (const target of members.flatMap((member) => graph.get(member) ?? [])) {
      const targetId = owner.get(target);
      if (targetId !== undefined && targetId !== id && !dependencies[id]?.has(targetId)) {
        dependencies[id]?.add(targetId);
        dependents[targetId]?.push(id);
      }
    }
  });
  return { components, dependencies, dependents };
}

export function leavesFirstOrder(graph: ImportGraph): OrderResult {
  const { components, dependencies, dependents } = condense(cleanGraph(graph));
  const waiting = dependencies.map((set) => set.size);
  // Components are numbered by their first path, so the smallest id is the smallest path.
  const ready = new Set<number>();
  waiting.forEach((count, id) => count === 0 && ready.add(id));
  const order: string[] = [];
  while (ready.size > 0) {
    const next = Math.min(...ready);
    ready.delete(next);
    order.push(...(components[next] ?? []));
    for (const dependent of dependents[next] ?? []) {
      waiting[dependent] = (waiting[dependent] ?? 0) - 1;
      if (waiting[dependent] === 0) {
        ready.add(dependent);
      }
    }
  }
  return { order, cycles: components.filter((members) => members.length > 1) };
}
