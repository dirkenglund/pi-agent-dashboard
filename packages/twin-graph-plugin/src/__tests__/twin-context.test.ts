import { describe, it, expect } from "vitest";
import { compileTwinContext, extractRefs, type TwinData } from "../twin-context.js";

const TWIN: TwinData = {
  meta: { title: "PhC Nanobeam Filter", subtitle: "Narrow-Band Filter at 1300 nm" },
  graph: {
    nodes: [
      { id: "SYS", label: "phc-nanobeam-filter", type: "system", props: [["wavelength", "1300 nm"]] },
      {
        id: "SYS-002",
        label: "SYS-002",
        type: "requirement",
        status: "fail",
        props: [["title", "Quality factor"], ["metric", "quality_factor"], ["target", ">= 10000"], ["measured", "7360"]],
      },
      { id: "param:gap", label: "coupling gap", type: "parameter", props: [["nominal", "243.8 nm"]] },
    ],
    edges: [{ source: "SYS-002", target: "param:gap", type: "depends_on" }],
  },
};

describe("compileTwinContext — Feature 1: node-props enrichment", () => {
  it("includes the measured value and target from a requirement's props", () => {
    const ctx = compileTwinContext(TWIN);
    // The agent must be able to cite 'loaded Q 7,360 vs >= 10,000' — so both the
    // measured value and the target MUST appear in the context, tied to SYS-002.
    expect(ctx).toContain("7360");
    expect(ctx).toContain(">= 10000");
    expect(ctx).toContain("SYS-002");
  });

  it("includes other nodes' props (wavelength, nominal gap)", () => {
    const ctx = compileTwinContext(TWIN);
    expect(ctx).toContain("1300 nm");
    expect(ctx).toContain("243.8 nm");
  });
});

describe("extractRefs — Feature 2: which nodes an answer references", () => {
  const nodes = TWIN.graph!.nodes!;

  it("finds nodes referenced by id", () => {
    const refs = extractRefs("The requirement SYS-002 fails its quality factor target.", nodes);
    expect(refs.map((r) => r.id)).toContain("SYS-002");
  });

  it("finds nodes referenced by label", () => {
    const refs = extractRefs("The phc-nanobeam-filter couples through the coupling gap.", nodes);
    const ids = refs.map((r) => r.id);
    expect(ids).toContain("SYS");        // via label 'phc-nanobeam-filter'
    expect(ids).toContain("param:gap");  // via label 'coupling gap'
  });

  it("does not return spurious refs for unmentioned nodes", () => {
    const refs = extractRefs("Nothing relevant here.", nodes);
    expect(refs).toHaveLength(0);
  });

  it("dedupes when a node is mentioned by both id and label", () => {
    const refs = extractRefs("SYS-002 (SYS-002) fails.", nodes);
    expect(refs.filter((r) => r.id === "SYS-002")).toHaveLength(1);
  });
});
