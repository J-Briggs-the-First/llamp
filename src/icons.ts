// Inline SVG icons (original line set, 24px grid).
const s = (body: string, fill = false) =>
  `<svg viewBox="0 0 24 24" fill="${fill ? "currentColor" : "none"}" stroke="${fill ? "none" : "currentColor"}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;

export const icons = {
  play: s('<path d="M8 4.8v14.4a1 1 0 0 0 1.5.86l11.6-7.2a1 1 0 0 0 0-1.72L9.5 3.94A1 1 0 0 0 8 4.8z"/>', true),
  pause: s('<rect x="6" y="4.5" width="4" height="15" rx="1.2"/><rect x="14" y="4.5" width="4" height="15" rx="1.2"/>', true),
  prev: s('<path d="M6 5v14"/><path d="M19 5.5v13L9.5 12z" fill="currentColor"/>'),
  next: s('<path d="M18 5v14"/><path d="M5 5.5v13l9.5-6.5z" fill="currentColor"/>'),
  stop: s('<rect x="6" y="6" width="12" height="12" rx="2"/>', true),
  shuffle: s('<path d="M3 7h3c4.5 0 6.5 10 11 10h3"/><path d="M3 17h3c1.5 0 2.6-1.1 3.6-2.6"/><path d="M14.4 9.6C15.4 8.1 16.5 7 18 7h2"/><path d="M18 4l3 3-3 3"/><path d="M18 14l3 3-3 3"/>'),
  repeat: s('<path d="M4 11V9a3 3 0 0 1 3-3h13"/><path d="M17 3l3 3-3 3"/><path d="M20 13v2a3 3 0 0 1-3 3H4"/><path d="M7 21l-3-3 3-3"/>'),
  volume: s('<path d="M4 9v6h4l5 4V5L8 9z" fill="currentColor"/><path d="M16.5 8.5a5 5 0 0 1 0 7"/><path d="M19 6a8.5 8.5 0 0 1 0 12"/>'),
  mute: s('<path d="M4 9v6h4l5 4V5L8 9z" fill="currentColor"/><path d="M17 9l5 6M22 9l-5 6"/>'),
  search: s('<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/>'),
  music: s('<path d="M9 18V5l11-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="17" cy="16" r="3"/>'),
  list: s('<path d="M8 6h13M8 12h13M8 18h13"/><path d="M3.5 6h.01M3.5 12h.01M3.5 18h.01"/>'),
  history: s('<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l3 2"/>'),
  sliders: s('<path d="M5 21v-7M5 10V3M12 21v-9M12 8V3M19 21v-5M19 12V3"/><path d="M2 14h6M9 8h6M16 16h6"/>'),
  speaker: s('<path d="M4 9v6h4l5 4V5L8 9z" fill="currentColor"/><path d="M16.5 8.5a5 5 0 0 1 0 7"/>'),
  disc: s('<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2.5"/>'),
  user: s('<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.6-7 8-7s8 3 8 7"/>'),
  gear: s('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>'),
  sideLeft: s('<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M9 4v16"/>'),
  sideRight: s('<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M15 4v16"/>'),
  winMin: s('<path d="M6 12h12"/>'),
  winMax: s('<rect x="6" y="6" width="12" height="12" rx="1.5"/>'),
  plus: s('<path d="M12 5v14M5 12h14"/>'),
  importList: s('<path d="M12 3v11"/><path d="M7.5 9.5L12 14l4.5-4.5"/><path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/>'),
  spotify: s('<circle cx="12" cy="12" r="9.5"/><path d="M7.5 9.6c3.2-1 6.6-.7 9.3.8M8 12.6c2.6-.7 5.3-.5 7.6.7M8.6 15.4c2-.5 4-.4 5.8.5"/>'),
  x: s('<path d="M6 6l12 12M18 6L6 18"/>'),
  // Small EQ curve pictograms for quick shapes.
  shapeBass: s('<path d="M3 8c3 0 4 8 9 8s6-1 9-1" stroke-width="1.8"/>'),
  shapeV: s('<path d="M3 7c4 0 5 9 9 9s5-9 9-9" stroke-width="1.8"/>'),
  shapeTreble: s('<path d="M3 15c3 0 4 1 9 1s6-8 9-8" stroke-width="1.8"/>'),
  shapeVocal: s('<path d="M3 15c4 0 5-8 9-8s5 8 9 8" stroke-width="1.8"/>'),
};
