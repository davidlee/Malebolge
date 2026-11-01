// The effective working directory as a system prompt section: the profile's
// own, injected for the room, the conversation agent's own on the host, worded
// as pi's coding-agent states it.

import { defineExtension, type Extension, section } from "@earendil-works/pi-durable";

export const cwdExtension = (fixed?: string): Extension =>
  defineExtension({
    name: "cwd",
    sections: [
      section(
        "cwd",
        ({ agent }) => {
          const cwd = fixed ?? agent.cwd;
          return cwd === undefined ? undefined : `Current working directory: ${cwd}`;
        },
        { tag: false },
      ),
    ],
  });
