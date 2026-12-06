import {
  assetNameHint,
  getAssetType,
  getAssetTypeLabel,
  maxAssetNameLength,
} from "@/utils/assetUtils";

describe("getAssetType", () => {
  it("identifies DePIN assets", () => {
    expect(getAssetType("&TESTDEPIN")).toBe("depin");
  });

  it("identifies qualifier assets", () => {
    expect(getAssetType("#VERIFIED")).toBe("qualifier");
  });

  it("identifies normal assets", () => {
    expect(getAssetType("MY_TOKEN")).toBe("normal");
  });
});

describe("getAssetTypeLabel", () => {
  it("returns a readable label", () => {
    expect(getAssetTypeLabel("&TESTDEPIN")).toBe("DePIN");
    expect(getAssetTypeLabel("#VERIFIED")).toBe("Qualifier");
    expect(getAssetTypeLabel("MY_TOKEN")).toBe("Asset");
  });
});

describe("asset name limits", () => {
  // The node's GetMaxAssetNameLength: 121 where DePIN assets are active (testnet), 31 on mainnet.
  it("follows the network", () => {
    expect(maxAssetNameLength("xna-test")).toBe(121);
    expect(maxAssetNameLength("xna-pq-strict-test")).toBe(121);
    expect(maxAssetNameLength("xna")).toBe(31);
    expect(maxAssetNameLength("xna-legacy")).toBe(31);
  });

  it("keeps a character for the owner token of roots and subs", () => {
    expect(assetNameHint("root", "xna-test")).toBe("3–120 uppercase letters, numbers, _ or .");
    expect(assetNameHint("root", "xna")).toBe("3–30 uppercase letters, numbers, _ or .");
    expect(assetNameHint("sub", "xna-test")).toContain("PARENT/NAME up to 120 characters in total");
    expect(assetNameHint("sub", "xna")).toContain("PARENT/NAME up to 30 characters in total");
  });

  it("counts the & and the owner's ! of a DePIN asset", () => {
    expect(assetNameHint("depin", "xna-test")).toBe("3–119 uppercase letters, numbers, _ or . after the &");
  });

  it("counts only the prefix of qualifiers and restricted assets", () => {
    expect(assetNameHint("qualifier", "xna-test")).toBe("3–120 uppercase letters, numbers, _ or . after the #");
    expect(assetNameHint("restricted", "xna")).toBe("3–30 uppercase letters, numbers, _ or . after the $");
  });
});
