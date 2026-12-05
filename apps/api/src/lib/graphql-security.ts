import {
  Kind,
  type DocumentNode,
  type FieldNode,
  type FragmentDefinitionNode,
  type SelectionSetNode,
} from 'graphql';
import { invalidInput } from './errors.js';

export const MAX_QUERY_DEPTH = 8;
export const MAX_QUERY_COST = 500;
export const MAX_ALIAS_AMPLIFICATION = 20;

/** Per-deployment overrides; omitted values keep the constants above. */
export interface QueryLimitOptions {
  maxCost?: number;
  /** Production turns this off so clients cannot enumerate the schema. Defaults to allowed. */
  allowIntrospection?: boolean;
}

const EXPENSIVE_FIELDS = new Set(['taskSummary', 'tasks', 'organizations', 'projects', 'members']);

interface AnalysisState {
  maxDepth: number;
  cost: number;
  maxCost: number;
  allowIntrospection: boolean;
  expensiveAliases: number;
}

function getNumericFirstArg(field: FieldNode): number | null {
  const firstArg = field.arguments?.find((arg) => arg.name.value === 'first');
  if (!firstArg) return null;
  if (firstArg.value.kind === Kind.INT) {
    return Number.parseInt(firstArg.value.value, 10);
  }
  return null;
}

function walkSelectionSet(
  selectionSet: SelectionSetNode | undefined,
  fragments: Map<string, FragmentDefinitionNode>,
  depth: number,
  multiplier: number,
  state: AnalysisState,
): void {
  if (!selectionSet) return;
  if (depth > state.maxDepth) {
    state.maxDepth = depth;
  }
  if (state.maxDepth > MAX_QUERY_DEPTH) {
    throw invalidInput(`Query depth ${state.maxDepth} exceeds limit of ${MAX_QUERY_DEPTH}`);
  }

  for (const selection of selectionSet.selections) {
    if (selection.kind === Kind.FIELD) {
      const name = selection.name.value;
      const firstVal = getNumericFirstArg(selection);
      const boundedFirst = firstVal && firstVal > 0 ? Math.min(firstVal, 100) : 1;

      // why: implemented on the AST instead of graphql-js's validation rule, which breaks when
      // the workspace loads two `graphql` realms (the rule does instanceof checks on types).
      if (!state.allowIntrospection && (name === '__schema' || name === '__type')) {
        throw invalidInput('GraphQL introspection is not allowed');
      }

      if (EXPENSIVE_FIELDS.has(name)) {
        state.expensiveAliases += 1;
        if (state.expensiveAliases > MAX_ALIAS_AMPLIFICATION) {
          throw invalidInput(
            `Query exceeds maximum expensive-field/alias limit (${MAX_ALIAS_AMPLIFICATION})`,
          );
        }
      }

      const fieldWeight = name === 'taskSummary' ? 25 : name === 'totalCount' ? 10 : 1;
      state.cost += fieldWeight * multiplier;
      if (state.cost > state.maxCost) {
        throw invalidInput(`Query complexity exceeds limit of ${state.maxCost}`);
      }

      const nextMultiplier = firstVal
        ? Math.min(multiplier * Math.ceil(boundedFirst / 10), 100)
        : multiplier;
      walkSelectionSet(selection.selectionSet, fragments, depth + 1, nextMultiplier, state);
    } else if (selection.kind === Kind.INLINE_FRAGMENT) {
      walkSelectionSet(selection.selectionSet, fragments, depth, multiplier, state);
    } else if (selection.kind === Kind.FRAGMENT_SPREAD) {
      const fragment = fragments.get(selection.name.value);
      if (fragment) {
        walkSelectionSet(fragment.selectionSet, fragments, depth, multiplier, state);
      }
    }
  }
}

/**
 * Validates parsed GraphQL operations against depth, alias-amplification, and static cost limits
 * before execution.
 */
export function validateQueryLimits(document: DocumentNode, options: QueryLimitOptions = {}): void {
  const fragments = new Map<string, FragmentDefinitionNode>();
  for (const def of document.definitions) {
    if (def.kind === Kind.FRAGMENT_DEFINITION) {
      fragments.set(def.name.value, def);
    }
  }

  const state: AnalysisState = {
    maxDepth: 0,
    cost: 0,
    maxCost: options.maxCost ?? MAX_QUERY_COST,
    allowIntrospection: options.allowIntrospection ?? true,
    expensiveAliases: 0,
  };
  for (const def of document.definitions) {
    if (def.kind === Kind.OPERATION_DEFINITION) {
      walkSelectionSet(def.selectionSet, fragments, 1, 1, state);
    }
  }
}
