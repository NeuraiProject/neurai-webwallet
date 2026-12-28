# Changelog

## Unreleased

- Added Docker Compose deployment with Nginx, optional HTTPS and a Node.js gateway that keeps mainnet and testnet service credentials on the server.

- Switched mainnet and testnet to Neurai Wallet Services over WSS by default. Added network-specific session tokens, exact amount checks, live address and chain updates, and resubscription after connection loss.
- Preserved manual HTTP RPC configuration in Settings. Failed requests stay on the selected transport. Broadcasts are never replayed on reconnect.

- Added a wallet lock, network-bound PIN backups, timed recovery display and compatibility with existing PIN backups.
- Restricted remote RPC connections to HTTPS, moved RPC credentials to session storage and added chain and transaction ID checks before reporting a successful broadcast.
- Added a sweep review with verified funding amounts, destinations and fees. Isolated balance and transaction reads by wallet.
- Generated chat QR codes locally, restricted bot markup and browser resource loading, and removed signing debug output from production builds.

- Updated the Neurai libraries, including jswallet 0.20.0, privacy 0.6.1, RPC 0.12.2 and depin-msg 6.0.2. Recovery normalizes the mnemonic while preserving passphrase spacing and case for DePIN.
- Replaced C7 with the testnet Seldon v1 wallet. The browser now handles account selection, SLA1 QR codes, reviewed deposits and payments, withdrawals, receipt history and payment proofs. The build includes the WASM engine. Old C7 notes and addresses are incompatible.
- Added separate approval and encrypted recovery for self-funded deposits. The gateway supports public Seldon state and compact update pages.
- Corrected asset burn estimates, tag descriptions and IPFS metadata on reissue.
- Testnet chat now discovers classic and PQ pools, keeps existing pool pins, and supports ML-KEM reception key registration and RPC 7 messages. Strict PQ wallets need a PQ pool.
- The classic chat key reveal uses the testnet burn address. Private replies recognize strict witness addresses.

## 1.5.0 — 2026-12-06

### Added: release builds on GitHub

- **A new version publishes itself.** When `version` in `package.json` changes on `master`, GitHub Actions checks, tests and builds the wallet. It then tags the commit with the version and publishes a release with one zip per target (all networks, mainnet, testnet) and their SHA-256 sums. A version that already has a tag is skipped.

### Added: silent payments (NIP-047, testnet)

- **Receive with a code.** Testnet ECDSA wallets show their `tnsp1…` payment code on the Receive page, with a QR. Each payment to the code arrives at a new address that only this wallet can find. The wallet finds them by reading the node's index of candidate transactions (`getsilentpaymentindexinfo`, `getsilentpaymenttweaksrange`). Words made here start at the current block. Imported words read the whole index once (88 pages, about 12 MB, on the public testnet node); after that, only new blocks are read.
- **Balance and history.** Coins received at the code count towards the balance, which says it includes silent payments. Their movements appear in the home page activity and on the History page.
- **Spend them apart.** **Silent payments** on the Send page lists these coins, like Coin Control does. Only the selected coins are spent, they are never mixed with the wallet's other coins, and the change returns to the wallet's own code.
- **Pay a code.** The To field accepts a payment code; only XNA can be sent to one. ECDSA wallets pay it directly. Legacy and PQ wallets pay in two transactions, through their own ECDSA address (`m/84'/1'/0'/1/0`, same words). Both transactions are signed and saved in the browser before anything is sent. If the second one does not go through, the home page offers to finish the payment. If the node refuses it for good, the wallet says which address holds the coins.
- **Local record.** The wallet keeps what it found in the browser: the payments with their tweaks, how far the index was read, and any unfinished two-step payment. The record is encrypted with a key derived from the recovery words, and it is removed on sign-out.
- Silent payments stay off on mainnet until the unified fork activates them.

Requires `@neuraiproject/neurai-silent-payments` 0.1.1, and a node started with `-silentpaymentindex` to receive.

### Changed: asset name limits follow the network

- The create-asset form shows the node's name limits for each kind of asset and each network. It used to say 3–30 characters for every kind. On testnet, where DePIN assets are active, names can be longer: 120 characters for roots and subs (`PARENT/NAME` counts in full), 119 after the `&` for DePIN assets, and 120 after the `#` or `$` for qualifiers and restricted assets. On mainnet the old limit of 30 characters stays (29 after the `&`).

### Changed: DePIN chat speaks RPC 6

