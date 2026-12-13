// Tiny DOM helpers. Data always goes in via textContent, never innerHTML.

export interface ElInit {
  class?: string;
  text?: string;
  label?: string;
  title?: string;
  onClick?: () => void;
}

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  init: ElInit = {},
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (init.class !== undefined) node.className = init.class;
  if (init.text !== undefined) node.textContent = init.text;
  if (init.label !== undefined) node.setAttribute("aria-label", init.label);
  if (init.title !== undefined) node.title = init.title;
  if (init.onClick !== undefined) node.addEventListener("click", init.onClick);
  return node;
}

export function clear(node: Element): void {
  while (node.lastChild !== null) node.removeChild(node.lastChild);
}

/** One removable chip; the close button keeps a 44px hit area for touch. */
export function chip(text: string, onRemove: () => void): HTMLElement {
  const item = el("span", { class: "chip", text });
  const close = el("button", {
    class: "chip-x",
    text: "\u00d7",
    label: `Remove ${text}`,
    onClick: onRemove,
  });
  close.type = "button";
  item.append(close);
  return item;
}

export function $(id: string): HTMLElement {
  const node = document.getElementById(id);
  if (node === null) throw new Error(`harness ui: missing #${id}`);
  return node;
}
