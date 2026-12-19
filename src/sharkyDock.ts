// Inline pixels keep the approved 24 × 24 silhouettes and render in WebKit
// without a downloaded mask. Only the paint changes on selection. All paths
// are static assets, never data supplied by accounts or external pages.
function icon(paths: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"
    shape-rendering="crispEdges" fill="currentColor" focusable="false" aria-hidden="true">${paths}</svg>`;
}

export const TIDAL_MOBILE_DOCK_ART = {
  messages: icon(`
    <path class="dock-fill" d="M5 3h14v2h2v2h1v9h-2v2h-2v1H8v2H4v-4H3v-2H2V6h3z"/>
    <path class="dock-shade" d="M19 7h2v9h-3v2H8v-2h8v-1h3zM3 13h2v2H3z"/>
    <path fill-rule="evenodd" d="M5 2h14v2h2v2h2v10h-2v2h-2v2H9v1H7v2H2v-3h1v-2H2v-2H1V6h2V4h2zm1 2v2H4v2H3v7h2v2h1v2H5v1h1v-1h2v-1h10v-2h3V7h-2V5h-2V4z"/>
    <path class="dock-gleam" d="M5 2h12v1H5zM3 4h2v2H3zM1 6h1v6H1zM6 4h7v1H6z"/>
    <path class="dock-ink" d="M7 8h10v2H7zm0 5h7v2H7z"/>
  `),
  contacts: icon(`
    <path class="dock-shade" d="M17 3h4v2h2v5h-2v2h-4v-2h-1V6h1zM18 15h3v2h2v5h-4v-4h-1z"/>
    <path class="dock-fill" d="M7 3h4v1h2v6h-2v2H6v-2H4V5h3zM4 16h10v2h3v4H2v-4h2z"/>
    <path class="dock-shade" d="M10 6h2v5H7V9h3zM12 18h3v2h1v2h-4z"/>
    <path fill-rule="evenodd" d="M6 2h5v1h2v2h1v5h-1v2h-2v1H6v-1H4v-2H3V5h1V3h2zm1 2v1H5v5h2v1h3v-1h2V5h-2V4z"/>
    <path d="M4 15h9v1h3v2h2v4h-2v-3h-2v-2H5v2H3v3H1v-4h2v-2h1z"/>
    <path class="dock-peer" d="M17 3h4v2h2v5h-2v2h-4v-2h3V8h1V6h-1V5h-3zm2 12h2v2h2v5h-2v-4h-2z"/>
    <path class="dock-gleam" d="M6 2h5v1H6zM4 4h2v2H4zM4 15h7v1H4zM3 17h2v1H3z"/>
  `),
  me: icon(`
    <path class="dock-fill" d="M8 3h8v2h2v6h-2v2H8v-2H6V6h2zM6 16h12v2h3v4H3v-3h3z"/>
    <path class="dock-shade" d="M15 6h2v6h-7v-2h4V9h1zM16 17h3v3h1v2h-4z"/>
    <path fill-rule="evenodd" d="M8 2h8v2h2v2h1v4h-1v2h-2v2H8v-2H6v-2H5V6h1V4h2zm1 2v2H7v4h2v2h6v-2h2V6h-2V4z"/>
    <path d="M6 15h12v1h2v2h2v4h-2v-3h-2v-2H6v2H4v3H2v-4h2v-2h2z"/>
    <path class="dock-gleam" d="M8 2h7v1H8zM6 4h2v2H6zM6 15h4v1H6zM4 17h2v1H4z"/>
    <path class="dock-detail" d="M9 17h2v1h2v-1h2v2h-2v1h-2v-1H9z"/>
  `),
};

// Each title action uses one real SVG in either theme. Avoid masks on
// WebKit, and keep the original action and accessible label on the button.
export const TIDAL_SORT = `<svg class="tidal-action" aria-hidden="true" focusable="false"
  viewBox="0 0 18 18" shape-rendering="crispEdges" fill="currentColor">
  <path d="M1 3h16v2H1zM3 8h12v2H3zM6 13h6v2H6z"/>
  <path class="tidal-action-light" d="M1 3h10v1H1zM3 8h6v1H3zM6 13h3v1H6z"/>
</svg>`;
export const TIDAL_PLUS = `<svg class="tidal-action" aria-hidden="true" focusable="false"
  viewBox="0 0 18 18" shape-rendering="crispEdges" fill="currentColor">
  <path d="M7 1h4v6h6v4h-6v6H7v-6H1V7h6z"/>
  <path class="tidal-action-light" d="M7 1h4v1H8v5H7zM1 7h6v1H1z"/>
  <path class="tidal-action-shade" d="M10 10h7v1h-6v6H7v-1h3zM1 10h6v1H1z"/>
</svg>`;
