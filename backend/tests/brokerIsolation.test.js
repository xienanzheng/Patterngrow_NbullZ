import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

// Nothing but the Trading page reaches a broker: not the assistant, not the MCP server, not a score or a scheduled job.

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const BROKERS = join(root, 'backend/brokers');

const sourceFiles = ['backend', 'frontend/src'].flatMap((folder) => readdirSync(join(root, folder), { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && /\.(js|jsx|mjs|cjs|ts|tsx)$/.test(entry.name))
  .map((entry) => join(entry.parentPath, entry.name)))
  .filter((file) => !/\/(node_modules|dist)\/|\/backend\/tests\//.test(file));

/** The files that `source`, standing at `file`, imports by a path. */
const imported = (file, source) => [...source.matchAll(/(?:from|import|import\(|require\()\s*['"`](\.[^'"`]*)['"`]/g)]
  .map(([, path]) => resolve(dirname(file), path));
const usesBrokers = (file, source = readFileSync(file, 'utf8')) => imported(file, source)
  .some((path) => path === BROKERS || path.startsWith(`${BROKERS}/`));

it('only the broker route imports from backend/brokers', () => {
  const users = sourceFiles.filter((file) => !file.startsWith(`${BROKERS}/`)).filter((file) => usesBrokers(file));
  expect(users.map((file) => relative(root, file))).toEqual(['backend/routes/broker.js']);
});

it('would notice every way of importing', () => {
  const file = join(root, 'backend/mcp/server.js');
  for (const source of [
    "import { confirmOrder } from '../brokers/orderService.js';", "import '../brokers/index.js';", "await import('../brokers/index.js')",
    'export * from "../brokers/access.js";', "import {\n  a,\n} from '../brokers/access.js';", "require('../brokers')",
  ]) expect(usesBrokers(file, source)).toBe(true);
  expect(usesBrokers(file, "import x from '../utils/brokers.js'; // see backend/brokers/")).toBe(false);
});

it('only orderService.js asks a broker to place an order, or says yes to its question', () => {
  const placing = sourceFiles.filter((file) => file.startsWith(join(root, 'backend/'))).filter((file) => /ask\('(place|answer)'|\.(place|answer)\(/.test(readFileSync(file, 'utf8')));
  expect(placing.map((file) => relative(root, file))).toEqual(['backend/brokers/orderService.js']);
});
