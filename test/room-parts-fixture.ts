// The `DaemonParts` only a room has, for a test that builds daemon extensions by hand.

import type { DaemonParts } from "../src/daemon-extensions.ts";
import { mailExtension } from "../src/mail/extension.ts";
import { fakeMailDeps } from "./mail/mail-fixtures.ts";

/** A room's `mail` and `bridgeFiles`; nothing on any other profile. */
export const roomOnlyParts = (profile: string): Pick<DaemonParts, "mail" | "bridgeFiles"> =>
  profile === "room" ? { mail: mailExtension(fakeMailDeps()), bridgeFiles: "/unused/files" } : {};
