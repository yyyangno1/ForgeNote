// Inline vectors keep the writing toolbar available when the icon CDN is unreachable.
const svg = paths => `<svg class="md-editor-icon" viewBox="0 0 24 24" style="fill:none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`
const paths = {
  bold: '<path d="M7 4h6a4 4 0 0 1 0 8H7zm0 8h7a4 4 0 0 1 0 8H7z"/>',
  italic: '<path d="M10 4h9M5 20h9M15 4 9 20"/>',
  title: '<path d="M5 5v14M16 5v14M5 12h11M19 16l2-1v5"/>',
  'unordered-list': '<path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4" cy="6" r=".7"/><circle cx="4" cy="12" r=".7"/><circle cx="4" cy="18" r=".7"/>',
  'ordered-list': '<path d="M10 6h10M10 12h10M10 18h10M3 4h2v5M3 9h4M3 15c0-3 4-3 4 0 0 1-4 4-4 4h4"/>',
  quote: '<path d="M4 7h6v7H5c0 3 2 4 3 4M14 7h6v7h-5c0 3 2 4 3 4"/>',
  code: '<path d="m7 7-5 5 5 5M17 7l5 5-5 5M14 4l-4 16"/>',
  link: '<path d="m9 15 6-6M10 7l2-2a5 5 0 0 1 7 7l-2 2M14 17l-2 2a5 5 0 0 1-7-7l2-2"/>',
  revoke: '<path d="m8 5-5 5 5 5M3 10h10a6 6 0 0 1 6 6v3"/>',
  next: '<path d="m16 5 5 5-5 5M21 10H11a6 6 0 0 0-6 6v3"/>',
  preview: '<path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>',
  fangda: '<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/>',
  suoxiao: '<path d="M9 4v5H4M20 9h-5V4M15 20v-5h5M4 15h5v5"/>'
}
export const editorIcons = Object.fromEntries(Object.entries(paths).map(([name, value]) => [name, { component: svg(value) }]))
editorIcons.copy = svg('<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M15 8V4H4v11h4"/>')
editorIcons['collapse-tips'] = svg('<path d="m6 9 6 6 6-6"/>')
