import { posix } from 'node:path';
import ts from 'typescript';

/**
 * What a source text brings in, starts and names, read from its syntax and not from how it is spelled.
 * What a value becomes is not read: a name that is put together from parts, as `"sec" + "rets"`, a key that is worked out, or
 * a way to run text as a program, or to reach Node's own internals, that the lists here do not name.
 */
export interface SourceRead {
  /** Every module that it brings in, with no `node:` before one of Node's own. One named for its types alone never runs, and is left out. */
  modules: string[];
  /** Every load of a module that has no plain name to read. */
  unnamedLoads: string[];
  /** Every use of a way to start another program, by its own name whatever the text calls it. */
  starts: string[];
  /** Every form, but the plain names of its ways, in which the module of starts is brought in. A start through one cannot be read. */
  unreadStarts: string[];
  /** What each `command` of an object is given, as the text writes it. */
  commands: string[];
  /** Every identifier, and every piece of a string or a template. */
  words: string[];
}

/** The functions of `node:child_process` that start another program. */
export const WAYS_TO_START: readonly string[] = ['exec', 'execFile', 'execFileSync', 'execSync', 'fork', 'spawn', 'spawnSync'];

/** What `starts` says after the name of a way that is not called where it stands. */
const HANDED_ON = ', handed on';

const REQUIRE = 'require';
const OTHER_LOADERS: readonly string[] = ['createRequire', 'getBuiltinModule', 'eval', 'Function', 'constructor'];
const PROGRAM_STARTER = 'child_process';
/** The field that says which command of by-hand a run is of. */
const COMMAND = 'command';

const withoutPrefix = (name: string): string => name.replace(/^node:/, '');

/** Whether a module of `SourceRead.modules` reads or writes files. */
export const isFileModule = (name: string): boolean => /^fs(?:\/|$)/.test(name);

/** Whether a text names something, as a whole word of an identifier, a string or a template. */
export const namesIt = ({ words }: SourceRead, name: string): boolean => words.some((word) => new RegExp(`\\b${name}\\b`).test(word));

/** Reads one source text. */
export function readSource(text: string): SourceRead {
  const nodes = nodesOf(ts.createSourceFile('source.ts', text, ts.ScriptTarget.Latest, true));
  const loads = nodes.filter(isLoad);
  const named = loads.flatMap(({ arguments: [name] }) => (name !== undefined && ts.isStringLiteralLike(name) ? [name.text] : []));
  const forTypes = nodes.filter(isForTypesAlone);
  const imported = ts
    .preProcessFile(text, true, true)
    .importedFiles.filter(({ pos }) => !forTypes.some((declaration) => declaration.pos <= pos && pos < declaration.end))
    .map(({ fileName }) => fileName);
  const modules = [...new Set([...imported, ...named].map(withoutPrefix))];
  return {
    modules,
    unnamedLoads: [...loads.filter(hasNoPlainName), ...nodes.filter(isOtherLoader)].map((node) => node.getText()),
    starts: modules.includes(PROGRAM_STARTER) ? startsAmong(nodes) : [],
    unreadStarts: nodes.filter(takesWholeModule).map((node) => node.parent.getText()),
    commands: nodes.flatMap(commandIn),
    words: nodes.flatMap(wordOf),
  };
}

/** Every file that a file of this repo brings in, itself included, by the files' own imports. */
export function reachedFrom(entry: string, textOf: (file: string) => string): Map<string, SourceRead> {
  const reached = new Map<string, SourceRead>();
  const queue = [entry];
  for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
    if (reached.has(file)) continue;
    const read = readSource(textOf(file));
    reached.set(file, read);
    const folder = posix.dirname(file);
    queue.push(...read.modules.filter((name) => name.startsWith('.')).map((name) => posix.join(folder, name.replace(/\.js$/, '.ts'))));
  }
  return reached;
}

/** Every start that cannot be read, by its file, in every file of a reached graph, whatever modules that file names. */
export const unreadIn = (reached: ReadonlyMap<string, SourceRead>): string[] =>
  [...reached].flatMap(([file, { unreadStarts }]) => unreadStarts.map((form) => `${file}: ${form}`));

