import { useGSAP } from "@gsap/react";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import type { RefObject } from "react";
import { scrollToHash } from "@/lib/scroll";
import { CHANGES, DIMMED, MOMENTS, STEP_DIMMED } from "./night-states";

gsap.registerPlugin(useGSAP, ScrollTrigger);

/** Motion allowed: every scroll scene below needs this. */
const MOTION = "(prefers-reduced-motion: no-preference)";
/** Room to pin the example night and the sideways "How it works". Keep in step with pinnable: in index.css. */
const WIDE = "(min-width: 1000px) and (min-height: 700px)";
/** Tall enough to pin the hero without cutting off its buttons. */
const TALL = "(min-height: 480px)";

type Find = (name: string) => HTMLElement | null;
type FindAll = (name: string) => HTMLElement[];

/**
 * Builds the home page's scroll scenes. The window is the scroller. Everything is created inside
 * gsap.matchMedia(), so it is reverted when motion is turned off or the screen gets too small,
 * and useGSAP reverts it all when the page unmounts.
 */
export function useHomeAnimations(scope: RefObject<HTMLElement | null>) {
  useGSAP(
    () => {
      const root = scope.current;
      if (!root) return;
      const q: Find = (name) => root.querySelector<HTMLElement>(`[data-fm="${name}"]`);
      const qa: FindAll = (name) =>
        Array.from(root.querySelectorAll<HTMLElement>(`[data-fm="${name}"]`));

      const mm = gsap.matchMedia();
      mm.add({ motion: MOTION, wide: WIDE, tall: TALL }, (context) => {
        const { motion, wide, tall } = context.conditions ?? {};
        if (!motion) return;
        // Created top to bottom, so every trigger is measured after the pins above it.
        if (tall) heroScene(q);
        statementScene(q, qa);
        if (wide) {
          exampleNightScene(q, qa);
          howItWorksScene(q);
        } else {
          // Not pinned here: the scenes lay out in full and only their backdrops drift.
          parallax(q("night"));
          parallax(q("how"));
        }
        tripCardScene(q);
        riseIn(q("start"));
        parallax(q("start"));
        // Last, so it measures the page with every pin in place.
        progressScene(q);
      });

      // Big Shoulders is narrow: once the web fonts arrive the page is shorter, so re-measure,
      // then land on the section a link asked for (/#how) again.
      let active = true;
      document.fonts?.ready.then(() => {
        if (!active) return;
        ScrollTrigger.refresh();
        if (window.location.hash) scrollToHash(window.location.hash);
      });

      return () => {
        active = false;
        mm.revert();
      };
    },
    { scope },
  );
}

/** The train pushes through the fog, the screen whites out, then settles into the page. */
function heroScene(q: Find) {
  gsap
    .timeline({
      scrollTrigger: { trigger: q("hero"), start: "top top", end: "+=140%", scrub: 0.8, pin: true },
    })
    // Fog and headlamps come up to full strength whatever the hour (HeroSection.tsx).
    .fromTo(
      q("hero"),
      { "--fog-push": 0 },
      { "--fog-push": 1, ease: "power1.in", duration: 0.6 },
      0,
    )
    .to(q("skyLife"), { yPercent: 10, ease: "none" }, 0)
    .to(q("celestial"), { yPercent: 18, ease: "none" }, 0)
    .to(q("ridgeFar"), { yPercent: 5, ease: "none" }, 0)
    .to(q("viaduct"), { yPercent: 7, ease: "none" }, 0)
    .to(q("ridgeNear"), { scale: 1.12, transformOrigin: "50% 70%", ease: "none" }, 0)
    .to(
      q("heroCopy"),
      { yPercent: -40, autoAlpha: 0, filter: "blur(10px)", ease: "power1.in", duration: 0.5 },
      0,
    )
    .to(q("cue"), { autoAlpha: 0, duration: 0.1 }, 0)
    .to(q("lamp"), { scale: 7, svgOrigin: "720 596", ease: "power2.in", duration: 0.75 }, 0)
    .to(q("beam"), { opacity: 1, ease: "power2.in", duration: 0.75 }, 0)
    .to(q("fogBack"), { yPercent: -20, scale: 1.25, ease: "none", duration: 0.75 }, 0)
    .to(q("fogFront"), { yPercent: -45, scale: 1.6, ease: "none", duration: 0.75 }, 0)
    // Colours come from the time of day's tokens, so the fade lands on the page's own background.
    .to(q("whiteout"), { opacity: 0.95, ease: "power2.in", duration: 0.22 }, 0.56)
    .to(q("blackout"), { opacity: 1, ease: "power1.inOut", duration: 0.22 }, 0.78)
    // Once covered, hide the sky and scenery: at the hero's clipped edge they would show through
    // as a hairline, plain to see on a light page. Scrolling back restores them. Only visibility
    // is set: a colour GSAP saved here would outlive the time of day it was saved in.
    .set(scenery(q("hero")), { visibility: "hidden" }, 0.99);
}

