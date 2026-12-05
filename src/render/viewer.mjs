// Small, documented adjustments to Archify 3.3.4's viewer for infrastructure maps.
// Each one works around a viewer behavior recorded in docs/HANDOFF.md and
// docs/decisions/0004-viewer-adjustments.md. They add one <style> and one
// <script> block; Archify's own markup and scripts are not edited.

export const VIEWER_STYLE_ID = 'spartanatlas-viewer-style';
export const VIEWER_SCRIPT_ID = 'spartanatlas-viewer-script';

const VIEWBOX = /<svg viewBox="([-\d.]+) ([-\d.]+) ([\d.]+) ([\d.]+)"[^>]*data-reader-fit=/;

/** Width and height of the main diagram's viewBox, or null if it is not found. */
export function diagramViewBox(html) {
  const m = VIEWBOX.exec(html);
  if (!m) return null;
  const [width, height] = [Number(m[3]), Number(m[4])];
  return width > 0 && height > 0 ? { width, height } : null;
}

export function viewerStyle({ width, height }) {
  return `<style id="${VIEWER_STYLE_ID}">
/* SpartanAtlas: a tall, narrow diagram keeps its drawing size, but its SVG box
   spans the panel. Archify clips a zoomed diagram to the SVG box and frames a
   focused resource inside it, so a narrow box cut the drawing off at its right
   edge and left no room beside the passport. */
html[data-reader-narrow="true"]:not([data-present="true"]):not([data-embed="true"]) .diagram-container > svg {
  width: 100%;
  max-width: none;
  height: calc(var(--archify-diagram-max-width) * ${height} / ${width});
}
/* The passport shows the resource type under its name. Archify's semantic chip
   ("BACKEND", "CLOUD") and the internal component ID do not describe Azure
   resources, so they are hidden. */
#focus-kind, #focus-id { display: none !important; }
/* On narrow screens the zoom controls scrolled out of view inside the floating
   toolbar. The toolbar sits below the diagram instead and wraps. */
@media (max-width: 560px) {
  html:not([data-present="true"]):not([data-embed="true"]) .diagram-container { padding-bottom: 1rem; }
  html:not([data-present="true"]):not([data-embed="true"]) .diagram-container .diagram-nav {
    position: static;
    translate: none;
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    max-width: none;
    margin-top: 0.75rem;
    overflow: visible;
  }
  /* Keep the zoom buttons together on their own row. */
  html:not([data-present="true"]):not([data-embed="true"]) .diagram-container .diagram-nav::after {
    content: "";
    order: 1;
    flex-basis: 100%;
    height: 0;
  }
  html:not([data-present="true"]):not([data-embed="true"]) .diagram-container .diagram-nav [data-view] { order: 2; }
}
</style>`;
}

