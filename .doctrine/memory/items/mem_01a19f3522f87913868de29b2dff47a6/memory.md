`just fmt-check` is `biome format .` with the flake-provided biome (2.5.15 at
SL-013 time). `npx biome` resolves `node_modules/@biomejs/biome`, a different
version that formats some multiline call sites differently — so a file formatted
by npx biome fails `just fmt-check` afterwards, and (seen) `npx biome` can even
fail to spawn its platform binary (`@biomejs/cli-linux-x64` ENOENT) while the
flake binary works.

Use the flake binary: `biome format --write <paths>`, then `biome format .` to
confirm. `biome format .` also reports `internalError/fs` on the FIFOs under
`.doctrine/state/slice/012/scratch/sym/plans/` and `.quotient/`: those are
pre-existing and not formatting defects.