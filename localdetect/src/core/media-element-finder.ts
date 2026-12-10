/**
 * Locates the primary HTML5 `<video>` or `<audio>` element on the page, including open ShadowDOM trees.
 */

export interface RectLike {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

/**
 * Recursively collect elements matching `selector` across the document and all open ShadowRoots.
 */
export function querySelectorAllDeep<T extends Element = HTMLElement>(
  root: Document | ShadowRoot | Element,
  selector: string,
  maxDepth = 5
): T[] {
  const results: T[] = [];
  const visited = new Set<Node>();

  const walk = (node: Document | ShadowRoot | Element, depth: number): void => {
    if (depth > maxDepth || visited.has(node)) return;
    visited.add(node);

    try {
      const matched = node.querySelectorAll<T>(selector);
      for (const el of matched) {
        results.push(el);
      }
    } catch {
      // Ignore invalid selector or detached root
    }

    if (depth >= maxDepth) return;
    const allElements = node.querySelectorAll("*");
    for (const el of allElements) {
      if (el.shadowRoot) {
        walk(el.shadowRoot, depth + 1);
      }
    }
  };

  walk(root, 0);
  return results;
}

function getSafeRect(el: Element): RectLike {
  const r = el.getBoundingClientRect();
  return {
    left: r.left,
    top: r.top,
    right: r.right,
    bottom: r.bottom,
    width: r.width,
    height: r.height,
  };
}


/**
 * Find the active primary `<video>` or `<audio>` element on the page (including open ShadowDOM).
 * Prefers playing, visible, largest-area `<video>` elements, falling back to `<audio>`.
 */
export function findPrimaryMediaElement(
  root: Document | ShadowRoot | Element = document
): HTMLMediaElement | null {
  const videos = querySelectorAllDeep<HTMLVideoElement>(root, "video");
  let bestVideo: HTMLVideoElement | null = null;
  let bestVideoScore = -1;
  const vw = typeof window !== "undefined" ? window.innerWidth || 0 : 0;
  const vh = typeof window !== "undefined" ? window.innerHeight || 0 : 0;

  for (const v of videos) {
    if (!v.isConnected) continue;
    try {
      const cs = window.getComputedStyle(v);
      if (cs.display === "none" || cs.visibility === "hidden") continue;
    } catch {
      // Ignore computed style issues
    }
    const rect = getSafeRect(v);
    const area = Math.max(0, rect.width) * Math.max(0, rect.height);
    if (area < 160 * 90 && v.readyState === 0 && !v.currentSrc && !v.src) {
      continue;
    }

    let score = Math.min(area / 1000, 1500);
    if (!v.paused && !v.ended) score += 2000;
    if (Number.isFinite(v.duration) && v.duration >= 15) score += 600;
    if (v.readyState >= 2) score += 300;
    if (v.currentSrc || v.src) score += 150;
    if (rect.width >= 320 && rect.height >= 180) score += 400;

    // Heavily penalize off-screen videos (e.g. adjacent Shorts slides or hidden background players)
    if (
      vw > 0 &&
      vh > 0 &&
      rect.width > 0 &&
      rect.height > 0 &&
      (rect.bottom <= 0 || rect.top >= vh || rect.right <= 0 || rect.left >= vw)
    ) {
      score -= 1800;
    }

    if (score > bestVideoScore) {
      bestVideoScore = score;
      bestVideo = v;
    }
  }

  if (bestVideo) return bestVideo;

  const audios = querySelectorAllDeep<HTMLAudioElement>(root, "audio");
  let bestAudio: HTMLAudioElement | null = null;
  let bestAudioScore = -1;
  for (const a of audios) {
    if (!a.isConnected) continue;
    let score = 0;
    if (!a.paused && !a.ended) score += 1000;
    if (Number.isFinite(a.duration) && a.duration >= 10) score += 400;
    if (a.currentSrc || a.src) score += 200;
    if (a.readyState >= 1) score += 100;
    if (score > bestAudioScore) {
      bestAudioScore = score;
      bestAudio = a;
    }
  }
  return bestAudio;
}
