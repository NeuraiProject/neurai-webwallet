enum DialogType {
  ALERT = "ALERT",
  CONFIRM = "CONFIRM",
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function betterToast(text: string) {
  const dom = document.createElement("div");
  dom.innerHTML = `
    <div class="toast toast-top toast-center z-[1000]">
      <div class="alert alert-success shadow-lg whitespace-pre-line">
        <span>${escapeHtml(text)}</span>
      </div>
    </div>
  `;
  document.body.appendChild(dom);
  setTimeout(() => {
    if (dom.parentNode === document.body) document.body.removeChild(dom);
  }, 1500);
}

type ConfirmOptions = {
  warning?: { title: string; text: string };
  confirmLabel?: string;
  signal?: AbortSignal;
};

export async function betterConfirm(headline: string, text: string, options?: ConfirmOptions): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    createDialog(DialogType.CONFIRM, headline, text, resolve, options);
  });
}

export async function betterAlert(headline: string, text: string): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    createDialog(DialogType.ALERT, headline, text, resolve);
  });
}

function getButtons(dialogType: DialogType, confirmLabel = "OK"): string {
  if (dialogType === DialogType.CONFIRM) {
    return `
      <button type="button" data-action="cancel" class="neurai-btn--secondary">Cancel</button>
      <button type="button" data-action="ok" class="neurai-btn--primary">${escapeHtml(confirmLabel)}</button>
    `;
  }
  if (dialogType === DialogType.ALERT) {
    return `
      <button type="button" data-action="ok" class="neurai-btn--primary">OK</button>
    `;
  }
  return "";
}

function createDialog(
  dialogType: DialogType,
  headline: string,
  text: string,
  resolve: (value: boolean) => void,
  options?: ConfirmOptions
) {
  const dom = document.createElement("div");
  dom.innerHTML = `
    <dialog class="modal modal-open">
      <div class="modal-box neurai-card max-w-lg overflow-y-auto">
        <h3 class="font-bold text-lg m-0 mb-2">${escapeHtml(headline)}</h3>
        ${options?.warning ? `<div role="alert" class="rounded-xl border border-warning/60 bg-warning/15 px-4 py-3 mb-4 text-sm text-base-content">
          <p class="font-bold m-0 mb-1">${escapeHtml(options.warning.title)}</p>
          <p class="m-0">${escapeHtml(options.warning.text)}</p>
        </div>` : ""}
        <p class="whitespace-pre-line break-all text-sm text-base-content/85 m-0">${escapeHtml(text)}</p>
        <div class="modal-action mt-4 flex flex-wrap gap-2 justify-end">
          ${getButtons(dialogType, options?.confirmLabel)}
        </div>
      </div>
      <form method="dialog" class="modal-backdrop">
        <button type="button" data-action="backdrop" aria-label="Close">close</button>
      </form>
    </dialog>
  `;
  document.body.appendChild(dom);

  const orgFocusElement = document.querySelector(":focus") as HTMLElement | null;

  const dialog = dom.querySelector("dialog")!;
  function finish(ok: boolean) {
    if (!dom.isConnected) return;
    options?.signal?.removeEventListener("abort", cancel);
    dom.remove();
    orgFocusElement?.focus();
    resolve(ok);
  }
  const cancel = () => finish(false);
  if (options?.signal?.aborted) return cancel();
  options?.signal?.addEventListener("abort", cancel, { once: true });
  dialog.addEventListener("cancel", cancel);
  dialog.addEventListener("keydown", event => {
    if (event.key === "Escape") {
      event.preventDefault();
      cancel();
    }
  });
  const ok = dialog.querySelector<HTMLButtonElement>('[data-action="ok"]')!;
  const back = dialog.querySelector<HTMLButtonElement>('[data-action="cancel"]');
  dialog.querySelector('[data-action="backdrop"]')!.addEventListener("click", cancel);
  back?.addEventListener("click", cancel);
  ok.addEventListener("click", () => finish(true));
  if (dialog.showModal) dialog.showModal();
  else dialog.open = true;
  (back ?? ok).focus();
}
