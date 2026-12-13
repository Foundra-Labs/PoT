import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url), ts = require('typescript');
const source = (await readFile(new URL('../components/table-size.tsx', import.meta.url), 'utf8'))
  .replace("import s from './table-size.module.css';", 'const s = new Proxy({}, {get: (_, key) => String(key)});');
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
  .replace(/from (['"])(react(?:\/jsx-runtime)?|react-dom|lucide-react)\1/g, (_, quote, name) => `from ${quote}${pathToFileURL(require.resolve(name)).href}${quote}`);
export const tableSizeModule = 'data:text/javascript;base64,' + Buffer.from(compiled).toString('base64');
