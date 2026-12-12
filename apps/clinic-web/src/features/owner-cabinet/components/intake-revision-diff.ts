import type { components } from "@vetdietderm/api-contract";

type Flow = components["schemas"]["IntakeFlow"];
type Step = components["schemas"]["IntakeStep"];
type Choice = "local" | "server";
type Choices = Readonly<Record<string, Choice>>;
type StepField = "name" | "action" | "text" | "label" | "target";
type OptionValue = { text: string; target: string };

const stepFields = ["name", "action", "text", "label", "target"] as const satisfies readonly StepField[];

export type RevisionConflict =
  | {
    kind: "field";
    id: string;
    field: "entry" | "first" | StepField;
    stepId?: string;
    index?: number;
    local: string;
    server: string;
  }
  | { kind: "step"; id: string; stepId: string; local: Step | null; server: Step | null }
  | { kind: "option"; id: string; stepId: string; index: number; local: OptionValue | null; server: OptionValue | null };

export type IntakeCopy = RevisionConflict & { blocked?: boolean; applyServer: (flow: Flow) => Flow };

type Build = {
  choices: Choices | null;
  conflicts: RevisionConflict[];
  blocked: boolean;
};

function text(value: string | undefined) {
  return value ?? "";
}

function optionsOf(step: Step | undefined): OptionValue[] {
  return (step?.options ?? []).map(option => ({ text: option.text, target: text(option.target) }));
}

function sameOptions(left: readonly OptionValue[], right: readonly OptionValue[]) {
  return left.length === right.length && left.every((option, index) =>
    option.text === right[index]?.text && option.target === right[index]?.target);
}

function stepEquals(left: Step, right: Step) {
  return stepFields.every(field => text(left[field]) === text(right[field])) && sameOptions(optionsOf(left), optionsOf(right));
}

function stepIds(...flows: Flow[]) {
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const flow of flows) {
    for (const id of Object.keys(flow.steps)) {
      if (seen.has(id)) continue;
      seen.add(id);
      ids.push(id);
    }
  }
  return ids;
}

function referencesStep(flow: Flow, stepId: string) {
  if (flow.first === stepId) return true;
  return Object.values(flow.steps).some(step => text(step.target) === stepId
    || (step.options ?? []).some(option => text(option.target) === stepId));
}

function assignField(step: Step, field: StepField, value: string): Step {
  if (field === "action") return { ...step, action: value as Step["action"] };
  return { ...step, [field]: value };
}

function picked(base: string, local: string, server: string) {
  if (local === server || server === base) return local;
  if (local === base) return server;
  return undefined;
}

function remember(build: Build, conflict: RevisionConflict) {
  build.conflicts.push(conflict);
  const choice = build.choices?.[conflict.id];
  if (!choice) {
    build.blocked = true;
    return undefined;
  }
  return choice;
}

function resolveScalar(build: Build, conflict: Extract<RevisionConflict, { kind: "field" }>, base: string | undefined) {
  const auto = base === undefined ? (conflict.local === conflict.server ? conflict.local : undefined) : picked(base, conflict.local, conflict.server);
  if (auto !== undefined) return auto;
  const choice = remember(build, conflict);
  if (!choice) return undefined;
  return choice === "local" ? conflict.local : conflict.server;
}

function resolveOptions(build: Build, stepId: string, base: OptionValue[], local: OptionValue[], server: OptionValue[]) {
  if (sameOptions(local, server) || sameOptions(server, base)) return local.map(option => ({ ...option }));
  if (sameOptions(local, base)) return server.map(option => ({ ...option }));
  const merged: OptionValue[] = [];
  const count = Math.max(base.length, local.length, server.length);
  for (let index = 0; index < count; index += 1) {
    const baseOption = base[index];
    const localOption = local[index];
    const serverOption = server[index];
    if (localOption && serverOption) {
      const textValue = resolveScalar(build, {
        kind: "field", id: `step:${stepId}:option:${index}:text`, field: "text", stepId, index,
        local: localOption.text, server: serverOption.text,
      }, baseOption?.text);
      const targetValue = resolveScalar(build, {
        kind: "field", id: `step:${stepId}:option:${index}:target`, field: "target", stepId, index,
        local: localOption.target, server: serverOption.target,
      }, baseOption?.target);
      merged.push({ text: textValue ?? localOption.text, target: targetValue ?? localOption.target });
      continue;
    }
    if (!localOption && !serverOption) continue;
    const keeper = localOption ?? serverOption;
    if (!baseOption && keeper) {
      merged.push({ ...keeper });
      continue;
    }
    if (keeper && baseOption && keeper.text === baseOption.text && keeper.target === baseOption.target) continue;
    const choice = remember(build, {
      kind: "option", id: `step:${stepId}:option:${index}`, stepId, index,
      local: localOption ? { ...localOption } : null,
      server: serverOption ? { ...serverOption } : null,
    });
    const chosen = choice === "local" ? localOption : choice === "server" ? serverOption : undefined;
    if (chosen) merged.push({ ...chosen });
  }
  return merged;
}

