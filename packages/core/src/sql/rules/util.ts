// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type N = any;

/** Depth-first visit of every object node in a parser AST (including subquery wrappers). */
export function walk(node: N, fn: (n: N) => void): void {
  if (node === null || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const x of node) walk(x, fn);
    return;
  }
  fn(node);
  for (const v of Object.values(node)) walk(v, fn);
}

/** Every SELECT node, including CTEs, subqueries and set-operation members. */
export function selects(ast: N): N[] {
  const out: N[] = [];
  walk(ast, (n) => {
    if (n.type === 'select' && Array.isArray(n.columns)) out.push(n);
  });
  return out;
}
