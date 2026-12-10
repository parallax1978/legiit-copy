import { describe, expect, it } from "vitest";
import { lastSignerFrom, signerDefault } from "@/lib/signer";

describe("signerDefault", () => {
  it("is the name on the profile when one was set", () => {
    expect(signerDefault({ profileName: "Dana Reyes", email: "dana@example.com", lastSigner: "Someone Else" })).toBe("Dana Reyes");
    // a first name that happens to match the mailbox is still a name he typed: only the exact placeholder is refused
    expect(signerDefault({ profileName: "  Dana  ", email: "dana@example.com", lastSigner: null })).toBe("Dana");
  });

  it("never signs with the mailbox name an email sign-in leaves on the profile", () => {
    expect(signerDefault({ profileName: "d.reyes", email: "d.reyes@example.com", lastSigner: null })).toBe("");
    expect(signerDefault({ profileName: "info", email: "info@example.com", lastSigner: null })).toBe("");
    expect(signerDefault({ profileName: "dana@example.com", email: "dana@example.com", lastSigner: null })).toBe("");
  });

  it("falls back to the last name copy was signed with here", () => {
    expect(signerDefault({ profileName: "info", email: "info@example.com", lastSigner: "Dana Reyes" })).toBe("Dana Reyes");
    expect(signerDefault({ profileName: null, email: null, lastSigner: " Dana Reyes " })).toBe("Dana Reyes");
  });

  it("is empty when there is nothing to go on", () => {
    expect(signerDefault({ profileName: null, email: null, lastSigner: null })).toBe("");
    expect(signerDefault({ profileName: "", email: "dana@example.com", lastSigner: "" })).toBe("");
  });

  it("is never longer than the answer keeps", () => {
    expect(signerDefault({ profileName: "x".repeat(300), email: "a@example.com", lastSigner: null })).toHaveLength(120);
  });
});

describe("lastSignerFrom", () => {
  it("is the signer of the newest offer that names one, when the recent offers agree on who signs", () => {
    expect(lastSignerFrom([{ speaker_name: null }, { speaker_name: "  " }, { speaker_name: " Dana Reyes " }])).toBe("Dana Reyes");
    expect(lastSignerFrom([{ speaker_name: "Dana Reyes" }, {}, { speaker_name: "Dana Reyes" }, { speaker_name: null }, { speaker_name: "Dana Reyes" }])).toBe("Dana Reyes");
    // the same person however the name was spaced or capitalised; the newest spelling is the one offered
    expect(lastSignerFrom([{ speaker_name: "Dana Reyes" }, { speaker_name: "dana  reyes" }, { speaker_name: "DANA REYES " }])).toBe("Dana Reyes");
  });

  it("is empty when the recent offers are signed by different people, so one client's signer is never offered for the next", () => {
    expect(lastSignerFrom([{ speaker_name: "Dana Reyes" }, { speaker_name: "Sam Okafor" }])).toBe("");
    expect(lastSignerFrom([{ speaker_name: null }, { speaker_name: " Dana Reyes " }, { speaker_name: "Someone Earlier" }])).toBe("");
    expect(lastSignerFrom([{ speaker_name: "Dana Reyes" }, { speaker_name: "Dana Reyes" }, { speaker_name: "Dana R." }])).toBe("");
    // and then the field starts empty unless the profile holds a real name
    expect(signerDefault({ profileName: "info", email: "info@example.com", lastSigner: lastSignerFrom([{ speaker_name: "Dana Reyes" }, { speaker_name: "Sam Okafor" }]) })).toBe("");
  });

  it("is empty when no offer names a signer, whatever shape the answers are stored in", () => {
    expect(lastSignerFrom([])).toBe("");
    expect(lastSignerFrom([null, "text", 4, ["Dana"], {}, { speaker_name: 7 }])).toBe("");
  });
});
