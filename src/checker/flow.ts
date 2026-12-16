// Control-flow analysis for Typed BSL bodies.
//
// A lightweight, statement-oriented flow model:
//  * narrowing of variable types by conditions, propagated through the body
//    (including early exits such as `Если x = Неопределено Тогда Возврат;`);
//  * definite assignment (`переменная используется до присваивания`);
//  * unreachable code after an unconditional exit.

import type * as A from "../ast/nodes.js";
import type { Type } from "../types/types.js";

export interface VarState {
  type: Type;
  /** Assigned on every reachable path reaching this point. */
  assigned: boolean;
}

export interface FlowState {
  /** Keyed by lowercased variable name. */
  vars: Map<string, VarState>;
  /**
   * Уточнения по путям-свойствам (`Объект.Свойство`), собранные при сужении
   * условий: ключ — «объект.свойство» в нижнем регистре.
   */
  paths?: Map<string, PropState>;
  reachable: boolean;
}

export interface PropState {
  /** Тип свойства после сужения (например, без `Неопределено`). */
  type: Type;
  assigned: boolean;
}

export function cloneState(s: FlowState): FlowState {
  const vars = new Map<string, VarState>();
  for (const [k, v] of s.vars) vars.set(k, { type: v.type, assigned: v.assigned });
  const paths = new Map<string, PropState>();
  for (const [k, v] of s.paths ?? []) paths.set(k, { type: v.type, assigned: v.assigned });
  return { vars, paths, reachable: s.reachable };
}

/**
 * Join two states at a merge point. A variable's type is the union of both
 * sides; it is definitely assigned only when both sides assigned it.
 * A variable present on one side only is not definitely assigned.
 */
export function mergeStates(
  a: FlowState,
  b: FlowState,
  union: (xs: Type[]) => Type,
): FlowState {
  const vars = new Map<string, VarState>();
  const keys = new Set([...a.vars.keys(), ...b.vars.keys()]);
  for (const k of keys) {
    const va = a.vars.get(k);
    const vb = b.vars.get(k);
    if (!va || !vb) {
      const present = va ?? vb!;
      vars.set(k, { type: present.type, assigned: false });
      continue;
    }
    vars.set(k, {
      type: union([va.type, vb.type]),
      assigned: va.assigned && vb.assigned,
    });
  }
  // Сужения путей/вызовов: сохраняем, если обе ветви дают одно и то же
  // сужение (иначе путь не сужен).
  const paths = new Map<string, PropState>();
  const pa = a.paths ?? new Map<string, PropState>();
  const pb = b.paths ?? new Map<string, PropState>();
  for (const [k, va] of pa) {
    const vb = pb.get(k);
    if (vb) paths.set(k, { type: union([va.type, vb.type]), assigned: va.assigned && vb.assigned });
  }
  return { vars, paths, reachable: a.reachable || b.reachable };
}

export function makeState(initial?: Iterable<[string, VarState]>): FlowState {
  const vars = new Map<string, VarState>();
  if (initial) for (const [k, v] of initial) vars.set(k, { type: v.type, assigned: v.assigned });
  return { vars, reachable: true };
}

/** True when executing this statement cannot fall through to the next one. */
export function statementExits(stmt: A.Statement): boolean {
  switch (stmt.kind) {
    case "ReturnStatement":
    case "BreakStatement":
    case "ContinueStatement":
      return true;
    case "IfStatement": {
      const branchesExit = stmt.branches.every((b) => bodyExits(b.body));
      const elseExits = stmt.elseBody ? bodyExits(stmt.elseBody) : false;
      return branchesExit && elseExits;
    }
    case "TryStatement":
      // Conservative: both the try and the catch body must exit.
      return bodyExits(stmt.tryBody) && bodyExits(stmt.catchBody);
    default:
      return false;
  }
}

/** True when the body always terminates execution (no fall-through). */
export function bodyExits(body: A.Statement[]): boolean {
  for (const s of body) {
    if (statementExits(s)) return true;
  }
  return false;
}
