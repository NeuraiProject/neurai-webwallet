export enum Events {
  SUSPICION__NEW_BLOCK = "SUSPICION__NEW_BLOCK",
  INFO__TRANSFER_IN_PROCESS = "INFO__TRANSFER_IN_PROCESS",
}

//A naive way to handle Events in the app
export function triggerEvent(event: Events) {
  document.body.dispatchEvent(new Event(event));
}
export function removeEventListener(name: Events | string, listener: EventListenerOrEventListenerObject) {
  document.body.removeEventListener(String(name), listener);
}
export function addEventListener(name: Events | string, listener: EventListenerOrEventListenerObject) {
  document.body.addEventListener(String(name), listener);
}