function mergePresentStep(build: Build, stepId: string, base: Step | undefined, local: Step, server: Step) {
  let step = structuredClone(local);
  for (const field of stepFields) {
    const value = resolveScalar(build, {
      kind: "field", id: `step:${stepId}:${field}`, field, stepId,
      local: text(local[field]), server: text(server[field]),
    }, base ? text(base[field]) : undefined);
    if (value !== undefined && text(step[field]) !== value) step = assignField(step, field, value);
  }
  const options = resolveOptions(build, stepId, base ? optionsOf(base) : [], optionsOf(local), optionsOf(server));
  if (!sameOptions(optionsOf(step), options)) step = { ...step, options };
  return step;
}

function repairDeletedStepLinks(flow: Flow, deleted: ReadonlyMap<string, Flow>) {
  function replacement(target: string, pick: (source: Flow) => string | undefined) {
    const source = deleted.get(target);
    if (!source) return target;
    const alternative = pick(source);
    return alternative && flow.steps[alternative] ? alternative : "";
  }
  flow.first = replacement(flow.first, source => source.first);
  for (const [id, step] of Object.entries(flow.steps)) {
    if (step.target && deleted.has(step.target)) step.target = replacement(step.target, source => source.steps[id]?.target);
    step.options?.forEach((option, index) => {
      if (option.target && deleted.has(option.target)) {
        option.target = replacement(option.target, source => source.steps[id]?.options?.[index]?.target);
      }
    });
  }
}

function walk(baseline: Flow, local: Flow, server: Flow, choices: Choices | null) {
  const build: Build = { choices, conflicts: [], blocked: false };
  const entry = resolveScalar(build, {
    kind: "field", id: "entry", field: "entry", local: text(local.entry), server: text(server.entry),
  }, text(baseline.entry));
  const first = resolveScalar(build, {
    kind: "field", id: "first", field: "first", local: local.first, server: server.first,
  }, baseline.first);
  const steps: Flow["steps"] = {};
  const deleted = new Map<string, Flow>();
  for (const stepId of stepIds(baseline, local, server)) {
    const baseStep = baseline.steps[stepId];
    const localStep = local.steps[stepId];
    const serverStep = server.steps[stepId];
    if (localStep && serverStep) {
      steps[stepId] = mergePresentStep(build, stepId, baseStep, localStep, serverStep);
      continue;
    }
    if (!localStep && !serverStep) continue;
    const keeper = (localStep ?? serverStep)!;
    const keeperFlow = localStep ? local : server;
    if (!baseStep) {
      steps[stepId] = structuredClone(keeper);
      continue;
    }
    if (!stepEquals(keeper, baseStep) || referencesStep(keeperFlow, stepId)) {
      const choice = remember(build, {
        kind: "step", id: `step:${stepId}:presence`, stepId,
        local: localStep ? structuredClone(localStep) : null,
        server: serverStep ? structuredClone(serverStep) : null,
      });
      const chosen = choice === "local" ? localStep : choice === "server" ? serverStep : undefined;
      if (chosen) steps[stepId] = structuredClone(chosen);
      else if (choice) deleted.set(stepId, choice === "local" ? local : server);
      continue;
    }
  }
  const flow: Flow = { entry: entry ?? text(local.entry), first: first ?? local.first, steps };
  if (deleted.size) repairDeletedStepLinks(flow, deleted);
  return { conflicts: build.conflicts, flow: build.blocked ? null : flow };
}

export function diffIntakeRevision(baseline: Flow, local: Flow, server: Flow) {
  return {
    conflicts: walk(baseline, local, server, null).conflicts,
    merged(choices: Choices) {
      return walk(baseline, local, server, choices).flow;
    },
  };
}

function replaceStep(flow: Flow, stepId: string, step: Step | null): Flow {
  const steps = { ...flow.steps };
  if (step) steps[stepId] = structuredClone(step);
  else delete steps[stepId];
  return { ...flow, steps };
}

function replaceOption(flow: Flow, stepId: string, index: number, option: OptionValue | null, field?: "text" | "target", value?: string): Flow {
  const step = flow.steps[stepId];
  if (!step) return flow;
  const options = optionsOf(step);
  if (index > options.length) return flow;
  if (option === null) options.splice(index, 1);
  else if (field && options[index]) options[index] = { ...options[index], [field]: value ?? "" };
  else options[index] = { ...option };
  return { ...flow, steps: { ...flow.steps, [stepId]: { ...step, options } } };
}

