# Neurai WebWallet

Open-source, non-custodial web wallet for Neurai (XNA). Key derivation and transaction signing run in the browser. The wallet connects to Neurai Wallet Services over WSS by default. You can also configure a custom HTTP RPC node.

The application version is defined in [package.json](package.json). The header displays this version and the build date, and the footer displays the version.

## Features

- Create or restore a wallet, with an optional BIP39 passphrase and PIN-protected browser storage.
- Send and receive XNA, manage assets, inspect transaction history, sweep keys and sign messages.
- Select individual UTXOs with **Coin Control** in Send and see their combined amount. On desktop, the UTXO panel opens beside the send form; its state is retained while navigating within the same wallet session.
- Display pending transactions below the header across wallet sections.
- See the receive address on the home page, copy it with a click and scan the inline QR with black dots and a small Neurai logo. Click the QR to enlarge it.
- Handle XNA amounts using exact decimal strings and integer satoshis, including amounts beyond JavaScript's safe integer range.
- Choose WSS or a custom RPC server and inspect its reported chain, block height, headers, difficulty, verification progress and best block hash in Settings.
- View recovery words in a PIN-protected dialog. Closing it requires a new PIN verification on the next opening.
- [Privacy Pool](#privacy-pool) for XNA on testnet with Seldon v1.
- DePIN chat on testnet with classic and post-quantum pools. See [DePIN chat](#depin-chat).
- Silent payments (NIP-047) on testnet: receive with a reusable `tnsp1…` payment code on ECDSA witness wallets, and pay a code from any testnet wallet. See [Silent payments](#silent-payments).

## Networks and recovery

Choose the network in the **Network** selector on the login screen. The available choices depend on the build target.

| Login option | Network identifier | Derivation / use |
| --- | --- | --- |
| Mainnet Legacy | `xna` | BIP44 coin type **1900**; first receiving path `m/44'/1900'/0'/0/0` |
| Mainnet Old webwallet | `xna-legacy` | BIP44 coin type **0**; first receiving path `m/44'/0'/0'/0/0`, for wallets created with the old derivation |
| Testnet Legacy | `xna-legacy-test` | Legacy testnet derivation, coin type **1** |
| Testnet PQ | `xna-pq-strict-test` | Post-quantum strict witness v2, `tpq1z…` addresses; PQ-HD path `m_pq/100'/1'/0'/0'/i'` |
| Testnet ECDSA witness | `xna-ecdsa-test` | Strict ECDSA witness v3, `tnq1r…` addresses; path `m/84'/1'/0'/{0,1}/i` |

**The strict witness families (PQ and ECDSA witness) are disabled on mainnet in this application**: the node does not protect them there until they activate. On the reset testnet they are active from block 10. DePIN chat stays disabled on mainnet.

Generic AuthScript v1 (`nc1p…` / `tnc1p…`) is the address family for contracts, not a coin wallet, so the selector does not offer it on any chain. Earlier releases did: their **Testnet PQ** wallet (`xna-pq-test`) used that family and wrote its addresses `tnq1p…`. The node now uses the `tnq` prefix for ECDSA witness v3 and rejects those strings; the same scriptPubKey is written `tnc1p…`. **Testnet PQ** now derives strict PQ v2 addresses, so the same recovery words give different addresses there. Send refuses an old `nq1p…` / `tnq1p…` recipient with an explanation instead of rewriting it.

When restoring an older mainnet wallet, choose **Mainnet Old webwallet** if it used coin type 0. The same recovery words produce different addresses with different derivations or passphrases.

The legacy `?network=xna-test` URL handling remains as a compatibility fallback. Use the login selector to choose a network; a saved selection takes precedence over that fallback.

### PIN and passphrase

The PIN protects the encrypted wallet backup stored in the browser. It is not the BIP39 passphrase and does not replace a recovery backup. New browser backups use `pin-v3` with AES-GCM and PBKDF2-SHA-256 (600,000 iterations). The selected network and address derivation are authenticated with the backup. Choose a long, unique PIN. Someone with the browser data can try guesses offline.

Existing `pin-v2` backups open without being rewritten. They retain the earlier handling of trailing whitespace and the `|||` separator in the additional passphrase. New entries preserve the entire passphrase. When restoring older words, verify a known receive address before accepting funds.

**Lock wallet** reloads this tab and requires the PIN again. **Sign out and remove saved wallet** and **Reset wallet** remove the active saved backup after confirmation. Keep an independent backup of the words and any passphrase.

In **Settings → Wallet & recovery → View recovery words**, enter the wallet PIN to reveal the words. The dialog closes after one minute or when the tab is hidden. It never automatically copies the words to the clipboard.

If an additional passphrase is active, the dialog reminds you that **the words alone cannot restore that wallet**. The exact passphrase is also required and is not displayed in the recovery dialog. Back it up separately and never use a public example seed for funds.

### Sweep

Enter a private key to prepare a transfer into this wallet. Review the amounts, destination addresses and network fee before confirming. The node must provide the previous transactions through `getrawtransaction` so the wallet can check the fee. If submission is uncertain, check history before retrying.

## Local development

Use **Node.js 24.15.0** (see [.node-version](.node-version)) and npm. This is the Node version used for the current development checks.

```sh
git clone https://github.com/neuraiproject/neurai-webwallet.git
cd neurai-webwallet
npm install
npm start
```

The HTTP development server is available at `http://localhost:1234`. For HTTPS development:

```sh
npm run dev
```

Open `https://localhost:1234`. Camera scanning requires browser permission and a secure context; localhost HTTP can also qualify, so scanning is not inherently limited to `npm run dev`.

Some npm configurations block dependency installation scripts and report `allowScripts` warnings. Review the named packages if installation or native tooling fails; do not enable every dependency script indiscriminately. The project's own `postinstall` script generates `dist/commitHash.js` from the Git revision.

### Build targets

| Target | Development server | Production build |
| --- | --- | --- |
| All enabled networks (default) | `npm start` or `npm run start:all` | `npm run build` or `npm run build:all` |
| Mainnet only | `npm run start:mainnet` | `npm run build:mainnet` |
| Testnet only | `npm run start:testnet` | `npm run build:testnet` |

These target-specific scripts set `WALLET_BUILD` at build time. Their environment-variable syntax assumes a POSIX shell, such as Bash or WSL. Restricting a build to mainnet does not enable the mainnet witness families.

Production output is written to `dist/`. Serve its contents from a static web server over HTTPS. The build target is compiled into the JavaScript; changing it requires rebuilding. The `prestart` and `prebuild` scripts update `src/buildDate.ts`.

### Releases

Changing `version` in `package.json` on `master` publishes a GitHub release (`.github/workflows/release.yml`). For example, run `npm version patch --no-git-tag-version`, commit and merge. The workflow:

1. Skips the version if it already has a tag. Other edits to `package.json` therefore publish nothing.
2. Installs with `yarn install --frozen-lockfile`, then runs the typecheck and the tests.
3. Builds the three targets and zips each one: `neurai-webwallet-<version>-all.zip`, `-mainnet.zip` and `-testnet.zip`, plus `SHA256SUMS.txt`.
4. Creates the tag `<version>` (no `v`, like the existing tags) on the built commit, and a release with those files. A version with a suffix, such as `1.4.0-beta1`, is a pre-release.

The release notes are the `## <version>` section of `CHANGELOG.md`, or `## Unreleased` when there is none. The run can also be started from **Actions → Release → Run workflow** on `master`. The [Privacy Pool](#privacy-pool) worker and WebAssembly module ship in the static build.

## Docker Compose

The [Docker deployment guide](docker/README.md) covers local startup, HTTPS, credential rotation and monitoring. Nginx serves the wallet and a private Node.js gateway authenticates to both WSS services using Compose secrets. The browser uses the site's own WebSocket routes. Settings still offers a direct custom RPC connection.

## Wallet connection

| Chain | Default WebSocket service |
| --- | --- |
| Mainnet | `wss://wallet-main-wss.neurai.org/push` |
| Testnet | `wss://wallet-testnet-wss.neurai.org/push` |

### WebSocket access

Select a network and open **Settings → Wallet connection**. Docker deployments show **Wallet gateway** and need no user token. For a direct static build without a public client ID, enter the service's **WSS access token** and save. You can do this before signing in. The token stays in session storage for this endpoint and tab. A locked wallet closes the connection and retains that tab's configuration. **Restore defaults** clears the custom RPC override and the selected network's session token.

For a static deployment, the optional Parcel build variables `NEURAI_PUBLIC_WSS_MAINNET_TOKEN` and `NEURAI_PUBLIC_WSS_TESTNET_TOKEN` are **public client IDs visible to everyone who downloads the build**. Only use IDs intended for distribution. Keep private credentials and integration-test tokens out of these variables. To deploy different services, update [service.ts](src/connection/service.ts) and the explicit WSS origins in the [content security policy](public/index.html) together.

The wallet uses one socket per unlocked tab. It verifies `wss/2`, exact amounts, the expected network and genesis, the advertised RPC methods and the actual block zero before revealing addresses. Address subscriptions include change addresses. This lets the service associate those addresses with one session. Subscriptions, chain tips and reorganizations trigger a refresh. If a subscription limit is reached, the wallet refreshes over the same socket every 30 seconds. When asset mempool notifications are unavailable it also checks pending transactions every minute.

Wallet reads use `rpc.call`, signed DePIN messages use `depin.*` and broadcasts use `tx.broadcast`. The client checks the chain again before publishing and verifies the returned transaction ID locally. After a disconnect, it rejects outstanding calls, reconnects with increasing delays and renews subscriptions. It never automatically resends a transaction. If a reply was lost, check history before retrying.

### Custom RPC

Enable **Use custom RPC server** in **Settings → Wallet connection**, enter the URL and optional username and password, then save. Reload an open wallet to apply changes. Existing custom RPC settings remain active across upgrades and apply to both networks. To return to WSS while keeping a session token, uncheck the option and save. Neither mode automatically switches to the other on failure.

Use HTTPS for remote nodes. HTTP is allowed for `localhost` and `127.0.0.1`. The endpoint must support browser access and the required RPC calls. Use separate sign-in fields and keep secrets out of URL paths, which can be stored in endpoint and DePIN records. DePIN requires a URL without a query string.

Connections with credentials or a query string use browser session storage. Older credentials migrate when read. If the tab lacks the saved connection, re-enter it or explicitly restore defaults. Scripts running in the wallet origin can access session storage. Only use a trusted installation and RPC server.

Network details are fetched from the active wallet's RPC using `getblockchaininfo` every 30 seconds while Settings is mounted. Missing, blocked or failed responses are shown as unavailable rather than as a confirmed sync state.

## DePIN chat

Legacy and ECDSA witness wallets keep their dedicated Legacy chat address at `m/44'/1'/100'/0/0`. Strict PQ wallets use `m_pq/100'/1'/100'/0'/0'`. Hold a valid token from the pool at the address shown in Chat.

- **Classic pools (RPC 6)** accept the Legacy chat address. A spend reveals its public key. The optional burn action uses the testnet burn address.
- **PQ pools (RPC 7)** accept both chat addresses and use ML-KEM-768 for message encryption. Select a compatible endpoint under **Settings → Wallet connection**. Fund the chat address with one confirmed plain XNA coin, then choose **Register ML-KEM reception key**. Review the fee before publishing. The transaction publicly links the address to DePIN and returns the change to that address. The first confirmed key is permanent. The same words and passphrase recover it.

When recovering a wallet, capitalization and extra whitespace in the recovery words do not change the chat identity or ML-KEM key. Preserve the exact case and spacing of your passphrase. If an older tool registered a different reception key, compare its key ID before using the address.

The wallet verifies the pool descriptor and pins the pool identity on first contact. A subsequent change of identity or mode blocks messaging. The RPC server must support the pool's protocol, including `depingetkemkeys` for RPC 7. The node needs the public key, address and transaction indexes for registration.

## Privacy Pool

**Seldon v1 is experimental and testnet-only.** Use test funds. Open **Privacy → Open private wallet** with the same recovery words, passphrase and account number as in NeuraiWallet. Start with account 0. Accounts 0–63 are supported. Seldon cannot import C7 notes or receive at old `tnzk1…` addresses.

- **Operations** shows the net amount, fee and total before you approve a transaction. The five pool fees are 0.1, 0.2, 0.4, 0.8 and 1.6 XNA.
  - **Deposit** uses one confirmed XNA output equal to the total from an ECDSA witness or strict PQ wallet. If needed, approve a transparent self-payment and its separate network fee first. After confirmation the wallet prepares a deposit using that exact output. Review and approve it separately. The deposit completes when the private receipt is verified.
  - **Private payment** sends to an SLA1 address. The wallet can select an exact note, split a larger note or join two notes. Legacy wallets can also receive, pay privately and withdraw.
  - **Withdrawal** requires a single note equal to the total. The amount and testnet destination become public. Supported outputs are ECDSA witness, PQ, AuthScript and P2SH.
- **Address** shows the account’s private receiving address. Copy all 2,596 characters starting with `xsel534c4131` or display its QR code.
- **Activity** lists confirmed receipts and spends for the selected account. **Check spend** opens the corresponding transaction in **Disclosures**.
- **Disclosures** creates a payment proof for the first private output of a confirmed transfer. Verify a proof with the independently expected address and net amount. Enter the wallet PIN to export a read key. View keys reveal incoming payments and change. Audit keys also reveal spending. Copies of either key can expose past and future activity.

Opening the pool starts a local worker. Leaving the page or locking the account closes it. An approved transaction is encrypted in browser storage before submission. After an interruption, reopen the same wallet and account to check its status. The wallet never resubmits automatically. Use one device and one tab at a time. Removing the saved wallet also removes this pending record.

The build includes the worker and `seldon.wasm` from [neurai-privacy](https://www.npmjs.com/package/@neuraiproject/neurai-privacy). Serve the complete build over HTTPS or localhost. The SDK checks the module, verifier profile, testnet genesis and activation at height 10. Use a trusted validating node with `-txindex=1` and `-prune=0`. Sync reads `getseldonstate` and `getseldonupdates` in pages of up to 4,096 blocks, with full block reads on older nodes or relays. Proofs, private addresses and read keys stay in the browser during sync.

## Silent payments

Silent payments (NIP-047) let a wallet publish one payment code and still receive every payment at a new address that only it can find. They are active on testnet only; mainnet waits for the unified fork. The protocol comes from the [`@neuraiproject/neurai-silent-payments`](https://www.npmjs.com/package/@neuraiproject/neurai-silent-payments) package.

- **Receiving.** Only **Testnet ECDSA witness** wallets have a code, as in the node's wallet. Their keys derive from the recovery words and passphrase at `m/352'`. The Receive page shows the code and its QR. The wallet finds payments by reading the node's index of candidate transactions, which needs a node started with `-silentpaymentindex`: `getsilentpaymentindexinfo`, then `getsilentpaymenttweaksrange` in pages of 1,000 blocks. Words made here start at the current block. Imported words read the whole index once, which is about 12 MB on the public testnet node; later openings read only new blocks.
- **Balance, history and spending.** Coins received at the code count in the balance, and their movements appear in the activity and History. **Silent payments** on the Send page lists them. They are only spent when selected, never together with the wallet's other coins, and their change returns to the wallet's own code.
- **Paying a code.** Every testnet wallet can pay a code written in the To field, in XNA. ECDSA witness wallets pay it directly. Legacy and PQ coins cannot be the inputs of a payment to a code, so those wallets pay in two transactions: first to their own ECDSA address (`m/84'/1'/0'/1/0`, same recovery words), then from there to the code. Both are signed and recorded in the browser before the first is broadcast. A payment left halfway can be finished from the home page. If its second transaction is refused for good, the coins stay at that ECDSA address, which the same words open as a Testnet ECDSA wallet.
- **Local record.** Payments found (with their tweaks), how far the index was read and unfinished two-step payments are kept in local storage under `silent_payments:<network>`, encrypted with AES-GCM under a key derived from the code's scan key. Signing out removes the record.

## Validation

```sh
npm test -- --runInBand
npx tsc --noEmit
npm run build
```

Additional commands:

```sh
npm run test:watch
npm run test:coverage
```

The Jest suites in [test/__tests__](test/__tests__) cover exact amounts, network derivation, UTXO selection and Coin Control, silent payments, recovery PIN verification, Settings, pending transactions, Seldon deposits, payments, proofs and withdrawals with the packaged WASM and a simulated chain, DePIN logic and other wallet utilities. The coverage command currently collects from `src/utils`; it is not a whole-application coverage report.

### Optional live services and regtest integration

The opt-in integration tests use fresh addresses and read-only requests. Set test tokens in the environment of the test process. Avoid committing them or including them in shell history.

- `npm run test:testnet` uses `TEST_WSS_TESTNET_TOKEN`. It checks wallet discovery, subscriptions, the genesis, asset marker, Seldon activation, verifier profile and compact updates, silent payment index and signed DePIN responses.
- `npm run test:mainnet` uses `TEST_WSS_MAINNET_TOKEN`. It checks wallet discovery, subscriptions, the genesis, balances, mempool, UTXOs, history and address validation.

The offline suite simulates transaction funding, broadcast receipts and lost replies. No live test broadcasts funds.

`NEURAI_REGTEST_CONTAINER=your-regtest-container npm run test:regtest:depin` starts a disposable PQ pool and tests registration, group messages and private replies with Legacy and strict PQ holders. Use a dedicated container with Python 3, the daemon and CLI paths below, a free loopback port 19444 and a node supporting RPC 7 and ML-KEM-768. The test substitutes the regtest genesis only inside Jest.


[test/regtest/published-large-amounts.cjs](test/regtest/published-large-amounts.cjs) exercises Legacy, PQ AuthScript, PQ strict and ECDSA witness transactions with large XNA amounts against a real regtest node. It is separate from `npm test`.

It requires an existing, running Docker container containing `/usr/local/bin/neuraid-regtest`, `/usr/local/bin/neurai-cli-regtest` and `/opt/NEURAI_SOURCE_REVISION`, built from a node that knows the `nc` / `pq` / `nq` address prefixes (Neurai-DePIN `0fe5a74` or later). It starts an isolated node data directory, mines test blocks and broadcasts regtest transactions:

```sh
NEURAI_REGTEST_CONTAINER=your-regtest-container node test/regtest/published-large-amounts.cjs
```

Review the script's container requirements before running it; a generic Neurai Docker image may not provide those binaries.

## Related documentation

- [ESP32 storage integration](ESP32_README.md)
- [License](LICENSE)

