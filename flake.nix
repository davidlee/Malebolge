{
  description = "malebolge: its tool set, for a devshell and the oubliette room";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
  inputs.doctrine.url = "github:davidlee/doctrine";
  # Only for `jailed-pi-bridge`, the one jail dev-envs does not give (read-only
  # project mount, malebolge DEC-074 clause 4).
  inputs.agents.url = "github:davidlee/nix-config?dir=flakes/agents";
  inputs.agents.inputs.nixpkgs.follows = "nixpkgs";

  outputs = {
    self,
    nixpkgs,
    doctrine,
    agents,
  }: let
    systems = ["x86_64-linux" "aarch64-linux" "aarch64-darwin"];
    forAll = f: nixpkgs.lib.genAttrs systems (system: f nixpkgs.legacyPackages.${system});

    # node runs the TypeScript directly (package.json `engines`: >=24); eslint,
    # tsc and vitest are npm devDependencies, reached through `npx`, so they
    # need `npm ci` and are not here. biome is here because the justfile calls
    # it bare (`just check` must run in the jails and forms); keep its
    # version on package.json's `@biomejs/biome` pin.
    shellPkgs = pkgs: (with pkgs; [nodejs_24 just biome]);

    # The gate's tools: `shellPkgs`, emacs-nox for `just ert` (Gnus and Org are
    # built in), and util-linux for the `flock` that `test/room-behind.test.ts`
    # runs. dev-envs builds its jails and forms from this; the room takes
    # `capsule-tools` and so gains no Emacs.
    devToolPkgs = pkgs: shellPkgs pkgs ++ [pkgs.emacs-nox pkgs.util-linux];

    # The room's tool set, exported as `capsule-tools` for oubliette capsules:
    # `shellPkgs` plus doctrine, which is how the patch runner reads a
    # repo's boot inside the room (design SL-026 §4.3). Doctrine publishes
    # packages for x86_64-linux and aarch64-darwin only, so it is included only
    # where its flake has this system.
    capsuleToolPkgs = pkgs:
      shellPkgs pkgs
      ++ pkgs.lib.optional (doctrine.packages ? ${pkgs.stdenv.hostPlatform.system})
      doctrine.packages.${pkgs.stdenv.hostPlatform.system}.default;

    # The one jail dev-envs does not give: pi with a read-only project mount,
    # for the bridge (DEC-074 clause 4; clauses 1-3 come from the agents
    # library on every pi jail). Linux only (bwrap).
    jails = pkgs: let
      jailLib = agents.lib.${pkgs.stdenv.hostPlatform.system}.mkJailedAgents {};
      inherit (jailLib) combinators;
      bridgeOptions = [
        # (1) the socket directory only, read-only, at its host path; never
        #     durable/room itself (it holds durable.sock)
        # (2) the socket path; the jail has no XDG_RUNTIME_DIR to derive it
        (combinators.add-runtime ''
          bridgeDir="$XDG_RUNTIME_DIR/satan/durable/room/bridge"
          RUNTIME_ARGS+=(--ro-bind-try "$bridgeDir" "$bridgeDir")
          RUNTIME_ARGS+=(--setenv MALEBOLGE_BRIDGE_SOCKET "''${MALEBOLGE_BRIDGE_SOCKET:-$bridgeDir/bridge.sock}")
        '')
        # (3) the extension, read-only, in the jail home
        (combinators.try-ro-bind
          (combinators.noescape "~/dev/malebolge/pi-bridge")
          (combinators.noescape "\"$HOME/.pi/agent/extensions/malebolge-bridge\""))
        # (4) read-only project: after the launch dir's rw bind, so it wins
        (combinators.unsafe-add-raw-args "--ro-bind \"$PWD\" \"/workspace/$(basename \"$PWD\")\"")
      ];
    in
      pkgs.lib.optionalAttrs pkgs.stdenv.isLinux {
        jailed-pi-bridge = jailLib.makeJailedPi {
          name = "pi-bridge";
          profile = "specDev";
          extraPkgs = devToolPkgs pkgs;
          gateway = jailLib.gatewayClient "pi";
          workspaceDeps = [
            "/home/david/dev/satan-attrd/"
            "/home/david/dev/satan/"
          ];
          extraOptions = bridgeOptions;
        };
      };

    # The patch-job runner, for the satan-runner user unit (~/flakes
    # features/satan/runner.nix): the tree's src/ (and pi-bridge/wire.ts, which
    # src/truncate.ts imports) with production deps only.
    runner = pkgs: let
      nodejs = pkgs.nodejs_24;
    in
      (pkgs.buildNpmPackage.override {inherit nodejs;}) {
        pname = "satan-runner";
        version = "0.0.0";
        src = pkgs.lib.fileset.toSource {
          root = ./.;
          fileset = pkgs.lib.fileset.unions [./package.json ./package-lock.json ./src ./pi-bridge/wire.ts];
        };
        npmDepsHash = "sha256-RUK/giXNRp5e14W8fm1Qg0nN+EhTIrKRqij+WDesC48=";
        dontNpmBuild = true; # node strips the types at load
        nativeBuildInputs = [pkgs.makeWrapper];
        # Not npmInstallHook's lib/node_modules/malebolge: node refuses to strip
        # types under a node_modules path.
        installPhase = ''
          runHook preInstall
          npm prune --omit=dev --no-save
          find node_modules -type d -empty -delete
          mkdir -p $out/lib/malebolge
          cp -r package.json src pi-bridge node_modules $out/lib/malebolge/
          makeWrapper ${nodejs}/bin/node $out/bin/satan-runner \
            --add-flags $out/lib/malebolge/src/runner-main.ts
          runHook postInstall
        '';
      };
  in {
    # `dev-tools` is the gate's tools, for the dev-envs consumer. The room takes
    # `capsule-tools`, oubliette's `toolsPackage`: the same tools plus doctrine.
    packages = forAll (pkgs:
      jails pkgs
      // {
        dev-tools = pkgs.buildEnv {
          name = "malebolge-dev-tools";
          paths = devToolPkgs pkgs;
        };
        capsule-tools = pkgs.buildEnv {
          name = "malebolge-capsule-tools";
          paths = capsuleToolPkgs pkgs;
        };
        runner = runner pkgs;
      });

    # The built runner loads its whole module graph and refuses to start for
    # want of a config: imports resolve from the store, and it runs.
    checks = forAll (pkgs: {
      runner-starts = pkgs.runCommand "satan-runner-starts" {} ''
        export HOME=$TMPDIR XDG_RUNTIME_DIR=$TMPDIR SATAN_RUNNER_CONFIG=$TMPDIR/absent.toml
        rc=0
        ${self.packages.${pkgs.stdenv.hostPlatform.system}.runner}/bin/satan-runner 2>err || rc=$?
        cat err
        [ "$rc" = 1 ]
        grep -qF "refusing to start: config $SATAN_RUNNER_CONFIG" err
        touch $out
      '';
    });

    devShells = forAll (pkgs: {
      default = pkgs.mkShell {packages = devToolPkgs pkgs;};
    });
  };
}
