# SL-014 plan

Three phases, ordered so each builds on tested code.

1. **PHASE-01** builds the two pure-ish pieces alone: id allocation and the file layout. They have no tool or daemon dependency, so they test cheaply, and the layout stays in one module.
2. **PHASE-02** adds the tool and wiring together, because turning `bridgeExtension` into a factory changes its callers in one step. `test/daemon-sections.test.ts` and `test/pi-bridge-shell.test.ts` use the constant today.
3. **PHASE-03** comes last because the prompt text must describe a tool that exists, and the live run needs the full change. The live run goes through Emacs, the client the operator actually attaches with.

Risks:

- `openBinaryReader` refusing a FIFO without blocking is a reviewer claim, not yet observed. PHASE-02's FIFO test settles it. If it hangs, stop and revise the design.
- The real jail's visibility of new files is proven only with `bwrap`. PHASE-03's VH-1 settles it.
