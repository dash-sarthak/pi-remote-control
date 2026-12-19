/**
 * A small lossless syntax highlighter: source in, ordered tokens out, the
 * token texts always joining back to the source. It knows keywords,
 * calls, strings, numbers and comments for the languages pi writes most;
 * anything else stays plain. Pure.
 *
 * @typedef {'plain' | 'keyword' | 'function' | 'string' | 'number' | 'comment'} TokenKind
 * @typedef {{ kind: TokenKind, text: string }} Token
 * @typedef {{
 *   label: string,
 *   keywords: Set<string>,
 *   line: string[],
 *   block: Array<[string, string]>,
 *   quotes: string[],
 *   triple: boolean,
 * }} Grammar
 */

/** @param {string} words */
const set = (words) => new Set(words.split(' '));

const cLike = { line: ['//'], block: /** @type {Array<[string, string]>} */ ([['/*', '*/']]) };

/** @type {Record<string, Grammar>} */
const grammars = {
  python: {
    label: 'Python',
    keywords: set(
      'False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield match case self',
    ),
    line: ['#'],
    block: [],
    quotes: ['"', "'"],
    triple: true,
  },
  javascript: {
    label: 'JavaScript',
    keywords: set(
      'async await break case catch class const continue default delete do else export extends false finally for from function if import in instanceof let new null of return static super switch this throw true try typeof undefined var void while yield',
    ),
    ...cLike,
    quotes: ['"', "'", '`'],
    triple: false,
  },
  shell: {
    label: 'Shell',
    keywords: set(
      'if then else elif fi for in do done while until case esac function return local export set',
    ),
    line: ['#'],
    block: [],
    quotes: ['"', "'"],
    triple: false,
  },
  json: {
    label: 'JSON',
    keywords: set('true false null'),
    line: [],
    block: [],
    quotes: ['"'],
    triple: false,
  },
  java: {
    label: 'Java',
    keywords: set(
      'abstract boolean break case catch class continue default do double else enum extends false final finally float for if implements import instanceof int interface long new null package private protected public return static super switch this throw throws true try var void while',
    ),
    ...cLike,
    quotes: ['"', "'"],
    triple: false,
  },
  go: {
    label: 'Go',
    keywords: set(
      'break case chan const continue default defer else false fallthrough for func go goto if import interface map nil package range return select struct switch true type var',
    ),
    ...cLike,
    quotes: ['"', "'", '`'],
    triple: false,
  },
  rust: {
    label: 'Rust',
    keywords: set(
      'as async await break const continue crate else enum false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while',
    ),
    ...cLike,
    quotes: ['"'],
    triple: false,
  },
  c: {
    label: 'C',
    keywords: set(
      'auto break case char const continue default do double else enum extern float for goto if int long return short signed sizeof static struct switch typedef union unsigned void while include define',
    ),
    ...cLike,
    quotes: ['"', "'"],
    triple: false,
  },
};

/** @type {Record<string, string>} */
const aliases = {
  py: 'python',
  python3: 'python',
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  jsx: 'javascript',
  ts: 'typescript',
  tsx: 'typescript',
  typescript: 'typescript',
  sh: 'shell',
  bash: 'shell',
  zsh: 'shell',
  console: 'shell',
  golang: 'go',
  rs: 'rust',
  cpp: 'c',
  h: 'c',
};

/**
 * @param {string} lang fence tag, any case
 * @returns {Grammar | null}
 */
const grammarFor = (lang) => {
  const name = aliases[lang] ?? lang;
  if (name === 'typescript') {
    const js = /** @type {Grammar} */ (grammars.javascript);
    return {
      ...js,
      label: 'TypeScript',
      keywords: new Set([...js.keywords, ...set('type interface enum implements readonly as')]),
    };
  }
  return grammars[name] ?? null;
};

/**
 * @param {string} lang fence tag
 * @returns {string} display name for a code block header
 */
export const languageLabel = (lang) => (lang === '' ? 'Code' : (grammarFor(lang)?.label ?? lang));

/**
 * @param {string} code
 * @param {number} start index of the opening quote
 * @param {string} quote the quote sequence
 * @param {boolean} multiline whether newlines may appear inside
 * @returns {number} index just past the closing quote, or the line/text end
 */
const stringEnd = (code, start, quote, multiline) => {
  let i = start + quote.length;
  while (i < code.length) {
    if (code[i] === '\\') i += 2;
    else if (code.startsWith(quote, i)) return i + quote.length;
    else if (code[i] === '\n' && !multiline) return i;
    else i += 1;
  }
  return code.length;
};

const NUMBER = /^(?:0x[0-9a-f]+|\d[\d_]*(?:\.\d+)?(?:e[+-]?\d+)?)/i;
const WORD = /^[A-Za-z_$][\w$]*/;

/**
 * @param {string} code
 * @param {string} lang fence tag
 * @returns {Token[]}
 */
export const highlight = (code, lang) => {
  const grammar = grammarFor(lang);
  if (grammar === null) return [{ kind: 'plain', text: code }];
  /** @type {Token[]} */
  const tokens = [];
  /** @param {TokenKind} kind @param {string} text */
  const push = (kind, text) => {
    const last = tokens.at(-1);
    if (kind === 'plain' && last?.kind === 'plain') last.text += text;
    else tokens.push({ kind, text });
  };
  let i = 0;
  while (i < code.length) {
    const rest = code.slice(i);
    const block = grammar.block.find(([open]) => rest.startsWith(open));
    if (block !== undefined) {
      const close = code.indexOf(block[1], i + block[0].length);
      const end = close === -1 ? code.length : close + block[1].length;
      push('comment', code.slice(i, end));
      i = end;
      continue;
    }
    if (grammar.line.some((marker) => rest.startsWith(marker))) {
      const newline = code.indexOf('\n', i);
      const end = newline === -1 ? code.length : newline;
      push('comment', code.slice(i, end));
      i = end;
      continue;
    }
    const quote = grammar.quotes.find((q) => rest.startsWith(q));
    if (quote !== undefined) {
      const tripled = grammar.triple && rest.startsWith(quote.repeat(3)) ? quote.repeat(3) : quote;
      const end = stringEnd(code, i, tripled, tripled.length === 3 || quote === '`');
      push('string', code.slice(i, end));
      i = end;
      continue;
    }
    const previous = i === 0 ? '' : (code[i - 1] ?? '');
    const number = /[\w$]/.test(previous) ? null : rest.match(NUMBER);
    if (number !== null) {
      push('number', number[0]);
      i += number[0].length;
      continue;
    }
    const word = rest.match(WORD);
    if (word !== null) {
      const text = word[0];
      const kind = grammar.keywords.has(text)
        ? 'keyword'
        : code[i + text.length] === '('
          ? 'function'
          : 'plain';
      push(kind, text);
      i += text.length;
      continue;
    }
    push('plain', code[i] ?? '');
    i += 1;
  }
  return tokens;
};