export function applyIntakeEdits(before: Flow, edited: Flow, onto: Flow, revisitingChoice = false): Flow {
  let result = onto;
  const changedByChoice = new Set(revisitingChoice ? listIntakeDifferences(before, onto).map(copy => copy.id) : []);
  for (const copy of listIntakeDifferences(before, edited)) {
    if (copy.kind === "option" || (copy.kind === "field" && copy.index !== undefined) || changedByChoice.has(copy.id)) continue;
    if (copy.stepId && !result.steps[copy.stepId] && edited.steps[copy.stepId] && copy.kind !== "step") {
      if (revisitingChoice) continue;
      result = replaceStep(result, copy.stepId, edited.steps[copy.stepId]);
    } else {
      result = copy.applyServer(result);
    }
  }
  for (const id of Object.keys(edited.steps)) {
    const prior = before.steps[id];
    if (!prior) continue;
    const previous = optionsOf(prior);
    const current = optionsOf(edited.steps[id]);
    if (sameOptions(previous, current)) continue;
    const destination = result.steps[id];
    if (!destination) {
      if (revisitingChoice) continue;
      result = replaceStep(result, id, edited.steps[id]);
      continue;
    }
    const options = optionsOf(destination);
    for (let index = 0; index < current.length; index += 1) {
      const old = previous[index];
      const next = current[index];
      const existing = options[index];
      const optionId = `step:${id}:option:${index}`;
      if (changedByChoice.has(optionId)) continue;
      if (!old || !existing) {
        if (!old || old.text !== next.text || old.target !== next.target) {
          while (options.length < index) options.push(current[options.length]);
          options[index] = next;
        }
      } else {
        options[index] = {
          text: old.text === next.text || changedByChoice.has(`${optionId}:text`) ? existing.text : next.text,
          target: old.target === next.target || changedByChoice.has(`${optionId}:target`) ? existing.target : next.target,
        };
      }
    }
    for (let index = previous.length - 1; index >= current.length; index -= 1) {
      if (!changedByChoice.has(`step:${id}:option:${index}`)) options.splice(index, 1);
    }
    result = replaceStep(result, id, { ...destination, options });
  }
  if (revisitingChoice) {
    const deleted = new Map(Object.keys(before.steps).filter(id => !onto.steps[id]).map(id => [id, onto]));
    if (deleted.size) {
      result = structuredClone(result);
      repairDeletedStepLinks(result, deleted);
    }
  }
  return result;
}

export function listIntakeDifferences(local: Flow, server: Flow): IntakeCopy[] {
  const copies: IntakeCopy[] = [];
  if (text(local.entry) !== text(server.entry)) {
    const serverEntry = text(server.entry);
    copies.push({
      kind: "field", id: "entry", field: "entry", local: text(local.entry), server: serverEntry,
      applyServer: flow => ({ ...flow, entry: serverEntry }),
    });
  }
  if (local.first !== server.first) {
    copies.push({
      kind: "field", id: "first", field: "first", local: local.first, server: server.first,
      applyServer: flow => ({ ...flow, first: server.first }),
    });
  }
  for (const stepId of stepIds(local, server)) {
    const localStep = local.steps[stepId];
    const serverStep = server.steps[stepId];
    if (!localStep || !serverStep) {
      const replacement = serverStep ? structuredClone(serverStep) : null;
      copies.push({
        kind: "step", id: `step:${stepId}:presence`, stepId,
        local: localStep ? structuredClone(localStep) : null,
        server: replacement,
        applyServer: flow => replaceStep(flow, stepId, replacement),
      });
      continue;
    }
    for (const field of stepFields) {
      const localValue = text(localStep[field]);
      const serverValue = text(serverStep[field]);
      if (localValue === serverValue) continue;
      copies.push({
        kind: "field", id: `step:${stepId}:${field}`, field, stepId, local: localValue, server: serverValue,
        applyServer: flow => {
          const step = flow.steps[stepId];
          return step ? { ...flow, steps: { ...flow.steps, [stepId]: assignField(step, field, serverValue) } } : flow;
        },
      });
    }
    const localOptions = optionsOf(localStep);
    const serverOptions = optionsOf(serverStep);
    const count = Math.max(localOptions.length, serverOptions.length);
    for (let index = 0; index < count; index += 1) {
      const localOption = localOptions[index];
      const serverOption = serverOptions[index];
      if (!localOption || !serverOption) {
        const replacement = serverOption ? { ...serverOption } : null;
        copies.push({
          kind: "option", id: `step:${stepId}:option:${index}`, stepId, index,
          local: localOption ? { ...localOption } : null,
          server: replacement,
          blocked: index > localOptions.length,
          applyServer: flow => replaceOption(flow, stepId, index, replacement),
        });
        continue;
      }
      for (const field of ["text", "target"] as const) {
        if (localOption[field] === serverOption[field]) continue;
        const serverValue = serverOption[field];
        copies.push({
          kind: "field", id: `step:${stepId}:option:${index}:${field}`, field, stepId, index,
          local: localOption[field], server: serverValue,
          applyServer: flow => replaceOption(flow, stepId, index, serverOption, field, serverValue),
        });
      }
    }
  }
  return copies;
}
