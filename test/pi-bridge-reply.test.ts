// ISS-010: the answer a bridge `turn` is owed. Protocol state is state.ts's;
// this is the smaller fact inside one pi run — a turn arrived that wants an
// answer, and whether one was accepted before the run settled. Pure, so the
// shell only holds the field and hands it back at each settle.

import { describe, expect, it } from "vitest";
import { answered, NOTHING_OWED, owing, postsFromBash, unanswered } from "../pi-bridge/reply.ts";

const OWED = owing("turn");

describe("owing(kind): a turn is owed an answer, a note is not (DEC-069)", () => {
  it("a turn injection opens a watch that nothing has answered yet", () => {
    expect(owing("turn")).toEqual({ owed: true, posted: false });
  });

  it("a note injection opens nothing", () => {
    expect(owing("note")).toBe(NOTHING_OWED);
  });
});

describe("answered(watch): only an accepted post closes the watch", () => {
  it("marks an open watch posted and leaves the rest alone", () => {
    expect(answered(OWED)).toEqual({ owed: true, posted: true });
  });

  it("marks a closed watch too: the fact is recorded, not judged", () => {
    expect(answered(NOTHING_OWED)).toEqual({ owed: false, posted: true });
  });
});

describe("unanswered(watch, aborted): the one question the hint asks", () => {
  it("an owed, unposted run that settled is unanswered", () => {
    expect(unanswered(OWED, false)).toBe(true);
  });

  it("an answered run is not", () => {
    expect(unanswered(answered(OWED), false)).toBe(false);
  });

  it("an aborted run is not, even unanswered: DEC-090 flushes it as a note", () => {
    expect(unanswered(OWED, true)).toBe(false);
  });

  it("a run no bridge turn started is not", () => {
    expect(unanswered(NOTHING_OWED, false)).toBe(false);
  });
});

describe("postsFromBash(command): the answers the shell cannot watch complete", () => {
  it.each([
    "malebolge-bridge send",
    "echo hi | malebolge-bridge send",
    "malebolge-bridge --turn send",
    "cat log | malebolge-bridge tee",
    "cd /tmp && malebolge-bridge tee --turn",
  ])("%s posts", (command) => {
    expect(postsFromBash(command)).toBe(true);
  });

  it.each([
    "",
    "malebolge-bridge",
    "malebolge-bridge pair delegate",
    "malebolge-bridge end",
    "printenv MALEBOLGE_BRIDGE_TOKEN",
  ])("%s posts nothing", (command) => {
    expect(postsFromBash(command)).toBe(false);
  });
});
