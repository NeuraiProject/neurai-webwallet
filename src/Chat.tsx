import { Events, triggerEvent } from "./Events";
import { compareAmounts, decimalToSatoshis, satoshisToDecimal } from "./exactAmounts";
import React from "react";
import { IconSend } from "./icons";
import { Wallet } from "@neuraiproject/neurai-jswallet";
import { useDePINChat } from "./hooks/useDePINChat";
import { marked } from "marked";
import DOMPurify from "dompurify";
import { FaBomb, FaFireFlameCurved, FaQrcode, FaRegClock, FaRegCircleCheck, FaRegCopy, FaRobot, FaUserGroup, FaBars, FaXmark, FaArrowDown, FaArrowUp } from "react-icons/fa6";
import { betterAlert, betterToast, betterConfirm } from "./betterDialog";
import { getBurnAddressForOperation } from '@neuraiproject/neurai-create-transaction';
import { buildRegistration, registrationState } from './depin/registration';
import type { DepinChatIdentity } from "./utils/depinChatIdentity";
import { normalizeAssetAmount, shortenAddress, formatUnixTimestampNoSeconds, formatUnixTimestampNoSecondsShortYear } from './utils/formatting';
import { parsePubkeyMaybe, parsePubkeyRevealedMaybe } from './utils/cryptoUtils';
import { getAssetType, getAssetIcon, getAssetTypeLabel } from './utils/assetUtils';
import { assetEligibility, isEligible, type AssetEligibility } from './depin/eligibility';
import { copyToClipboard, autoResizeTextarea, scrollToLastUnread } from './utils/domUtils';
import { extractBotModel, computeExpiresDate, getUnreadCount } from './utils/messageUtils';
import { pickForcedUtxosForAmount } from './utils/utxoUtils';
import { isBaseAssetName } from "./utils";
import type { PubkeyResponse, UTXOResponse } from "./types/rpc";
import './styles/chat.css';

const decorativeIconProps = { "aria-hidden": true, focusable: false } as const;

interface Message {
  id: number;
  text: string;
  sender: "user" | "bot";
  timestamp: Date;
  // DePIN specific fields
  senderAddress?: string;
  sendDate?: string;
  expiresDate?: string;
  isDePIN?: boolean;
  token?: string;
  unixTimestamp?: number;
  delivery?: "pending" | "confirmed";
  deliveryKey?: string;
}

interface DePINMessage {
  recipient: string;
  sender: string;
  message: string;
  timestamp: number;
  date: string;
  expires: string;
}

type AssetValidityStatus = {
  has_asset: boolean;
  amount?: number | string;
  valid?: 0 | 1;
  blocked?: boolean;
};

type MsgInfo = {
  maxmessagesize?: number;
  messageexpiryhours?: number;
  maxpoolsizemb?: number;
  cipher?: string;
};

type TransactionDebug = {
  inputs?: Array<{ address?: unknown }>;
  UTXOs?: Array<{ address?: unknown }>;
  signedTransaction?: unknown;
};

type ForcedUtxo = NonNullable<Parameters<Wallet["createTransaction"]>[0]["forcedUTXOs"]>[number];

interface ChatProps {
  wallet: Wallet;
  assets: unknown[];
  mempool: unknown;
  depinChatIdentity?: DepinChatIdentity | null;
  /** Wallet chain: decides availability and identifies the pinned pool. */
  chain: string;
  /**
   * The RPC URL actually in use. Passed in rather than read off `wallet`:
   * jswallet captures it in a closure and never exposes it, and a pin recorded
   * against the wrong endpoint would be applied to another server.
   */
  rpcUrl: string;
}