/** Everything in the hero but the cover it fades to: HTML layers and SVG ones alike. */
function scenery(hero: HTMLElement | null): Element[] {
  return Array.from(hero?.children ?? []).filter(
    (child) => child.getAttribute("data-fm") !== "blackout",
  );
}

/** The sentence lights up word by word; the three promises rise in after it. */
function statementScene(q: Find, qa: FindAll) {
  const statement = q("statement");
  // Opacity, not colour, so it reads the same on a light page and a dark one.
  gsap.fromTo(
    qa("word"),
    { opacity: 0.18 },
    {
      opacity: 1,
      stagger: 0.05,
      ease: "none",
      scrollTrigger: { trigger: statement, start: "top 70%", end: "center 45%", scrub: true },
    },
  );
  riseIn(statement);
  parallax(statement);
}

/**
 * Each [data-parallax] inside the section drifts as the section passes through the screen, by the
 * attribute's value in pixels each way: positive is a far layer (slower than the page), negative
 * a near one.
 */
function parallax(section: HTMLElement | null) {
  if (!section) return;
  for (const layer of section.querySelectorAll<HTMLElement>("[data-parallax]")) {
    const distance = Number(layer.dataset.parallax) || 0;
    if (!distance) continue;
    gsap.fromTo(
      layer,
      { y: -distance },
      {
        y: distance,
        ease: "none",
        scrollTrigger: { trigger: section, start: "top bottom", end: "bottom top", scrub: true },
      },
    );
  }
}

/** A thin amber line under the header that fills as you read down the page. */
function progressScene(q: Find) {
  gsap.fromTo(
    q("progress"),
    { scaleX: 0 },
    {
      scaleX: 1,
      ease: "none",
      // The whole document, footer included.
      scrollTrigger: { start: 0, end: "max", scrub: 0.3 },
    },
  );
}

/** Each [data-fm="rise"] inside the container rises and fades in as it scrolls into view. */
function riseIn(container: HTMLElement | null) {
  if (!container) return;
  for (const element of container.querySelectorAll<HTMLElement>('[data-fm="rise"]')) {
    gsap.from(element, {
      y: 48,
      opacity: 0,
      duration: 0.9,
      ease: "power3.out",
      scrollTrigger: { trigger: element, start: "top 88%" },
    });
  }
}

