// 线条图标（ChatGPT 风格）：icon('copy') 返回一个可直接放进 DOM 的 <svg>，颜色跟随文字
const NS = 'http://www.w3.org/2000/svg';

const PATHS = {
  copy: ['M9 9h10v10H9z', 'M5 15V5h10'],
  check: ['M5 12.5l4.5 4.5L19 7.5'],
  plus: ['M12 5v14', 'M5 12h14'],
  arrowUp: ['M12 19V5', 'M5.5 11.5L12 5l6.5 6.5'],
  close: ['M6 6l12 12M18 6L6 18'],
  refresh: ['M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8', 'M21 3v5h-5'],
  settings: ['M10.3 3h3.4l.5 2.4 1.8 1 2.3-.8 1.7 2.9-1.8 1.6v2.1l1.8 1.6-1.7 2.9-2.3-.8-1.8 1-.5 2.4h-3.4l-.5-2.4-1.8-1-2.3.8L4 13.8l1.8-1.6v-2.1L4 8.5l1.7-2.9 2.3.8 1.8-1z', 'M14.5 11.2a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0'],
  bell: ['M6 16V11a6 6 0 1112 0v5l1.5 2h-15z', 'M10 21h4'],
  bellOff: ['M6 16V11a6 6 0 019-5.2', 'M18 11v5l1.5 2H8', 'M10 21h4', 'M4 4l16 16'],
  more: ['M5 12h.01', 'M12 12h.01', 'M19 12h.01'],
  file: ['M14 3H7a2 2 0 00-2 2v14a2 2 0 002 2h10a2 2 0 002-2V8z', 'M14 3v5h5'],
  folder: ['M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2z'],
  image: ['M5 4h14a1 1 0 011 1v14a1 1 0 01-1 1H5a1 1 0 01-1-1V5a1 1 0 011-1z', 'M4 16l5-5 4 4 3-3 4 4', 'M9 9h.01'],
  pencil: [
    'M21.17 6.81a1 1 0 00-3.99-3.99L3.84 16.17a2 2 0 00-.5.83l-1.32 4.35a.5.5 0 00.62.62l4.35-1.32a2 2 0 00.83-.5z',
    'M15 5l4 4',
  ],
  trash: ['M3 6h18', 'M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6', 'M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2', 'M10 11v6', 'M14 11v6'],
};

export function icon(name, size = 18) {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', size);
  svg.setAttribute('height', size);
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  for (const d of PATHS[name] || []) {
    const p = document.createElementNS(NS, 'path');
    p.setAttribute('d', d);
    svg.append(p);
  }
  return svg;
}
