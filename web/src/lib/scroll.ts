/** Whether the person has asked their system for less motion. */
export function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/**
 * Scrolls the window to the element a location hash names, such as "#how".
 *
 * A pinned GSAP scene sits inside a pin-spacer, and while it is pinned the scene itself is
 * position: fixed, so its own box says nothing about where it is on the page. The spacer stays
 * in the normal flow, so scroll to the spacer instead. Returns false if nothing has that id.
 */
export function scrollToHash(hash: string, behavior: ScrollBehavior = "auto"): boolean {
  const id = decodeURIComponent(hash.replace(/^#/, ""));
  if (!id) return false;
  const target = document.getElementById(id);
  if (!target) return false;
  const parent = target.parentElement;
  const anchor = parent?.classList.contains("pin-spacer") ? parent : target;
  const top = anchor.getBoundingClientRect().top + window.scrollY;
  window.scrollTo({ top, behavior: prefersReducedMotion() ? "auto" : behavior });
  return true;
}