// Keyboard order: Archify places the passport after every resource and toolbar
// control, so following one link took about 15 Tab presses. Here the passport's
// controls follow the selected resource, like a disclosure: Tab from the selected
// resource enters the passport, Tab from its last control continues to the next
// resource, and Shift+Tab reverses both steps.
export const VIEWER_SCRIPT = `<script id="${VIEWER_SCRIPT_ID}">
(function () {
  var chip = document.getElementById('focus-chip');
  var svg = document.querySelector('.diagram-container > svg');
  if (!chip || !svg) return;
  function visible(el) {
    if (el.closest('[hidden]') || !el.getClientRects().length) return false;
    var style = getComputedStyle(el);
    return style.visibility !== 'hidden' && style.visibility !== 'collapse';
  }
  function controls() {
    return Array.prototype.filter.call(chip.querySelectorAll('button, a[href], input, select, textarea, [tabindex]'), function (el) {
      return !el.disabled && el.tabIndex >= 0 && visible(el);
    });
  }
  function nodes() {
    return Array.prototype.filter.call(svg.querySelectorAll('[data-node-id][tabindex="0"]'), visible);
  }
  function selected() {
    var id = window.Archify && Archify.focus && typeof Archify.focus.active === 'function' ? Archify.focus.active() : null;
    var el = typeof id === 'string' && window.CSS && CSS.escape ? svg.querySelector('[data-node-id="' + CSS.escape(id) + '"]') : null;
    return el || svg.querySelector('[data-node-id][aria-pressed="true"]');
  }
  // Only take over the Tab key when focus really moves; otherwise the browser's
  // own order applies, so a control that cannot take focus never traps the user.
  function move(event, target) {
    if (!target) return;
    try { target.focus({ preventScroll: true }); } catch (_) { target.focus(); }
    if (document.activeElement === target) event.preventDefault();
  }
  document.addEventListener('keydown', function (event) {
    if (event.key !== 'Tab' || event.altKey || event.ctrlKey || event.metaKey || chip.hidden) return;
    var node = selected();
    var list = controls();
    if (!node || !list.length) return;
    var all = nodes();
    var after = all[all.indexOf(node) + 1] || null;
    var target = event.target;
    if (!event.shiftKey && target === node) move(event, list[0]);
    else if (event.shiftKey && target === list[0]) move(event, node);
    else if (!event.shiftKey && target === list[list.length - 1] && after) move(event, after);
    else if (event.shiftKey && after && target === after) move(event, list[list.length - 1]);
  }, true);
})();
// Selecting a resource's icon opens its details page (the first entry in the
// passport's drill-down list). A click elsewhere on the resource still selects it.
(function () {
  var svg = document.querySelector('.diagram-container > svg');
  if (!svg) return;
  var SAFE = /^[A-Za-z0-9][A-Za-z0-9._-]*\.html(?:#[A-Za-z0-9._~\/=&%+!?$-]*)?$/;
  function detailsHref(node) {
    try {
      var list = JSON.parse(node.getAttribute('data-node-drilldowns') || '[]');
      return list[0] && SAFE.test(list[0].href) ? list[0].href : null;
    } catch (e) { return null; }
  }
  var css = document.createElement('style');
  css.textContent = '[data-node-drilldowns] image[data-spartanatlas-icon],[data-node-drilldowns] [data-semantic-sigil]{pointer-events:auto;cursor:pointer}';
  document.head.appendChild(css);
  Array.prototype.forEach.call(svg.querySelectorAll('[data-node-drilldowns] image[data-spartanatlas-icon], [data-node-drilldowns] [data-semantic-sigil]'), function (icon) {
    var t = document.createElementNS('http://www.w3.org/2000/svg', 'title');
    t.textContent = 'Open resource details';
    icon.appendChild(t);
  });
  svg.addEventListener('click', function (e) {
    var icon = e.target.closest && e.target.closest('image[data-spartanatlas-icon], [data-semantic-sigil]');
    if (!icon || e.altKey) return;
    var node = icon.closest('[data-node-id]');
    var href = node && detailsHref(node);
    if (!href) return;
    e.preventDefault();
    e.stopPropagation();
    window.location.href = href;
  }, true);
})();
</script>`;

const escAttr = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
const escText = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');

export const BACK_LINK_ID = 'spartanatlas-back';

/** A link back to the index page, placed first in the page so it is the first Tab stop. */
export function backLinkHtml({ href, label }) {
  return `<nav id="${BACK_LINK_ID}" aria-label="SpartanAtlas"><a href="${escAttr(href)}">← ${escText(label)}</a></nav>
<style>#${BACK_LINK_ID}{max-width:var(--archify-reader-width,1440px);margin:0 auto 0.5rem;font:14px/1.4 system-ui,sans-serif}#${BACK_LINK_ID} a{color:inherit;text-underline-offset:0.2em}</style>`;
}

/**
 * Add the SpartanAtlas viewer adjustments to a rendered Archify page.
 * @param opts.backLink optional { href, label } link to the index page
 */
export function adjustViewer(html, { backLink } = {}) {
  if (html.includes(`id="${VIEWER_SCRIPT_ID}"`)) return html;
  const box = diagramViewBox(html);
  let out = html;
  if (box) out = out.replace(/<\/head>/i, `${viewerStyle(box)}\n</head>`);
  if (backLink) out = out.replace(/<body([^>]*)>/i, (m) => `${m}\n${backLinkHtml(backLink)}`);
  return out.replace(/<\/body>(?![\s\S]*<\/body>)/i, `${VIEWER_SCRIPT}\n</body>`);
}
