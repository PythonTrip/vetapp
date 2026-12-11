import type { components } from "@vetdietderm/api-contract";

type Flow = components["schemas"]["IntakeFlow"];

export type IncomingReference =
  | { key: "first"; kind: "first"; field: "first" }
  | { key: string; kind: "target"; field: "target"; source: string }
  | { key: string; kind: "option"; field: string; source: string; index: number; text: string };

export function incomingReferences(flow: Flow, stepId: string) {
  const references: IncomingReference[] = [];
  if (flow.first === stepId) references.push({ key: "first", kind: "first", field: "first" });
  for (const [source, step] of Object.entries(flow.steps)) {
    // A step's own outgoing links, including self-links, are not incoming references.
    if (source === stepId) continue;
    if (step.action === "choice") {
      (step.options ?? []).forEach((option, index) => {
        if (option.target === stepId) {
          references.push({ key: `${source}:option-${index}`, kind: "option", field: `target-${index}`, source, index, text: option.text });
        }
      });
    } else if (step.action !== "handoff" && step.target === stepId) {
      references.push({ key: `${source}:target`, kind: "target", field: "target", source });
    }
  }
  return references;
}
