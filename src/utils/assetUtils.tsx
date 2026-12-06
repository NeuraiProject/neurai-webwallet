/**
 * Asset utilities for the Neurai WebWallet
 * Functions for classifying and working with Neurai assets
 */

import React from 'react';
import { isTestnetChain } from "../buildTarget";
import { AssetPlaceholder } from "../components/AssetPlaceholder";

// Decorative icon properties for accessibility
const decorativeIconProps = { role: "presentation", "aria-hidden": true };

/**
 * Determines the type of a Neurai asset based on its prefix
 *
 * Asset types:
 * - DePIN: Prefix '&' - Used for decentralized physical infrastructure networks
 * - Qualifier: Prefix '#' - Used for asset qualifiers/tags
 * - Normal: No special prefix - Standard assets
 *
 * @param assetName - The name of the asset
 * @returns The asset type: 'depin', 'qualifier', or 'normal'
 *
 * @example
 * getAssetType("&TESTDEPIN112025") // Returns 'depin'
 * getAssetType("#VERIFIED") // Returns 'qualifier'
 * getAssetType("MY_TOKEN") // Returns 'normal'
 */
export function getAssetType(assetName: string): 'depin' | 'qualifier' | 'normal' {
  if (assetName.startsWith('&')) return 'depin';
  if (assetName.startsWith('#')) return 'qualifier';
  return 'normal';
}


/**
 * Returns an icon component representing the asset type
 *
 * @param assetName - The name of the asset
 * @returns React node with the appropriate icon
 *
 * @example
 * getAssetIcon("&TESTDEPIN") // Returns '🔒' (lock emoji for DePIN)
 * getAssetIcon("#VERIFIED") // Returns '#' (hashtag for qualifiers)
 * getAssetIcon("MY_TOKEN") // Returns <AssetPlaceholder /> (generic asset icon)
 */
export function getAssetIcon(assetName: string): React.ReactNode {
  const type = getAssetType(assetName);
  switch (type) {
    case 'depin': return '🔒';
    case 'qualifier': return '#';
    default:
      return <AssetPlaceholder size={16} {...decorativeIconProps} />;
  }
}

/**
 * Returns a human-readable label for an asset type
 *
 * @param assetName - The name of the asset
 * @returns Display label for the asset type
 *
 * @example
 * getAssetTypeLabel("&TESTDEPIN") // Returns "DePIN"
 * getAssetTypeLabel("#VERIFIED") // Returns "Qualifier"
 * getAssetTypeLabel("MY_TOKEN") // Returns "Asset"
 */
export function getAssetTypeLabel(assetName: string): string {
  const type = getAssetType(assetName);
  switch (type) {
    case 'depin': return 'DePIN';
    case 'qualifier': return 'Qualifier';
    default: return 'Asset';
  }
}

/** Kinds of asset created under a name the user types (an NFT takes a tag, a reissue picks an existing asset). */
export type NamedAssetKind = "root" | "sub" | "depin" | "qualifier" | "restricted";

/**
 * The node's longest asset name (GetMaxAssetNameLength): 121 characters where
 * DePIN assets are active, which today is testnet; 31 on mainnet until the
 * fork activates them there.
 */
export function maxAssetNameLength(network: string): number {
  return isTestnetChain(network) ? 121 : 31;
}

const NAME_CHARACTERS = "uppercase letters, numbers, _ or .";

/** What the name field of `kind` takes on `network`, with the node's own limits. */
export function assetNameHint(kind: NamedAssetKind, network: string): string {
  const max = maxAssetNameLength(network);
  switch (kind) {
    // The owner token NAME! must be a valid name as well, so the asset keeps one character free.
    case "root":
      return `3–${max - 1} ${NAME_CHARACTERS}`;
    case "sub":
      return `${NAME_CHARACTERS}; PARENT/NAME up to ${max - 1} characters in total`;
    // &NAME! must fit too: the & and the owner's ! leave two characters fewer for the name.
    case "depin":
      return `3–${max - 2} ${NAME_CHARACTERS} after the &`;
    // Qualifiers and restricted assets have no owner token of their own: only the prefix counts.
    case "qualifier":
      return `3–${max - 1} ${NAME_CHARACTERS} after the #`;
    case "restricted":
      return `3–${max - 1} ${NAME_CHARACTERS} after the $`;
  }
}