- **Requires the updated node.** The chat uses `@neuraiproject/neurai-depin-msg` 5, which speaks DePIN RPC 6 only: every request is signed over the pool's verified context (genesis, pool key, root, instance and membership revision). A node on an earlier protocol rejects every chat call. The testnet node already runs RPC 6.
- **Each poll reads only what is new.** Reading follows the pool's admission sequence. The cursor is kept between polls, so traffic for other holders is not downloaded again.
- **Membership changes and node restarts recover by themselves.** A verified `membership_stale` renews the nonces and rebuilds the operation once against the new revision. A send is re-encrypted and re-signed. A submit whose outcome is unknown is never replayed. After a node restart (`service_mismatch`) the next operation bootstraps again under the existing pin.
- **Private messages reach any listed holder.** Only the selected holder and the sender are encrypted to, so this works even when the group exceeds the per-message recipient limit. The contact list asks for the full directory.
- **Pins are bound to the genesis.** Pins saved before this change keep working. They gain the genesis binding the next time they verify.

### Changed: Neurai libraries

- `@neuraiproject/neurai-jswallet` 0.19.0, `neurai-assets` 1.8.5, `neurai-create-transaction` 0.10.1 and `neurai-sign-transaction` 3.6.1 (with `neurai-rpc` 0.10.0 and `neurai-scripts` 0.13.0). Additive releases: fees for script work (`feeWork`) and `testMempoolAccept`. No wallet code changes.
- `@neuraiproject/neurai-privacy` is declared as ^0.5.0. The C7 view-tag worker needs `neurai-privacy/view-tag-worker`, which 0.4.x does not export.

### Security: dependency advisories

- **`dompurify` 3.5.1.** It sanitizes the Markdown of bot messages in the chat. Versions before 3.5.0 have a `SAFE_FOR_TEMPLATES` bypass (GHSA-hrxw-jjj6-2g2j, GHSA-qm7q-q8h9-jg8q). The wallet does not use that option, but it now runs on the fixed release.
- **Build and test tools.** Jest 30.5.2 and ts-jest 29.4.15. New floors in `resolutions` (Yarn) and `overrides` (npm): `ws` ^8.23.1, `cross-spawn` ^7.1.1, `glob` ^14.0.6, `test-exclude` ^8.0.0 with `minimatch` ^11.0.10, and `brace-expansion` ^1.1.21 / ^2.1.7. The two path-scoped `brace-expansion` resolutions are removed: under `glob` 14 they would have forced `brace-expansion` 1.x/2.x onto `minimatch` 11, which needs 5.x.
- `npm audit` and an audit of `yarn.lock` against the npm advisory database both report 0 vulnerabilities.

### Changed: C7 is the only privacy pool

- **The Privacy page opens the C7 XNA pool, with no pool selector.** Its instance is `C7TEST1106A#POOL`, born on the testnet restarted on 2026-11-05 (`src/privacy-pool/c7-testnet.json`).
- **The C4, C5 and C6 pools are removed**: the C6 XNA and asset pools with the asset pool's fee coins, the C4 and C5 pools and the C4 benchmark. Their testnet no longer exists and `@neuraiproject/neurai-privacy` 0.4.0 runs C7 only. Only `npm run privacy:install:c7` remains.
- **Current transaction format.** Pool transactions are written in the version 3 format of the reset testnet, which announces reference inputs with a flag.

Requires `@neuraiproject/neurai-privacy` 0.4.0.

### Added: C7 XNA pool (testnet)

- **One private wallet, many addresses.** C7 receiving addresses are `tnzk1…` version 3 addresses, derived from the wallet words. Each one is unlinkable to the others. Every new address costs nothing at recovery time, so there is no address gap to manage.
- **Faster recovery.** Each published note costs one curve multiplication to check, whatever the number of addresses.
- **Same proving files, own folder.** C7 reuses the C6 circuits and proving parameters, served from `/privacy-c7/`. `npm run privacy:install:c7 -- <C6 artifact directory> [destination]` checks the C6 files against the C7 pins and copies them there (default `public/privacy-c7`; `dist/privacy-c7` after a static build).
- **Pinned birth.** The instance (`src/privacy-pool/c7-testnet.json`) is checked against its verifiable birth. Its domain must derive from the genesis, the pool's UNIQUE emission and its name.

### Changed: faster private balance sync

- **The pool history is read in pages.** Opening or refreshing a C6 or C7 private wallet asks the node for the pool's confirmed transactions with `getprivacypoolupdates`, a few calls in all, instead of several calls for every pool operation. On testnet the C6 pool scan goes from about 220 RPC calls to 13. Every transaction is still checked against the pinned instance.
- **Older nodes keep working.** When the RPC endpoint does not offer `getprivacypoolupdates` (it needs a node with `-spentindex -txindex` and a proxy that allows it), the scan continues with `getspentinfo` as before.

Requires `@neuraiproject/neurai-privacy` 0.3.1.

## 1.3.0 — 2026-10-01