export function Chat({ wallet, assets, mempool, depinChatIdentity, chain, rpcUrl }: ChatProps) {
  // Cache de mensajes por pestaña para evitar recalcular
  const [messagesByTab, setMessagesByTab] = React.useState<Map<string, Message[]>>(new Map());

  // Mensajes pendientes por pestaña (optimistic UI)
  const [pendingMessagesByTab, setPendingMessagesByTab] = React.useState<Map<string, Message[]>>(new Map());

  // Último mensaje leído por pestaña (para scroll y unreadCount)
  const [lastReadMessageByTab, setLastReadMessageByTab] = React.useState<Map<string, string>>(new Map());
  const [inputText, setInputText] = React.useState("");
  const [showAssets, setShowAssets] = React.useState(false);
  const [assetAddresses, setAssetAddresses] = React.useState<Record<string, string>>({});
  const [chatAssets, setChatAssets] = React.useState<Record<string, number | string>>({});
  const [selectedAsset, setSelectedAsset] = React.useState<string | null>(null);
  const [selectedAddress, setSelectedAddress] = React.useState<string | null>(null);
  const [isConnected, setIsConnected] = React.useState(false);
  const [validityStatus, setValidityStatus] = React.useState<AssetValidityStatus | null>(null);
  const [msgInfo, setMsgInfo] = React.useState<MsgInfo | null>(null);
  const [messageExpiryHours, setMessageExpiryHours] = React.useState<number | null>(null);
  const messagesEndRef = React.useRef<Map<string, HTMLDivElement | null>>(new Map());
  const chatInputRef = React.useRef<HTMLTextAreaElement>(null);

  // Estado para el listado de direcciones con pubkeys
  const [showDepinAddressQr, setShowDepinAddressQr] = React.useState(false);
  const [isBurningDepinPubkey, setIsBurningDepinPubkey] = React.useState(false);
  const [isSidebarOpen, setSidebarOpen] = React.useState(true); // Default open on desktop? Maybe make responsive later

  // Preparar lista de recipients para el hook (address + pubkey)

  const chatAddress = depinChatIdentity?.address ?? null;
  const depinAddressText = chatAddress ?? selectedAddress ?? "";
  const depinAddressQrSrc = depinAddressText
    ? "https://api.qrserver.com/v1/create-qr-code/?size=400x400&data=" + encodeURIComponent(depinAddressText)
    : "";
  const canShowDepinQr = !!depinAddressText;
  const canCopyDepinAddress = !!chatAddress;

  // Keep selectedAddress pinned to the dedicated chat address (account 100)
  React.useEffect(() => {
    if (chatAddress) {
      setSelectedAddress(chatAddress);
    }
  }, [chatAddress]);

  // Tab state for private conversations
  const [activeTab, setActiveTab] = React.useState<string>("group");
  const [closedTabs, setClosedTabs] = React.useState<Map<string, number>>(new Map()); // Map<address, closeTimestamp>

  // Hook DePIN para mensajería
  const {
    groupMessages,
    privateConversations,
    isPolling,
    setIsPolling,
    error: depinError,
    stats,
    lastPoll,
    sendMessage: sendDePINMessage,
    refreshMessages,
    fetchStats,
    createPrivateConversation,
    contacts,
    checkAssetValidity,
    pool,
    client,
  } = useDePINChat({
    wallet,
    chain,
    rpcUrl,
    selectedAsset,
    chatAddress: selectedAddress,
    identity: depinChatIdentity ?? null,
  });

  const pqPool = pool?.pin.protocol === 7;
  const [keyState, setKeyState] = React.useState<'checking' | 'missing' | 'confirmed' | 'mismatch' | 'unavailable'>('checking');
  const [registering, setRegistering] = React.useState(false);
  const [registrationPending, setRegistrationPending] = React.useState(false);

  React.useEffect(() => {
    setKeyState('checking');
    setRegistrationPending(false);
    if (!client || !pool || !chatAddress) return;
    let cancelled = false;
    let timer: number | undefined;
    const check = async () => {
      try {
        const response = await wallet.rpc('getpubkey', [chatAddress]) as PubkeyResponse;
        const reader = pqPool ? await client.identity() : null;
        if (cancelled) return;
        if (pqPool && (!reader || !('kemKeyId' in reader))) throw new Error('Missing reception key.');
        const state = reader && 'kemKeyId' in reader
          ? registrationState(response, reader)
          : ((parsePubkeyRevealedMaybe(response) ?? !!parsePubkeyMaybe(response)) ? 'confirmed' : 'missing');
        setKeyState(state);
        if (state === 'confirmed' || state === 'mismatch') {
          setRegistrationPending(false);
          return;
        }
      } catch {
        if (!cancelled) setKeyState('unavailable');
      }
      if (!cancelled) timer = window.setTimeout(check, 25_000);
    };
    void check();
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [client, pool, pqPool, wallet, chatAddress]);

  const depinChatPubkeyRevealed = keyState === 'confirmed' ? true : keyState === 'missing' ? false : null;
  const keyReady = pqPool ? keyState === 'confirmed' : depinChatPubkeyRevealed !== false;
  const canBurnDepinPubkey = pool?.pin.protocol === 6 && !isBurningDepinPubkey &&
    keyState === 'missing' && !!chatAddress && !!depinChatIdentity?.wif;
  const burnDepinPubkeyAddress = getBurnAddressForOperation('xna-test', 'ISSUE_ROOT');

  async function registerKey() {
    if (!pqPool || !client || !depinChatIdentity || registering || registrationPending || keyState !== 'missing') return;
    setRegistering(true);
    const generation = client.generation;
    try {
      const reader = await client.identity();
      if (!('kemKeyId' in reader)) throw new Error('Missing reception key.');
      const tx = await buildRegistration((method, params) => wallet.rpc(method, params as never[]), depinChatIdentity, reader);
      if (client.generation !== generation) return;
      const approved = await betterConfirm('Register ML-KEM reception key?',
        `This permanently links ${reader.address} to DePIN and reveals its signing public key. The remaining XNA returns to this address. Network fee ${tx.fee} XNA.

Key ID ${reader.kemKeyId}` +
        (reader.receiveWarning ? '\n\n' + reader.receiveWarning : ''), { confirmLabel: 'Register key' });
      if (!approved || client.generation !== generation) return;
      const latest = await wallet.rpc('getpubkey', [reader.address]);
      if (registrationState(latest, reader) !== 'missing' || client.generation !== generation) return;
      await wallet.sendRawTransaction(tx.signed);
      if (client.generation !== generation) return;
      setRegistrationPending(true);
      triggerEvent(Events.INFO__TRANSFER_IN_PROCESS);
    } catch (error) {
      betterAlert('Reception key registration', error instanceof Error ? error.message : 'Check transaction status before retrying.');
    } finally {
      setRegistering(false);
    }
  }

  const handleBurnDepinPubkey = React.useCallback(async () => {
    if (!canBurnDepinPubkey || !client) return;
    const generation = client.generation;

    if (!chatAddress || !depinChatIdentity?.wif) {
      betterAlert("Error", "DePIN Chat identity is not available. Please unlock your mnemonic and reload.");
      return;
    }

    const privateKey = depinChatIdentity.wif;
    const minSendXna = 1;
    const burnAmountXna = 0.1;
    const requiredSats = decimalToSatoshis("0.11");

    setIsBurningDepinPubkey(true);
    try {
      const baseUtxosRaw = await wallet.rpc("getaddressutxos", [
        {
          addresses: [chatAddress],
        },
      ]) as unknown;

      const baseUtxos: UTXOResponse[] = Array.isArray(baseUtxosRaw)
        ? (baseUtxosRaw as UTXOResponse[])
        : [];
      const filtered = baseUtxos.filter((u) =>
        isBaseAssetName(u?.assetName ?? wallet.baseCurrency, wallet.baseCurrency)
      );
      const { picked, sumSats } = pickForcedUtxosForAmount(filtered, requiredSats);

      if (!picked.length || sumSats < requiredSats) {
        betterAlert(
          "Insufficient funds",
          `Send at least ${minSendXna} ${wallet.baseCurrency} to the DePIN address and try again:\n\n${chatAddress}`
        );
        return;
      }

      const forcedUTXOs: ForcedUtxo[] = picked.map((utxo) => {
        const outputIndex = utxo.outputIndex ?? utxo.vout;
        const script = utxo.script ?? utxo.scriptPubKey;
        if (!utxo.txid || outputIndex === undefined || !Number.isInteger(outputIndex) || outputIndex < 0 || !script) {
          throw new Error("Incomplete UTXO returned for the DePIN address");
        }
        return {
          utxo: { ...utxo, txid: utxo.txid, outputIndex,
            script, value: satoshisToDecimal(utxo.satoshis), address: chatAddress, assetName: wallet.baseCurrency },
          address: chatAddress,
          privateKey,
        };
      });

      const tx = await wallet.createTransaction({
        toAddress: burnDepinPubkeyAddress,
        assetName: wallet.baseCurrency,
        amount: burnAmountXna,
        forcedUTXOs,
        forcedChangeAddressBaseCurrency: chatAddress,
        forcedChangeAddressAssets: chatAddress,
      });

      // Safety: do not allow the wallet to add inputs from other addresses.
      // If it does, abort before broadcasting.
      const debug = (tx as { debug?: TransactionDebug } | null)?.debug;
      const inputAddresses: string[] = Array.isArray(debug?.inputs)
        ? debug.inputs
          .map((input) => (typeof input?.address === "string" ? input.address : null))
          .filter((address): address is string => typeof address === "string")
        : [];
      const utxoAddresses: string[] = Array.isArray(debug?.UTXOs)
        ? debug.UTXOs
          .map((utxo) => (typeof utxo?.address === "string" ? utxo.address : null))
          .filter((address): address is string => typeof address === "string")
        : [];
      const allAddresses = Array.from(new Set([...inputAddresses, ...utxoAddresses]));
      const hasForeignInputs = allAddresses.some((a) => a !== chatAddress);
      if (hasForeignInputs) {
        betterAlert(
          "Insufficient funds",
          `The burn transaction would require funds from another address.\n\nSend at least ${minSendXna} ${wallet.baseCurrency} to the DePIN address and try again:\n\n${chatAddress}`
        );
        return;
      }

      const raw = debug?.signedTransaction;
      if (!raw || typeof raw !== "string") {
        throw new Error("Failed to create a signed burn transaction");
      }

      if (client.generation !== generation) return;
      const approved = await betterConfirm('Reveal chat public key?',
        `Burn ${burnAmountXna} testnet XNA from ${chatAddress} plus a network fee of ${tx.debug.fee} XNA?`,
        { confirmLabel: 'Burn and reveal' });
      if (!approved || client.generation !== generation) return;
      await wallet.sendRawTransaction(raw);
      triggerEvent(Events.INFO__TRANSFER_IN_PROCESS);
      betterToast("✓ Burn transaction sent");
    } catch (error) {
      console.error("Burn pubkey error", error);
      betterAlert(
        "Error",
        `Unable to burn from the DePIN address. Send at least ${minSendXna} ${wallet.baseCurrency} to the DePIN address and try again:\n\n${chatAddress}`
      );
    } finally {
      setIsBurningDepinPubkey(false);
    }
  }, [canBurnDepinPubkey, client, chatAddress, depinChatIdentity?.wif, wallet, burnDepinPubkeyAddress]);

  // Wrapper for computeExpiresDate with local messageExpiryHours
  const computeExpiresDateLocal = React.useCallback(
    (unixTimestamp: number) => computeExpiresDate(unixTimestamp, messageExpiryHours, formatUnixTimestampNoSecondsShortYear),
    [messageExpiryHours]
  );

  // Wrapper for getUnreadCount with local state
  const getUnreadCountLocal = React.useCallback(
    (address: string) => getUnreadCount(address, lastReadMessageByTab, messagesByTab),
    [lastReadMessageByTab, messagesByTab]
  );

  // Wrapper for scrollToLastUnread with local refs
  const scrollToLastUnreadLocal = React.useCallback(
    (tabKey: string) => scrollToLastUnread(tabKey, lastReadMessageByTab, messagesByTab, messagesEndRef.current),
    [lastReadMessageByTab, messagesByTab]
  );

  // On-chain holder validity, one entry per asset once it has been asked for.
  const [validityByAsset, setValidityByAsset] = React.useState<Record<string, AssetValidityStatus | null>>({});

  /**
   * The chat is for DePIN tokens and only for those, so the picker shows a
   * decision per asset rather than a filtered list: a token that cannot be used
   * is more useful shown with its reason than quietly missing.
   */
  const eligibilityByAsset = React.useMemo<Record<string, AssetEligibility>>(() => {
    const context = {
      chain,
      poolRoot: (pool?.info.token as string | undefined) ?? null,
      pubkeyRevealed: keyReady,
      pqPool,
    };
    const out: Record<string, AssetEligibility> = {};
    for (const [assetName, amount] of Object.entries(chatAssets)) {
      if (isBaseAssetName(assetName, wallet.baseCurrency)) continue;
      out[assetName] = assetEligibility(assetName, amount, context, validityByAsset[assetName] ?? null);
    }
    return out;
  }, [chatAssets, chain, pool, keyReady, pqPool, validityByAsset, wallet.baseCurrency]);

  const isValidMessagingAssetLocal = React.useCallback(
    (assetName: string) => isEligible(eligibilityByAsset[assetName] ?? ({ selectable: false, reason: 'no-balance' } as AssetEligibility)),
    [eligibilityByAsset]
  );

  // Holder validity costs one RPC per asset, so it is only asked for tokens
  // that already passed every cheaper check.
  React.useEffect(() => {
    if (!showAssets || !pool) return;
    let cancelled = false;
    (async () => {
      for (const [assetName, decision] of Object.entries(eligibilityByAsset)) {
        if (cancelled) return;
        if (decision.reason !== 'checking-holding') continue;
        if (validityByAsset[assetName] !== undefined) continue;
        const address = assetAddresses[assetName];
        if (!address) continue;
        const validity = (await checkAssetValidity(assetName, address)) as AssetValidityStatus | null;
        if (cancelled) return;
        setValidityByAsset((prev) => ({ ...prev, [assetName]: validity }));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [showAssets, pool, eligibilityByAsset, validityByAsset, assetAddresses, checkAssetValidity]);

  // Update message cache when DePIN data changes
  React.useEffect(() => {
    const isDepinExpired = (m: Pick<Message, "isDePIN" | "unixTimestamp" | "timestamp">) => {
      if (!m.isDePIN) return false;
      if (!messageExpiryHours || messageExpiryHours <= 0) return false;

      const ts = typeof m.unixTimestamp === "number"
        ? m.unixTimestamp
        : Math.floor(m.timestamp.getTime() / 1000);

      const expiresAt = ts + messageExpiryHours * 60 * 60;
      return Math.floor(Date.now() / 1000) >= expiresAt;
    };

    const newCache = new Map<string, Message[]>();

    // Process group messages
    const groupDepinMessages = groupMessages.map((msg) => {
      const senderType: "user" | "bot" = msg.sender === selectedAddress ? "user" : "bot";
      const unixTimestamp = msg.timestamp;
      const messageHash = msg.messageHash || '';
      const stableId = messageHash ? parseInt(messageHash.substring(0, 8), 16) : Date.now();

      return {
        id: stableId,
        text: msg.message,
        sender: senderType,
        timestamp: new Date(unixTimestamp * 1000),
        token: selectedAsset ?? undefined,
        unixTimestamp,
        deliveryKey: `${selectedAsset}|${msg.sender}|${unixTimestamp}|${msg.message}`,
        senderAddress: msg.sender,
        sendDate: formatUnixTimestampNoSeconds(unixTimestamp),
        expiresDate: computeExpiresDateLocal(unixTimestamp) ?? '',
        isDePIN: true,
        delivery: "confirmed" as const,
      };
    });

    const groupPending = pendingMessagesByTab.get("group") || [];
    const groupConfirmedKeys = new Set(groupDepinMessages.map(m => m.deliveryKey));
    const groupStillPending = groupPending.filter(m => m.deliveryKey && !groupConfirmedKeys.has(m.deliveryKey));
    const allGroupMessages = [...groupDepinMessages, ...groupStillPending].filter(m => !isDepinExpired(m));
    allGroupMessages.sort((a, b) => {
      const ta = (a.unixTimestamp ?? Math.floor(a.timestamp.getTime() / 1000)) * 1000;
      const tb = (b.unixTimestamp ?? Math.floor(b.timestamp.getTime() / 1000)) * 1000;
      return ta - tb;
    });

    newCache.set("group", allGroupMessages);

    // Process private conversations
    for (const [address, conversation] of privateConversations.entries()) {
      const privateDepinMessages = conversation.messages.map((msg) => {
        // En una conversación con uno mismo (notas personales), mostrar los mensajes confirmados
        // a la izquierda (como "bot") para que parezca que "vienen de fuera" tras ser grabados en el pool.
        const isSelfChat = address === selectedAddress;
        const senderType: "user" | "bot" = (msg.sender === selectedAddress && !isSelfChat) ? "user" : "bot";
        
        const unixTimestamp = msg.timestamp;
        const messageHash = msg.messageHash || '';
        const stableId = messageHash ? parseInt(messageHash.substring(0, 8), 16) : Date.now();

        return {
          id: stableId,
          text: msg.message,
          sender: senderType,
          timestamp: new Date(unixTimestamp * 1000),
          token: selectedAsset ?? undefined,
          unixTimestamp,
          deliveryKey: `${selectedAsset}|${msg.sender}|${unixTimestamp}|${msg.message}`,
          senderAddress: msg.sender,
          sendDate: formatUnixTimestampNoSeconds(unixTimestamp),
          expiresDate: computeExpiresDateLocal(unixTimestamp) ?? '',
          isDePIN: true,
          delivery: "confirmed" as const,
        };
      });

      const privatePending = pendingMessagesByTab.get(address) || [];
      const privateConfirmedKeys = new Set(privateDepinMessages.map(m => m.deliveryKey));
      const privateStillPending = privatePending.filter(m => m.deliveryKey && !privateConfirmedKeys.has(m.deliveryKey));
      const allPrivateMessages = [...privateDepinMessages, ...privateStillPending].filter(m => !isDepinExpired(m));
      allPrivateMessages.sort((a, b) => {
        const ta = (a.unixTimestamp ?? Math.floor(a.timestamp.getTime() / 1000)) * 1000;
        const tb = (b.unixTimestamp ?? Math.floor(b.timestamp.getTime() / 1000)) * 1000;
        return ta - tb;
      });
      newCache.set(address, allPrivateMessages);
    }

    setMessagesByTab(newCache);

    // Reabrir pestañas cerradas si hay mensajes nuevos posteriores al cierre
    setClosedTabs(prevClosed => {
      if (prevClosed.size === 0) return prevClosed;

      const updatedClosed = new Map(prevClosed);
      let hasChanges = false;

      for (const [address, closeTimestamp] of prevClosed.entries()) {
        const tabMessages = newCache.get(address) || [];
        if (tabMessages.length === 0) continue;

        // Verificar si hay algún mensaje posterior al cierre
        const hasNewMessage = tabMessages.some(msg => {
          const msgTimestamp = msg.unixTimestamp ?? Math.floor(msg.timestamp.getTime() / 1000);
          return msgTimestamp > closeTimestamp;
        });

        if (hasNewMessage) {

          updatedClosed.delete(address);
          hasChanges = true;
        }
      }

      return hasChanges ? updatedClosed : prevClosed;
    });
  }, [groupMessages, privateConversations, selectedAddress, selectedAsset, pendingMessagesByTab, messageExpiryHours, computeExpiresDateLocal]);

  // Get messages for current tab from cache
  const messages = messagesByTab.get(activeTab) || [];

  const renderBotMarkdown = (text: string) => {
    const html = DOMPurify.sanitize(
      marked.parse(text, {
        gfm: true,
        breaks: true,
      }) as string
    );

    return <div className="chat-md" dangerouslySetInnerHTML={{ __html: html }} />;
  };

  React.useEffect(() => {
    if (chatInputRef.current) {
      autoResizeTextarea(chatInputRef.current, 48);
    }
  }, [inputText]);

  // Marcar mensajes como leídos y hacer scroll cuando cambia la pestaña o llegan mensajes
  const prevMessagesStateRef = React.useRef<{ tab: string, length: number, lastHash: string }>({
    tab: activeTab,
    length: 0,
    lastHash: ''
  });

  React.useEffect(() => {
    const prev = prevMessagesStateRef.current;
    const currentHash = messages.length > 0 ? messages[messages.length - 1].deliveryKey || '' : '';

    // Si cambiamos de pestaña, hacer scroll al último no leído
    if (prev.tab !== activeTab && messages.length > 0) {
      setTimeout(() => scrollToLastUnreadLocal(activeTab), 100);
    }

    // Si llegan nuevos mensajes en la pestaña actual, scroll al final
    const shouldScroll = (
      prev.tab === activeTab &&
      (messages.length > prev.length || (messages.length > 0 && currentHash !== prev.lastHash)) &&
      isConnected
    );

    if (shouldScroll) {
      const endRef = messagesEndRef.current.get(activeTab);
      if (endRef) {
        endRef.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }
    }

    // Marcar todos los mensajes de esta pestaña como leídos
    if (messages.length > 0 && isConnected) {
      const lastMsg = messages[messages.length - 1];
      if (lastMsg.deliveryKey) {
        setLastReadMessageByTab(prev => {
          // Solo actualizar si el valor cambió
          const currentLastRead = prev.get(activeTab);
          if (currentLastRead !== lastMsg.deliveryKey) {
            const updated = new Map(prev);
            updated.set(activeTab, lastMsg.deliveryKey!);
            return updated;
          }
          return prev; // No cambiar el estado si el valor es el mismo
        });
      }
    }

    prevMessagesStateRef.current = {
      tab: activeTab,
      length: messages.length,
      lastHash: currentHash
    };
  }, [messages, activeTab, isConnected, scrollToLastUnread]);

  // Obtener stats periódicamente si está conectado
  React.useEffect(() => {
    if (isConnected && selectedAsset) {
      fetchStats();
      const interval = setInterval(fetchStats, 30000); // Cada 30 segundos
      return () => clearInterval(interval);
    }
  }, [isConnected, selectedAsset, fetchStats]);

  // Obtener configuración del pool (por ejemplo expiración) al conectar
  React.useEffect(() => {
    if (!isConnected) return;
    let cancelled = false;

    // The expiry comes from the pool description whose signature was verified,
    // not from a plain read of `depingetmsginfo`.
    const info = pool?.info as MsgInfo | undefined;
    const hours = typeof info?.messageexpiryhours === 'number' ? info.messageexpiryhours : null;
    if (!cancelled) {
      setMsgInfo(info ?? null);
      setMessageExpiryHours(hours);
    }

    return () => {
      cancelled = true;
    };
  }, [isConnected, pool]);

  const handleSend = async () => {


    if (inputText.trim() === "") {
      return;
    }


    // Verificar que hay un asset seleccionado
    if (!selectedAsset) {
      alert("Please select an asset first");
      return;
    }

    // Verificar que hay una dirección
    if (!selectedAddress) {
      alert("No address found for selected asset");
      return;
    }



    // Check for /private command
    const privateCommandMatch = inputText.trim().match(/^\/private\s+(\S+)$/);
    if (privateCommandMatch) {
      const targetAddress = privateCommandMatch[1];

      if (!contacts.some(contact => contact.address === targetAddress)) {
        betterAlert('Private message', 'Choose an address from the verified contact list.');
        return;
      }
      createPrivateConversation(targetAddress);

      // Switch to private tab
      setActiveTab(targetAddress);
      setInputText("");
      return;
    }

    const makeDeliveryKey = (
      token: string | null,
      senderAddress: string | null,
      unixTimestamp: number,
      text: string
    ) => {
      if (!token || !senderAddress) return null;
      return `${token}|${senderAddress}|${unixTimestamp}|${text}`;
    };

    // The routing tag for a private message is added by the hook, which is the
    // layer that knows the message is private. Adding it here too put it in
    // twice: one got stripped on arrival and the other stayed on screen, and
    // the optimistic copy — keyed on the clean text — never matched the
    // confirmed one, so it lingered forever.
    const messageToSend = inputText;
    const messageToDisplay = inputText;

    const unixTimestamp = Math.floor(Date.now() / 1000);
    const deliveryKey = makeDeliveryKey(selectedAsset, selectedAddress, unixTimestamp, messageToDisplay);

    // Optimistic UI: add message immediately as pending to the specific tab
    if (deliveryKey) {
      const sendDate = formatUnixTimestampNoSeconds(unixTimestamp);
      const expiresDate = computeExpiresDateLocal(unixTimestamp);
      const targetTab = activeTab; // The current tab where message is being sent



      const pendingMsg: Message = {
        id: Date.now(),
        text: messageToDisplay, // Display clean text
        sender: "user",
        timestamp: new Date(unixTimestamp * 1000),
        token: selectedAsset ?? undefined,
        unixTimestamp,
        delivery: "pending",
        deliveryKey,
        isDePIN: true,
        senderAddress: selectedAddress ?? undefined,
        sendDate,
        expiresDate,
      };

      setPendingMessagesByTab((prev) => {
        const updated = new Map(prev);
        const tabPending = updated.get(targetTab) || [];
        updated.set(targetTab, [...tabPending, pendingMsg]);
        return updated;
      });
    }

    // Clear input immediately
    setInputText("");

    try {
      // The active tab decides the kind: the group, or one holder. A private
      // message is encrypted to that holder and to us, and to nobody else.
      const result = await sendDePINMessage(
        messageToSend,
        activeTab === "group" ? undefined : activeTab,
        unixTimestamp,
      );

      // Refrescar mensajes después de un breve delay para dar tiempo al servidor
      setTimeout(async () => {

        await refreshMessages();
      }, 1000);

    } catch (error) {
      console.error("Error sending message:", error);
      const errorMessage = error instanceof Error ? error.message : String(error);
      // Rollback optimistic message if send fails
      if (deliveryKey) {
        setPendingMessagesByTab((prev) => {
          const updated = new Map(prev);
          const targetTab = activeTab;
          const tabPending = updated.get(targetTab) || [];
          updated.set(targetTab, tabPending.filter((m) => m.deliveryKey !== deliveryKey));
          return updated;
        });
      }
      alert(`Failed to send message: ${errorMessage}`);
    }
  };

  const handleDisconnect = () => {
    setIsConnected(false);
    setIsPolling(false);
    setSelectedAsset(null);
    setSelectedAddress(null);
    setPendingMessagesByTab(new Map());
    setActiveTab("group");
  };

  const handleKeyPress = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // Enter sends; Shift+Enter inserts newline
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  const loadAssetAddresses = async () => {
    setShowAssets(!showAssets);

    if (!showAssets && Object.keys(assetAddresses).length === 0) {
      if (!chatAddress || !depinChatIdentity) {
        alert("DePIN Chat identity is not available. Please log in/unlock your mnemonic and reload.");
        return;
      }

      const addresses: Record<string, string> = {};


      let balance: Record<string, unknown> | null = null;
      try {
        balance = (await wallet.rpc('listassetbalancesbyaddress', [chatAddress])) as Record<string, unknown> | null;

      } catch (error) {
        console.error('❌ RPC ERROR: listassetbalancesbyaddress failed for chat address');
        console.error(error);
        alert(`Failed to load chat assets for ${chatAddress}.\n\nMake sure your RPC supports listassetbalancesbyaddress and try again.`);
        return;
      }

      const nextChatAssets: Record<string, number | string> = {};
      if (balance && typeof balance === 'object') {
        for (const assetName of Object.keys(balance)) {
          if (isBaseAssetName(assetName, wallet.baseCurrency)) continue;
          const amount = normalizeAssetAmount(balance[assetName]);
          if (compareAmounts(amount, 0) <= 0) continue;
          nextChatAssets[assetName] = amount;
          addresses[assetName] = chatAddress;
        }
      }

      setChatAssets(nextChatAssets);
      setAssetAddresses(addresses);
    }
  };

  const handleAssetSelection = async (assetName: string) => {


    if (!keyReady) return;
    setSelectedAsset(assetName);
    const address = assetAddresses[assetName] || null;


    // Verificar que tenemos una dirección válida
    if (!address || address === "Not found in wallet" || address === "Error loading" || address === "Loading...") {
      console.error('ERROR: No valid address found for asset in assetAddresses');

      setSelectedAddress(null);
      alert(`Could not find a valid address for asset ${assetName}.\n\nPlease wait for the asset list to load completely and try again.`);
      return;
    }

    setSelectedAddress(address);


    setValidityStatus({ has_asset: true, valid: 1, blocked: false, amount: chatAssets[assetName] });
    setIsConnected(true);
    setIsPolling(true);

  };

  return (
    <div className="neurai-card">
      <h3 className="rebel-chat__header">
        <span />
        <span className="rebel-chat__depin-status">
          <span className="rebel-chat__depin-status-bold">
            <span
              aria-label="DePIN key status"
              title={pqPool ? `ML-KEM reception key — ${keyState}` :
                depinChatPubkeyRevealed === true
                  ? "PubKey revealed on-chain"
                  : depinChatPubkeyRevealed === false
                    ? "PubKey not revealed on-chain"
                    : "Checking pubkey status"
              }
              className={`rebel-chat__depin-indicator ${
                depinChatPubkeyRevealed === true
                  ? "rebel-chat__depin-indicator--revealed"
                  : depinChatPubkeyRevealed === false
                    ? "rebel-chat__depin-indicator--not-revealed"
                    : "rebel-chat__depin-indicator--checking"
              }`}
            />
            DePIN Address
          </span>
          {pool?.pin.protocol === 6 && (
            <span className="rebel-chat__icon-button-container">
              <span
                role="button"
                aria-label="Burn 0.1 XNA to reveal pubkey"
                aria-disabled={!canBurnDepinPubkey}
                title={
                  depinChatPubkeyRevealed === true
                    ? "PubKey already revealed"
                    : depinChatPubkeyRevealed === false
                      ? `Burn 0.1 ${wallet.baseCurrency} from ${shortenAddress(chatAddress ?? undefined)} to reveal pubkey`
                      : "Checking pubkey status"
                }
                tabIndex={canBurnDepinPubkey ? 0 : -1}
                onClick={canBurnDepinPubkey ? handleBurnDepinPubkey : undefined}
                onKeyDown={(event) => {
                  if (!canBurnDepinPubkey) return;
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    handleBurnDepinPubkey();
                  }
                }}
                className={`rebel-chat__burn-button ${isBurningDepinPubkey ? 'rebel-chat__burn-button--burning' : ''} ${depinChatPubkeyRevealed === false && !isBurningDepinPubkey ? 'rebel-chat__burn-button--active' : ''}`}
              >
                <FaFireFlameCurved
                  className={
                    depinChatPubkeyRevealed === false
                      ? "depin-flame depin-flame-lit rebel-chat__icon--block"
                      : "depin-flame depin-flame-done rebel-chat__icon--block"
                  }
                  {...decorativeIconProps}
                />
              </span>
            </span>
          )}
          <span
            role="button"
            aria-label="Show DePIN address QR"
            aria-disabled={!canShowDepinQr}
            tabIndex={canShowDepinQr ? 0 : -1}
            onClick={canShowDepinQr ? () => setShowDepinAddressQr((v) => !v) : undefined}
            onKeyDown={(event) => {
              if (!canShowDepinQr) return;
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                setShowDepinAddressQr((v) => !v);
              }
            }}
            className={`rebel-chat__qr-button ${canShowDepinQr ? 'rebel-chat__qr-button--active' : ''}`}
          >
            <FaQrcode className="rebel-chat__icon--inline" {...decorativeIconProps} />
          </span>
          <span className="rebel-chat__depin-address">
            <span className="rebel-chat__address-copy-wrapper">
              <span
                role="button"
                aria-label="Copy DePIN chat address"
                title="Copy"
                aria-disabled={!canCopyDepinAddress}
                tabIndex={canCopyDepinAddress ? 0 : -1}
                onClick={canCopyDepinAddress ? () => copyToClipboard(chatAddress ?? "") : undefined}
                onKeyDown={(event) => {
                  if (!canCopyDepinAddress) return;
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    copyToClipboard(chatAddress ?? "");
                  }
                }}
                className={`rebel-chat__copy-button ${canCopyDepinAddress ? 'rebel-chat__copy-button--active' : ''}`}
              >
                <FaRegCopy className="rebel-chat__icon--inline" {...decorativeIconProps} />
              </span>
              <span>{depinAddressText || "-"}</span>
            </span>
          </span>
        </span>
      </h3>

      {pqPool && keyState !== 'confirmed' && (
        <div className="neurai-stack" role="status">
          {keyState === 'checking' && 'Checking the ML-KEM reception key…'}
          {keyState === 'unavailable' && 'Cannot verify the reception key. Check that the RPC node has the public key index enabled.'}
          {keyState === 'mismatch' && 'This address has a different reception key on chain. It cannot be replaced. Check your recovery words and passphrase.'}
          {keyState === 'missing' && (registrationPending ? 'Waiting for the reception key to confirm…' : (
            <button type="button" className="neurai-btn--primary" disabled={registering} onClick={registerKey}>
              Register ML-KEM reception key
            </button>
          ))}
        </div>
      )}

      {showDepinAddressQr && depinAddressText && (
        <div className="rebel-chat__qr-container">
          <img
            alt="DePIN address QR"
            src={depinAddressQrSrc}
            className="rebel-chat__qr-image"
          />
        </div>
      )}

      <h3 className="rebel-chat__asset-header">
        <span>Asset Messaging</span>
        {selectedAsset && (
          <span className="rebel-chat__asset-current">
            {getAssetIcon(selectedAsset)} {selectedAsset}
          </span>
        )}
      </h3>

      {depinChatIdentity?.path && (
        <div className="rebel-chat__derivation-path">
          <strong>Derivation:</strong>{" "}
          <span>{depinChatIdentity.path}</span>
        </div>
      )}

      {depinError && <div role="alert" className="rebel-chat__error">{depinError}</div>}

      {/* Messaging Connection Controls - available for all asset types */}
      {selectedAsset && isValidMessagingAssetLocal(selectedAsset) && (
        <div className="rebel-chat__control-panel">
          {/* Status indicators */}
          <div className="rebel-chat__status-row">
            <div>
              <strong>Status:</strong>{" "}
              <span className={`rebel-chat__status-text ${isConnected ? 'rebel-chat__status-text--connected' : 'rebel-chat__status-text--disconnected'}`}>
                {isConnected ? "● Connected" : "○ Disconnected"}
              </span>
            </div>
            <div>
              <strong>Privacy:</strong>{" "}
              {pool ? (
                <span className="rebel-chat__privacy-active">
                  ● {pqPool ? "ML-KEM" : "Classic"} <span className="rebel-chat__privacy-key">({pool.fingerprint})</span>
                </span>
              ) : (
                <span className="rebel-chat__privacy-inactive">
                  ● Inactive
                </span>
              )}
            </div>
            {stats && (
              <>
                <div>
                  <strong>Messages:</strong> {stats.total_messages || 0}
                </div>
                <div>
                  <strong>Senders:</strong> {stats.unique_senders || 0}
                </div>
              </>
            )}
            {(lastPoll || msgInfo) && (
              <div>
                <strong>Last check:</strong> {lastPoll ? lastPoll.toLocaleTimeString() : "-"}
                {typeof msgInfo?.maxmessagesize === "number" && (
                  <>
                    {" "}| <strong>Max message:</strong>{" "}
                    {(msgInfo.maxmessagesize / 1024).toLocaleString(undefined, {
                      maximumFractionDigits: msgInfo.maxmessagesize % 1024 === 0 ? 0 : 1,
                    })}{" "}
                    KB
                  </>
                )}
                {typeof msgInfo?.messageexpiryhours === "number" && (
                  <>
                    {" "}| <strong>Expiry:</strong> {msgInfo.messageexpiryhours}h
                  </>
                )}
                {typeof msgInfo?.maxpoolsizemb === "number" && (
                  <>
                    {" "}| <strong>Max pool:</strong> {msgInfo.maxpoolsizemb} MB
                  </>
                )}
              </div>
            )}
          </div>

          {/* Validity status */}
          {validityStatus && (
            <div className={validityStatus.valid === 1 && !validityStatus.blocked ? "rebel-chat__success" : "rebel-chat__error"}>
              {validityStatus.valid === 1 && !validityStatus.blocked
                ? `✓ Valid DePIN asset${typeof msgInfo?.cipher === "string" && msgInfo.cipher.trim() ? ` | Cipher: ${msgInfo.cipher.trim()}` : ""}`
                : `✗ Invalid or blocked DePIN asset`}
            </div>
          )}
        </div>
      )}

      {/* Top Asset Selector & Chat Container */}
      <div className="rebel-chat__asset-selector-wrapper">

        {/* Asset List Button (Top) */}
        <div className="rebel-chat__asset-selector-header">
          <div className="rebel-chat__button-group">
            <button
              onClick={() => {
                setShowAssets(!showAssets);
                loadAssetAddresses();
              }}
              className="rebel-chat__select-asset-button"
            >
              {showAssets ? <FaArrowUp /> : <FaArrowDown />}
              {showAssets ? "Hide Asset List" : "Select Asset"}
            </button>


          </div>

          {selectedAsset && (
            <button
              onClick={handleDisconnect}
              className="rebel-chat__disconnect-button"
            >
              Disconnect
            </button>
          )}
        </div>

        {/* Asset List Slider Overlay */}
        <div className={`rebel-chat__asset-slider ${showAssets ? "rebel-chat__asset-slider--open" : "rebel-chat__asset-slider--closed"}`}>
          <div className="rebel-chat__asset-slider-content">
            <h4 className="rebel-chat__asset-slider-title">Select an Asset to Chat</h4>
            <table role="grid">
              <thead>
                <tr>
                  <th className="rebel-chat__asset-table-select">Select</th>
                  <th>Asset Name</th>
                  <th>Address</th>
                </tr>
              </thead>
              <tbody>
                {Object.entries(eligibilityByAsset).length === 0 ? (
                  <tr>
                    <td colSpan={3}>
                      This address holds no DePIN tokens. Messaging needs a token from the pool this
                      server serves.
                    </td>
                  </tr>
                ) : null}
                {Object.entries(eligibilityByAsset).map(([assetName, decision]) => {
                  const address = assetAddresses[assetName] || "Loading...";
                  const selectable = isEligible(decision);
                  const select = () => {
                    if (!selectable) return;
                    handleAssetSelection(assetName);
                    setShowAssets(false);
                  };

                  return (
                    <tr
                      key={assetName}
                      onClick={select}
                      aria-disabled={!selectable || undefined}
                      className={`rebel-chat__asset-row ${selectedAsset === assetName ? 'rebel-chat__asset-row--selected' : ''} ${selectable ? '' : 'opacity-60 cursor-not-allowed'}`}
                    >
                      <td className="rebel-chat__asset-table-select">
                        <input
                          type="radio"
                          name="selected-asset"
                          checked={selectedAsset === assetName}
                          disabled={!selectable}
                          onChange={select}
                          className="rebel-chat__asset-radio"
                        />
                      </td>
                      <td>
                        <span title={getAssetTypeLabel(assetName)}>{getAssetIcon(assetName)} </span>
                        {assetName}
                        {/* The reason travels with the row: a token that quietly
                            disappeared from the list would be a support ticket. */}
                        {selectable ? null : (
                          <div className="text-xs opacity-70">{decision.message}</div>
                        )}
                      </td>
                      <td className="rebel-chat__asset-address">
                        {address}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        <div className="rebel-chat__container">
          {/* Sidebar */}
          {isConnected && (
            <div className={`rebel-chat__sidebar ${isSidebarOpen ? "rebel-chat__sidebar--open" : "rebel-chat__sidebar--closed"}`}>
              {/* Sidebar Header */}
              <div className="rebel-chat__sidebar-header">
                <span className="rebel-chat__sidebar-title">Contacts</span>
                <span
                  role="button"
                  aria-label="Close contacts"
                  tabIndex={0}
                  onClick={() => setSidebarOpen(false)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      setSidebarOpen(false);
                    }
                  }}
                  className="rebel-chat__copy-button rebel-chat__copy-button--active"
                >
                  <FaXmark className="rebel-chat__icon--inline" {...decorativeIconProps} />
                </span>
              </div>

              {/* Sidebar Content */}
              <div className="rebel-chat__sidebar-content">
                {/* Group Item */}
                <div
                  onClick={() => { setActiveTab("group"); if (window.innerWidth < 768) setSidebarOpen(false); }}
                  className={`rebel-chat__sidebar-item ${activeTab === "group" ? "rebel-chat__sidebar-item--active" : ""}`}
                >
                  <div className="rebel-chat__sidebar-avatar rebel-chat__sidebar-avatar--group">
                    <FaUserGroup size={18} />
                  </div>
                  <div className="rebel-chat__sidebar-info">
                    <div className="rebel-chat__sidebar-name">Public Group</div>
                    <div className="rebel-chat__sidebar-subtitle">Everyone</div>
                  </div>
                  {getUnreadCountLocal("group") > 0 && (
                    <span className="rebel-chat__unread-badge">
                      {getUnreadCountLocal("group")}
                    </span>
                  )}
                </div>

                {/* Private Conversations */}
                {Array.from(privateConversations.entries())
                  .filter(([address]) => !closedTabs.has(address))
                  .sort((a, b) => b[1].lastMessageTime - a[1].lastMessageTime)
                  .map(([address, conversation]) => (
                    <div
                      key={address}
                      onClick={() => { setActiveTab(address); if (window.innerWidth < 768) setSidebarOpen(false); }}
                      className={`rebel-chat__sidebar-item ${activeTab === address ? "rebel-chat__sidebar-item--active" : ""}`}
                    >
                      <div className="rebel-chat__sidebar-avatar rebel-chat__sidebar-avatar--private rebel-chat__sidebar-avatar--initials">
                        {conversation.displayName.substring(0, 2).toUpperCase()}
                      </div>
                      <div className="rebel-chat__sidebar-info">
                        <div className="rebel-chat__sidebar-name">
                          {conversation.displayName}
                        </div>
                        <div className="rebel-chat__sidebar-subtitle">
                          {shortenAddress(address)}
                        </div>
                      </div>
                      {getUnreadCountLocal(address) > 0 && (
                        <span className="rebel-chat__unread-badge">
                          {getUnreadCountLocal(address)}
                        </span>
                      )}
                    </div>
                  ))}

                {/* Holders of this token, with a verified public key.
                    The list is presentation only: the recipient set a message
                    is actually encrypted to is resolved by the library at send
                    time, never from what is shown here. */}
                {contacts.filter((item) => item.address !== chatAddress && !privateConversations.has(item.address)).length > 0 && (
                  <>
                    <div className="rebel-chat__sidebar-section-header">Holders</div>
                    {contacts
                      .filter((item) => item.address !== chatAddress && !privateConversations.has(item.address))
                      .map((item) => (
                        <div
                          key={item.address}
                          onClick={() => {
                            createPrivateConversation(item.address);
                            if (window.innerWidth < 768) setSidebarOpen(false);
                          }}
                          className="rebel-chat__sidebar-item rebel-chat__sidebar-item--other"
                        >
                          <div className="rebel-chat__sidebar-avatar rebel-chat__sidebar-avatar--other">
                            👤
                          </div>
                          <div className="rebel-chat__sidebar-info">
                            <div className="rebel-chat__sidebar-name rebel-chat__sidebar-name--small">
                              {shortenAddress(item.address)}
                            </div>
                          </div>
                        </div>
                      ))}
                  </>
                )}

              </div>
            </div>
          )}

          {/* Main Content Area */}
          <div className="rebel-chat__main-content">
            {/* Chat Header for Main Content */}
            <div className="rebel-chat__main-header">
              {isConnected && !isSidebarOpen && (
                <button
                  onClick={() => setSidebarOpen(true)}
                  className="rebel-chat__sidebar-toggle-btn"
                >
                  <FaBars size={20} />
                </button>
              )}
              <div className="rebel-chat__main-header-title">
                {activeTab === "group" ? (
                  <>
                    <FaUserGroup className="text-blue-500" />
                    Public Group
                  </>
                ) : (
                  <>
                    <div className="rebel-chat__online-indicator"></div>
                    {privateConversations.get(activeTab)?.displayName || shortenAddress(activeTab)}
                  </>
                )}
              </div>
            </div>

            {/* Messages area - todas las pestañas siempre renderizadas */}
            <div className="rebel-chat__messages-area">
              {/* Pestaña General */}
              <div
                className={`rebel-chat__messages-container ${activeTab === "group" ? "rebel-chat__messages-container--active" : ""}`}
              >
                {(messagesByTab.get("group") || []).map((message) => (
                  <div key={message.id} id={`message-${message.id}`}>
                    <div className={`rebel-chat__message rebel-chat__message--${message.sender}`}>
                      <div className={`rebel-chat__message-bubble rebel-chat__message-bubble--${message.sender}`}>
                        {/* DePIN Message Format */}
                        {message.isDePIN && (
                          <>
                            {/* Sender (left) + Expires (right) */}
                            <div className={`rebel-chat__message-header rebel-chat__message-header--${message.sender}`}>
                              <span className="rebel-chat__message-sender">
                                {shortenAddress(message.senderAddress)}
                              </span>
                              {message.expiresDate && (
                                <span className="rebel-chat__message-expires">
                                  <FaBomb className="rebel-chat__icon--inline" {...decorativeIconProps} />
                                  <span className="rebel-chat__message-expires-text">{message.expiresDate}</span>
                                </span>
                              )}
                            </div>
                            {/* BOT model (if present in prefix) */}
                            {message.sender === "bot" && extractBotModel(message.text).model && (
                              <p className="rebel-chat__bot-model">
                                <FaRobot
                                  size={14}
                                  className="rebel-chat__icon--copy"
                                  {...decorativeIconProps}
                                />
                                {extractBotModel(message.text).model}
                              </p>
                            )}
                            {/* Message Content */}
                            <div className={`rebel-chat__message-body rebel-chat__message-body--${message.sender}`}>
                              {message.sender === "bot" ? renderBotMarkdown(extractBotModel(message.text).cleanText) : message.text}
                            </div>
                          </>
                        )}
                        {/* Regular Message Format */}
                        {!message.isDePIN && (
                          <div className={`rebel-chat__message-body rebel-chat__message-body--${message.sender}`}>
                            {message.sender === "bot" ? renderBotMarkdown(extractBotModel(message.text).cleanText) : message.text}
                          </div>
                        )}
                        <small className={`rebel-chat__message-timestamp rebel-chat__message-timestamp--${message.sender}`}>
                          {message.sender === "user" && message.delivery === "pending" && (
                            <FaRegClock
                              size={15}
                              color="#835608ff"
                              className="rebel-chat__delivery-icon"
                              {...decorativeIconProps}
                            />
                          )}
                          {message.sender === "user" && message.delivery === "confirmed" && (
                            <FaRegCircleCheck
                              size={15}
                              color="#22c55e"
                              className="rebel-chat__delivery-icon"
                              {...decorativeIconProps}
                            />
                          )}
                          {message.isDePIN && message.sendDate
                            ? message.sendDate
                            : message.timestamp.toLocaleTimeString()}
                        </small>
                      </div>
                    </div>
                  </div>
                ))}
                <div ref={(el) => { messagesEndRef.current.set("group", el); }} />
              </div>

              {/* Pestañas Privadas */}
              {Array.from(privateConversations.keys())
                .filter((address) => !closedTabs.has(address))
                .map((address) => (
                  <div
                    key={address}
                    className={`rebel-chat__messages-container ${activeTab === address ? "rebel-chat__messages-container--active" : ""}`}
                  >
                    {(messagesByTab.get(address) || []).map((message) => (
                      <div key={message.id} id={`message-${message.id}`}>
                        <div className={`rebel-chat__message rebel-chat__message--${message.sender}`}>
                          <div className={`rebel-chat__message-bubble rebel-chat__message-bubble--${message.sender}`}>
                            {/* DePIN Message Format */}
                            {message.isDePIN && (
                              <>
                                {/* Sender (left) + Expires (right) */}
                                <div className={`rebel-chat__message-header rebel-chat__message-header--${message.sender}`}>
                                  <span className="rebel-chat__message-sender">
                                    {shortenAddress(message.senderAddress)}
                                  </span>
                                  {message.expiresDate && (
                                    <span className="rebel-chat__message-expires">
                                      <FaBomb className="rebel-chat__icon--inline" {...decorativeIconProps} />
                                      <span className="rebel-chat__message-expires-text">{message.expiresDate}</span>
                                    </span>
                                  )}
                                </div>
                                {/* BOT model (if present in prefix) */}
                                {message.sender === "bot" && extractBotModel(message.text).model && (
                                  <p className="rebel-chat__bot-model">
                                    <FaRobot
                                      size={14}
                                      className="rebel-chat__icon--copy"
                                      {...decorativeIconProps}
                                    />
                                    {extractBotModel(message.text).model}
                                  </p>
                                )}
                                {/* Message Content */}
                                <div className={`rebel-chat__message-body rebel-chat__message-body--${message.sender}`}>
                                  {message.sender === "bot" ? renderBotMarkdown(extractBotModel(message.text).cleanText) : message.text}
                                </div>
                              </>
                            )}
                            {/* Regular Message Format */}
                            {!message.isDePIN && (
                              <div className={`rebel-chat__message-body rebel-chat__message-body--${message.sender}`}>
                                {message.sender === "bot" ? renderBotMarkdown(extractBotModel(message.text).cleanText) : message.text}
                              </div>
                            )}
                            <small className={`rebel-chat__message-timestamp rebel-chat__message-timestamp--${message.sender}`}>
                              {message.sender === "user" && message.delivery === "pending" && (
                                <FaRegClock
                                  size={15}
                                  color="#835608ff"
                                  className="rebel-chat__delivery-icon"
                                  {...decorativeIconProps}
                                />
                              )}
                              {message.sender === "user" && message.delivery === "confirmed" && (
                                <FaRegCircleCheck
                                  size={15}
                                  color="#22c55e"
                                  className="rebel-chat__delivery-icon"
                                  {...decorativeIconProps}
                                />
                              )}
                              {message.isDePIN && message.sendDate
                                ? message.sendDate
                                : message.timestamp.toLocaleTimeString()}
                            </small>
                          </div>
                        </div>
                      </div>
                    ))}
                    <div ref={(el) => { messagesEndRef.current.set(address, el); }} />
                  </div>
                ))}
            </div>

            {/* Input area */}
            <div className="rebel-chat__input-area">
              <div className="rebel-chat__input-wrapper">
                <textarea
                  ref={chatInputRef}
                  value={inputText}
                  onChange={(e) => {
                    setInputText(e.target.value);
                    autoResizeTextarea(e.target, 48);
                  }}
                  onInput={(e) => {
                    autoResizeTextarea(e.currentTarget, 48);
                  }}
                  onKeyDown={handleKeyPress}
                  placeholder=""
                  disabled={!isConnected}
                  rows={1}
                  className={`rebel-chat__textarea ${isConnected ? 'rebel-chat__textarea--active' : 'rebel-chat__textarea--disabled'}`}
                  onFocus={(e) => {
                    if (isConnected) {
                      e.target.classList.add('rebel-chat__textarea--focused');
                    }
                  }}
                  onBlur={(e) => {
                    e.target.classList.remove('rebel-chat__textarea--focused');
                  }}
                />
                <IconSend
                  onClick={handleSend}
                  className="rebel-chat__send-icon rebel-chat__icon--block"
                  aria-label={!isConnected ? "Select an asset first" : "Send message"}
                />
              </div>
              {/* Private command indicator */}
              {inputText.trim().match(/^\/private\s+(\S+)$/) && (
                <div className="rebel-chat__private-command-indicator">
                  <span className="rebel-chat__private-command-emoji">💬</span>
                  <span>Press Enter to open private conversation with {inputText.trim().match(/^\/private\s+(\S+)$/)?.[1]?.slice(0, 8)}...</span>
                </div>
              )}
            </div>
          </div>
        </div>





      </div> {/* Close wrapper div */}
    </div>
  );
}
