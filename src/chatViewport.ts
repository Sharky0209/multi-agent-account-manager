/** Track the real visible rectangle during an IME animation. Both the group
 * stage and the full-screen direct overlay are fixed siblings in viewport
 * coordinates, so document.scrollTo on resize can fight WebKit's own pan. */
export function installChatViewport(followTail: (list: HTMLElement) => void): void {
  const doc = document.documentElement;
  const vv = window.visualViewport;
  const editable = 'input:not([type=checkbox]):not([type=radio]):not([type=button]), textarea, [contenteditable="true"]';
  const composer = "#group-chat-input, #cue-direct-input";
  let frame = 0;
  let settling: number | undefined;
  let fullHeight = Math.max(window.innerHeight, vv?.height ?? 0);
  let width = window.innerWidth;
  let keyboardOpen = false;
  let typing = false;

  function sync(): void {
    frame = 0;
    const focused = document.activeElement;
    const editing = Boolean(focused?.matches(editable));
    const height = Math.round(vv?.height ?? window.innerHeight);
    const top = Math.max(0, Math.round(vv?.offsetTop ?? 0));
    if (width !== window.innerWidth) {
      width = window.innerWidth;
      fullHeight = window.innerHeight;
    }
    if (!editing && !keyboardOpen) fullHeight = window.innerHeight;
    fullHeight = Math.max(fullHeight, window.innerHeight, height);
    // Android adjustResize can shrink both the layout and visual viewports.
    // Keep following the close animation after blur until it actually finishes.
    const shrunk = fullHeight - height > 48 && Math.abs((vv?.scale ?? 1) - 1) < 0.02;
    keyboardOpen = shrunk && (editing || keyboardOpen);
    typing = keyboardOpen && (editing ? Boolean(focused?.matches(composer)) : typing);
    const changed = doc.classList.contains("ios-kb-open") !== keyboardOpen;
    doc.classList.toggle("ios-kb-open", keyboardOpen);
    doc.classList.toggle("sharky-typing", typing);
    if (keyboardOpen) {
      doc.style.setProperty("--ios-vv-height", height + "px");
      doc.style.setProperty("--ios-vv-top", top + "px");
    } else {
      doc.style.removeProperty("--ios-vv-height");
      doc.style.removeProperty("--ios-vv-top");
    }
    if (keyboardOpen || changed) {
      document.querySelectorAll<HTMLElement>(".group-messages[data-chat-scroll-key]").forEach(followTail);
    }
  }

  function schedule() {
    if (!frame) frame = requestAnimationFrame(sync);
  }
  function settle() {
    schedule();
    clearTimeout(settling);
    settling = window.setTimeout(() => {
      if (!document.activeElement?.matches(editable) && heightRestored()) {
        fullHeight = window.innerHeight;
      }
      schedule();
    }, 380);
  }
  function heightRestored() {
    return !vv || vv.height >= window.innerHeight - 48;
  }
  vv?.addEventListener("resize", schedule);
  vv?.addEventListener("scroll", schedule);
  window.addEventListener("resize", schedule);
  window.addEventListener("pageshow", settle);
  window.addEventListener("orientationchange", settle);
  document.addEventListener("focusin", settle);
  document.addEventListener("focusout", settle);
  schedule();
}