### Added: Privacy Pool (testnet)

- **Privacy page.** Deposit XNA into the experimental C3 testnet pool, assign all or part of a private note to another person, and withdraw a note to a transparent Legacy address. Proofs are built on the device, and every transaction is shown for review before it is published.
- **Private wallet from the recovery words.** **Open private wallet** derives the private wallet from the open wallet's words, with an optional ZK passphrase and account number. It needs no extra backup, and an 8-character check confirms that the same wallet was opened.
- **Private receiving addresses.** Payments are received at `tnzk1…` addresses that rotate after use. The address sits second in the private wallet card, right under the balance, printed large enough to read and check. The panel can copy it, step **back** to the previous unused address or **forward** to a new one — stepping back stops at the last address that received a note, so one is never handed out twice — list used addresses with the amounts received, and set the recovery gap.
- **Assign to an address.** A private assignment accepts a `tnzk1…` address or a JSON recipient descriptor.
- **Encrypted JSON identity.** Wallets opened without their words can create or load a private identity kept in an encrypted JSON file.
- **Total held by the pool.** The private balance card also shows how much XNA the whole pool holds across all wallets, read from the pool's reserve output in the same scan that recovers the notes.
- **Faster reopening.** The wallet keeps an encrypted scan checkpoint in the browser, so reopening it only reads new pool activity.
- **A deposit says which of its two steps is open.** The pool spends a coin worth exactly the deposit, so one has to be published and confirmed before the proof can be built. The panel reads the wallet's coins and keeps **Build and verify proof** shut until that coin is confirmed and a separate coin can pay the fee, naming whichever is missing. Each round says when its transaction is pending in the mempool and closes its own button, instead of looking ready to run again, and checks for the confirmation every few seconds. When the note's block lands, the notes are read again on their own, the spent coin disappears and the deposit is back at its first step. No other pool operation can start while a published one is unconfirmed, since the node would refuse it anyway. The two rounds are lettered A and B, and **Review and publish** now opens under the round that prepared it instead of in a band below both columns, so a deposit reads straight down: prepare, review, publish, wait, build, review, publish.
- **Safe publication.** If the node's reply is lost while publishing, the transaction ID is kept and **Check transaction status** tells whether it is confirmed, pending or can be retried.
- **Progress and cancellation.** Every operation shows its phase and elapsed time; a running proof can be cancelled, which locks the private wallet.
- **Benchmark lab.** **Open benchmark** measures the six pool circuits and the cryptographic primitives on the device, without using wallet keys.
- **Proving parameters installer.** `npm run privacy:install` copies and verifies the public proving parameters for a deployment.

The pool runs on the `@neuraiproject/neurai-privacy` package and needs a Testnet Legacy wallet and an RPC node with `-txindex` and `-spentindex`. See [PRIVACY-TESTNET.md](PRIVACY-TESTNET.md).

- **The sign-in page names the Privacy Pool.** Its panel of what the wallet does now lists the pool beside self-custody, assets and DePIN, with the icon the menu uses for it.

### Changed: the privacy library comes from npm

- **`@neuraiproject/neurai-privacy` 0.1.2 is installed from the registry**, pinned to that exact version, instead of from a local archive under `tmp/`. The published tarball is byte-identical to the reviewed one (SHA-256 `e1aa49beeb0666a81b29d3689067015f5352670aac6755b7c779ad09eb88e91d`), so a fresh checkout installs the same library without carrying the file.

### Changed: choosing a network on the sign-in page

- **Network and address type are now two questions.** The single drop-down listed every chain and address type together. The card now asks for the network first — **Mainnet**, the official network with real funds, or **Testnet**, where coins have no value — and then for the address type.
- **The address type is a list that stays shut.** Only the chosen type is on screen; pressing it opens the other two over the form, and picking one closes it again. Mainnet offers **Legacy** and marks **ECDSA** and **PQ** as *soon*, since the node does not protect them there yet; testnet offers all three and opens on **ECDSA**. Every entry says what it is and shows an example address for the chosen network, its opening characters in bold — `N`, `nq1r` and `pq1z` on mainnet, `t`, `tnq1r` and `tpq1z` on testnet — cut at the end when it does not fit.
- **The card is in two halves.** A rule separates the network being opened from the wallet being opened on it. **Recover** and **Create new**, and the 12 / 24 word choice, are quieter tabs rather than filled buttons, so **Sign in** is the only thing on the card that looks like an action.
- **The old web wallet's derivation is a recovery option.** Wallets made in the previous web wallet sit on a different derivation of the same Mainnet Legacy addresses, so it is now a checkbox beside the recovery words under **Recover**, instead of a separate entry in the network list. A new wallet can no longer be created on it.
