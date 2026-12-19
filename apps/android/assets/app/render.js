// DOM helpers lifted from PiChat's render.js (public/, UPSTREAM.txt): the same
// element builder and logo the ported styles were written against.

/** The pi mark, from PiChat's icons.js. */
const LOGO_PATH = 'M0 0h3v2H2v1H1v1H0zM1 1v1h1V1zM3 2h1v2H3z';

/**
 * Builds an element with a class and children, where a string child is text.
 * PiChat's whole UI mounts through this one builder.
 *
 * @param {string} tag the tag name
 * @param {string} className the class attribute (one string, space separated)
 * @param {...(string|Node)} children
 * @returns {HTMLElement}
 */
export const el = (tag, className, ...children) => {
  const node = document.createElement(tag);
  node.className = className;
  for (const child of children) {
    node.append(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return node;
};

/** @returns {HTMLElement} the app's logo mark */
export const logo = () => {
  const span = el('span', 'logo');
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 4 4');
  svg.setAttribute('shape-rendering', 'crispEdges');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('fill', 'currentColor');
  path.setAttribute('fill-rule', 'evenodd');
  path.setAttribute('d', LOGO_PATH);
  svg.append(path);
  span.append(svg);
  return span;
};

/** @returns {HTMLElement} the animated three-dot loading mark */
export const dots = () => el('span', 'dots', el('i', ''), el('i', ''), el('i', ''));
