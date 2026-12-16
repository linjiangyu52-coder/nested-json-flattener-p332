import { readdirSync, readFileSync, writeFileSync } from 'node:fs';

// Schema-trie dotted CSV flattener.
//
// Instead of building a "a.b.c" string for every cell of every row, the
// key paths live in a trie: each node caches its children by key, its
// full dotted name, and (for leaf paths) its column number. Rows that
// repeat a shape — most of them — then cost one Map lookup per key and
// no string building at all. Cells land in two flat buffers (column
// numbers and finished CSV text) with a row-start table, so emission
// never allocates per-row pair objects. Wide sparse tables emit by
// comma runs between sorted cells; narrow tables fill a reused dense
// row and join it.

const inputName = readdirSync('/input')[0];
const rows = JSON.parse(readFileSync('/input/' + inputName, 'utf8'));

const NEEDS_QUOTES = /[",\r\n]/;

function quote(text) {
  return NEEDS_QUOTES.test(text)
    ? '"' + text.replaceAll('"', '""') + '"'
    : text;
}

function cellText(value) {
  if (value === null) return '';
  const type = typeof value;
  if (type === 'string') return quote(value);
  if (type === 'object') return quote(JSON.stringify(value)); // array
  return '' + value; // number or boolean, already in JSON form
}

// Trie node: [children Map | null, column number | -1, dotted name]
const root = [new Map(), -1, ''];
const columnNames = [];
// A dotted key ("user.name") and the nested path user.name are different
// trie nodes but the same column, so first-time column assignment also
// checks the dotted name itself.
const columnByName = new Map();

const cellColumns = [];
const cellTexts = [];
const rowStarts = [0];

function walk(object, node) {
  const children = node[0];
  for (const key in object) {
    let child = children.get(key);
    if (child === undefined) {
      child = [
        new Map(),
        -1,
        node[2] === '' ? key : node[2] + '.' + key,
      ];
      children.set(key, child);
    }
    const value = object[key];
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      walk(value, child);
    } else {
      if (child[1] < 0) {
        let column = columnByName.get(child[2]);
        if (column === undefined) {
          column = columnNames.length;
          columnByName.set(child[2], column);
          columnNames.push(child[2]);
        }
        child[1] = column;
      }
      cellColumns.push(child[1]);
      cellTexts.push(cellText(value));
    }
  }
}

for (let i = 0; i < rows.length; i++) {
  walk(rows[i], root);
  rowStarts.push(cellColumns.length);
}

// Sort column names in JavaScript's default string order and remap the
// first-seen column numbers onto that order.
const order = columnNames.map((_, i) => i);
order.sort((a, b) => (columnNames[a] < columnNames[b] ? -1 : 1));
const remap = new Int32Array(columnNames.length);
const headerNames = new Array(columnNames.length);
for (let i = 0; i < order.length; i++) {
  remap[order[i]] = i;
  headerNames[i] = quote(columnNames[order[i]]);
}
for (let i = 0; i < cellColumns.length; i++) {
  cellColumns[i] = remap[cellColumns[i]];
}

const columnCount = columnNames.length;
const lines = [headerNames.join(',')];
const dense = new Array(columnCount);

for (let r = 0; r < rows.length; r++) {
  const start = rowStarts[r];
  const end = rowStarts[r + 1];
  const count = end - start;
  if (columnCount > count * 4 && count > 0) {
    // Sparse row in a wide table: insertion-sort its cells by column
    // (few cells, so this is cheap) and emit comma runs for the gaps.
    for (let i = start + 1; i < end; i++) {
      const col = cellColumns[i];
      const text = cellTexts[i];
      let j = i - 1;
      while (j >= start && cellColumns[j] > col) {
        cellColumns[j + 1] = cellColumns[j];
        cellTexts[j + 1] = cellTexts[j];
        j--;
      }
      cellColumns[j + 1] = col;
      cellTexts[j + 1] = text;
    }
    let line = '';
    let at = 0;
    for (let i = start; i < end; i++) {
      const col = cellColumns[i];
      line += ','.repeat(col - at + (i > start ? 1 : 0));
      line += cellTexts[i];
      at = col + 1;
    }
    if (at < columnCount) line += ','.repeat(columnCount - at);
    lines.push(line);
  } else {
    dense.fill('');
    for (let i = start; i < end; i++) {
      dense[cellColumns[i]] = cellTexts[i];
    }
    lines.push(dense.join(','));
  }
}

writeFileSync(
  '/output/' + inputName.replace(/\.in$/, '.out'),
  lines.join('\n') + '\n',
);