/** The board's state at one moment of the night, as [element, values] pairs. */
function momentTweens(
  q: Find,
  steps: HTMLElement[],
  index: number,
): [HTMLElement, gsap.TweenVars][] {
  const moment = MOMENTS[index];
  if (!moment) return [];
  const tweens: [HTMLElement | null, gsap.TweenVars][] = [];
  tweens.push([q("traveller"), { left: moment.traveller }]);
  tweens.push([q("travelled"), { width: moment.traveller }]);
  tweens.push([q("fogfill"), { width: moment.fog }]);
  tweens.push([q("nightFog"), { opacity: [0.25, 0.65, 1][index] ?? 1 }]);
  ["sig1", "sig2", "sig3"].forEach((signal, at) => {
    tweens.push([q(signal), { opacity: at === index ? 1 : DIMMED }]);
  });
  steps.forEach((step, at) => {
    tweens.push([step, { opacity: at === index ? 1 : STEP_DIMMED }]);
  });
  ["bubble1", "bubble2"].forEach((bubble, at) => {
    const shown = index > at;
    tweens.push([q(bubble), { opacity: shown ? 1 : 0, y: shown ? 0 : 16 }]);
  });
  for (const change of CHANGES) {
    const state = moment.changes[change.id];
    tweens.push([
      q(`node-${change.id}`),
      { borderColor: state.colour, boxShadow: `0 0 12px ${state.colour}` },
    ]);
    tweens.push([q(`bar-${change.id}`), { width: state.spare, backgroundColor: state.colour }]);
    MOMENTS.forEach((_, layer) => {
      tweens.push([q(`${change.id}-${layer}`), { opacity: layer === index ? 1 : 0 }]);
    });
  }
  return tweens.filter((tween): tween is [HTMLElement, gsap.TweenVars] => Boolean(tween[0]));
}

/**
 * Pinned: three trains through one night. All on track, then the first change is at risk, then
 * the first change is made and the risk moves on to the second.
 */
function exampleNightScene(q: Find, qa: FindAll) {
  const steps = qa("step");

  // The board is drawn at the last moment; start the story at the beginning of the night.
  for (const [target, vars] of momentTweens(q, steps, 0)) gsap.set(target, vars);

  const night = gsap.timeline({
    defaults: { ease: "power2.inOut", duration: 0.5 },
    scrollTrigger: { trigger: q("night"), start: "top top", end: "+=260%", scrub: 0.6, pin: true },
  });
  for (let index = 1; index < MOMENTS.length; index++) {
    night.to({}, { duration: index === 1 ? 0.6 : 0.8 });
    const label = `moment${index}`;
    night.addLabel(label);
    for (const [target, vars] of momentTweens(q, steps, index)) night.to(target, vars, label);
  }
  night.to({}, { duration: 0.6 });
  // The fog bank creeps up the screen for the whole scene.
  night.fromTo(
    q("nightFog"),
    { yPercent: 8 },
    { yPercent: -8, ease: "none", duration: night.duration() },
    0,
  );
}

/** Pinned and sideways, with a locomotive running along the rail. */
function howItWorksScene(q: Find) {
  const track = q("panels");
  const view = q("howViewport");
  if (!track || !view) return;
  // How far the row of panels must slide for the last one to line up with the right margin.
  const shift = () =>
    Math.max(
      0,
      track.scrollWidth -
        view.clientWidth +
        2 * Number.parseFloat(getComputedStyle(view).paddingLeft),
    );

  gsap
    .timeline({
      scrollTrigger: {
        trigger: q("how"),
        start: "top top",
        end: () => `+=${shift()}`,
        scrub: 0.6,
        pin: true,
        invalidateOnRefresh: true,
      },
    })
    .to(track, { x: () => -shift(), ease: "none" }, 0)
    // The ridge behind is farther away, so it slides by only a third as much.
    .to(q("howRidge"), { x: () => -shift() / 3, ease: "none" }, 0)
    .to(q("loco"), { left: "100%", xPercent: -100, ease: "none" }, 0);
}

/** The trip page card rises out of the fog as the fog parts. */
function tripCardScene(q: Find) {
  const scrollTrigger = { trigger: q("trip"), start: "top 85%", end: "center 55%", scrub: 0.6 };
  gsap.fromTo(
    q("card"),
    { rotationX: 26, y: 140, opacity: 0.25, transformOrigin: "50% 100%" },
    { rotationX: 0, y: 0, opacity: 1, ease: "none", scrollTrigger },
  );
  gsap.to(q("tripFogL"), { xPercent: -40, opacity: 0.3, ease: "none", scrollTrigger });
  gsap.to(q("tripFogR"), { xPercent: 40, opacity: 0.3, ease: "none", scrollTrigger });
  parallax(q("trip"));
}