/** Every load with no plain name, by its file, in every file of a reached graph. */
export const unnamedIn = (reached: ReadonlyMap<string, SourceRead>): string[] =>
  [...reached].flatMap(([file, { unnamedLoads }]) => unnamedLoads.map((load) => `${file}: ${load}`));

/** Every module from outside this repo that a reached graph brings in, once, by its name's order. */
export const outsideModulesOf = (reached: ReadonlyMap<string, SourceRead>): string[] =>
  [...new Set([...reached.values()].flatMap(({ modules }) => modules))].filter((name) => !name.startsWith('.')).sort();

function nodesOf(node: ts.Node): ts.Node[] {
  const nodes = [node];
  ts.forEachChild(node, (child) => {
    nodes.push(...nodesOf(child));
  });
  return nodes;
}

const isForTypesAlone = (node: ts.Node): boolean =>
  (ts.isImportDeclaration(node) && node.importClause?.isTypeOnly === true) || (ts.isExportDeclaration(node) && node.isTypeOnly);

const isLoad = (node: ts.Node): node is ts.CallExpression =>
  ts.isCallExpression(node) &&
  (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === REQUIRE));

const hasNoPlainName = ({ arguments: [name] }: ts.CallExpression): boolean => name === undefined || !ts.isStringLiteralLike(name);

/** Whether a node names a loader of modules, but for a `require` that is the plain callee of a load. */
function isOtherLoader(node: ts.Node): boolean {
  if (!ts.isIdentifier(node) && !ts.isStringLiteralLike(node)) return false;
  return OTHER_LOADERS.includes(node.text) || (node.text === REQUIRE && !(isLoad(node.parent) && node.parent.expression === node));
}

/** Whether a node names the module of starts where anything but the plain names of its ways, or types alone, is taken from it. */
function takesWholeModule(node: ts.Node): boolean {
  if (!ts.isStringLiteralLike(node) || withoutPrefix(node.text) !== PROGRAM_STARTER || isForTypesAlone(node.parent)) return false;
  const taken = ts.isImportDeclaration(node.parent) ? node.parent.importClause : undefined;
  if (taken?.namedBindings === undefined || taken.name !== undefined || !ts.isNamedImports(taken.namedBindings)) return true;
  return !taken.namedBindings.elements.every(({ isTypeOnly, propertyName, name }) => isTypeOnly || WAYS_TO_START.includes((propertyName ?? name).text));
}

function commandIn(node: ts.Node): string[] {
  const isField = ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node);
  if (!isField || !(ts.isIdentifier(node.name) || ts.isStringLiteralLike(node.name)) || node.name.text !== COMMAND) return [];
  return [ts.isPropertyAssignment(node) ? node.initializer.getText() : node.getText()];
}

function wordOf(node: ts.Node): string[] {
  const hasWords = ts.isIdentifier(node) || ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node);
  return hasWords ? [node.text] : [];
}

function startsAmong(nodes: readonly ts.Node[]): string[] {
  const ownNames = new Map(WAYS_TO_START.map((way) => [way, way]));
  for (const node of nodes) {
    const ownName = ts.isImportSpecifier(node) ? node.propertyName?.text : undefined;
    if (ts.isImportSpecifier(node) && ownName !== undefined && WAYS_TO_START.includes(ownName)) ownNames.set(node.name.text, ownName);
  }
  return nodes.flatMap((node) => {
    const isKey = ts.isStringLiteralLike(node) && ts.isElementAccessExpression(node.parent);
    const way = ts.isIdentifier(node) || isKey ? ownNames.get(node.text) : undefined;
    if (way === undefined || ts.isImportSpecifier(node.parent)) return [];
    return [isCalled(node) ? way : `${way}${HANDED_ON}`];
  });
}

function isCalled(node: ts.Node): boolean {
  const { parent } = node;
  const isMember = (ts.isPropertyAccessExpression(parent) && parent.name === node) || ts.isElementAccessExpression(parent);
  const callee = isMember ? parent : node;
  return ts.isCallExpression(callee.parent) && callee.parent.expression === callee;
}
