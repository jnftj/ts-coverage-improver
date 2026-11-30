import { posix } from 'node:path';
import ts from 'typescript';
import type { CandidateInspector } from '../application/generation-context';
import { Problem } from '../domain/errors';

function literal(node: ts.Node | undefined) {
  return node && ts.isStringLiteralLike(node) ? node.text : undefined;
}

function descendants(node: ts.Node, visit: (node: ts.Node) => void) {
  visit(node);
  node.forEachChild((child) => descendants(child, visit));
}

function callParts(expression: ts.Expression, checker: ts.TypeChecker): string[] {
  if (ts.isPropertyAccessExpression(expression))
    return [...callParts(expression.expression, checker), expression.name.text];
  if (ts.isElementAccessExpression(expression)) {
    const name = literal(expression.argumentExpression);
    return name === undefined ? [] : [...callParts(expression.expression, checker), name];
  }
  if (ts.isCallExpression(expression)) return callParts(expression.expression, checker);
  if (ts.isTaggedTemplateExpression(expression)) return callParts(expression.tag, checker);
  if (!ts.isIdentifier(expression)) return [];
  const declaration = checker.getSymbolAtLocation(expression)?.declarations?.[0];
  if (!declaration) return [expression.text];
  if (!ts.isImportSpecifier(declaration)) return [];
  const imported = declaration.parent.parent.parent;
  if (!ts.isImportDeclaration(imported) || literal(imported.moduleSpecifier) !== '@jest/globals')
    return [];
  return [(declaration.propertyName ?? declaration.name).text];
}

export function assertMeaningfulGeneratedTest(
  content: string,
  target: string,
  destination: string,
) {
  let source: ts.SourceFile;
  try {
    source = ts.createSourceFile(destination, content, ts.ScriptTarget.Latest, true);
  } catch {
    throw new Problem('candidate', 'Could not parse the generated TypeScript test');
  }
  const options = { noResolve: true, noLib: true };
  const program = ts.createProgram([destination], options, {
    ...ts.createCompilerHost(options),
    getSourceFile: (fileName) => (fileName === destination ? source : undefined),
    fileExists: (fileName) => fileName === destination,
    readFile: (fileName) => (fileName === destination ? content : undefined),
  });
  const checker = program.getTypeChecker();
  const targetStem = target.replace(/\.tsx?$/, '');
  function referencesTarget(module: string | undefined) {
    if (!module || !/^\.{1,2}(?:\/|$)/.test(module)) return false;
    const resolved = posix
      .normalize(posix.join(posix.dirname(destination), module))
      .replace(/\/$/, '');
    return (
      resolved.replace(/\.[jt]sx?$/, '') === targetStem ||
      (posix.basename(targetStem) === 'index' && resolved === posix.dirname(targetStem))
    );
  }
  function targetModuleCall(node: ts.Node) {
    return (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) &&
          callParts(node.expression, checker)[0] === 'require')) &&
      referencesTarget(literal(node.arguments[0]))
    );
  }
  let importsTarget = false;
  const mockMethods = new Set(['mock', 'doMock', 'setMock', 'unstable_mockModule']);
  const commentPositions = new Set<number>();
  descendants(source, (node) => {
    for (const range of [
      ...(ts.getLeadingCommentRanges(content, node.getFullStart()) ?? []),
      ...(ts.getTrailingCommentRanges(content, node.end) ?? []),
    ]) {
      if (commentPositions.has(range.pos)) continue;
      commentPositions.add(range.pos);
      if (/\bistanbul\s+ignore\b/i.test(content.slice(range.pos, range.end)))
        throw new Problem(
          'candidate',
          'The generated test may not contain Istanbul ignore directives',
        );
    }
    if (ts.isImportDeclaration(node) && referencesTarget(literal(node.moduleSpecifier))) {
      const clause = node.importClause;
      const bindings = clause?.namedBindings;
      if (
        !clause ||
        (!clause.isTypeOnly &&
          (clause.name ||
            !bindings ||
            ts.isNamespaceImport(bindings) ||
            !bindings.elements.length ||
            bindings.elements.some((binding) => !binding.isTypeOnly)))
      )
        importsTarget = true;
    }
    if (
      ts.isImportEqualsDeclaration(node) &&
      !node.isTypeOnly &&
      ts.isExternalModuleReference(node.moduleReference) &&
      referencesTarget(literal(node.moduleReference.expression))
    )
      importsTarget = true;
    if (targetModuleCall(node)) importsTarget = true;
    if (!ts.isCallExpression(node)) return;
    const [name, ...modifiers] = callParts(node.expression, checker);
    if (
      name === 'jest' &&
      modifiers.some((part) => mockMethods.has(part)) &&
      referencesTarget(literal(node.arguments[0]))
    ) {
      throw new Problem(
        'candidate',
        'The generated test may not mock the file it is meant to cover',
      );
    }
  });
  if (!importsTarget)
    throw new Problem('candidate', 'The generated test must import the target file at runtime');
}

export const generatedTestInspector: CandidateInspector = {
  inspect: assertMeaningfulGeneratedTest,
  imports: (source) =>
    ts.preProcessFile(source, true, true).importedFiles.map((file) => file.fileName),
  assertFunctionGain(source, before, after) {
    const script = ts.createSourceFile(before.path, source, ts.ScriptTarget.Latest, true);
    const uncoveredAfter = new Set(after.uncovered);
    let hasUncoveredBody = false;
    let gainedInBody = false;
    descendants(script, (node) => {
      const body = ts.isPropertyDeclaration(node)
        ? node.initializer
        : ts.isClassStaticBlockDeclaration(node) || (ts.isFunctionLike(node) && 'body' in node)
          ? node.body
          : undefined;
      if (!body) return;
      const first = ts.isBlock(body)
        ? body.statements[0]
        : ts.isPropertyDeclaration(node)
          ? node
          : body;
      const last = ts.isBlock(body) ? body.statements.at(-1) : body;
      if (!first || !last) return;
      const start = script.getLineAndCharacterOfPosition(first.getStart(script)).line + 1;
      const end = script.getLineAndCharacterOfPosition(last.end - 1).line + 1;
      for (const line of before.uncovered) {
        if (line < start || line > end) continue;
        hasUncoveredBody = true;
        if (!uncoveredAfter.has(line)) gainedInBody = true;
      }
    });
    if (hasUncoveredBody && !gainedInBody)
      throw new Problem(
        'candidate',
        'The suite gained no covered lines inside a target function or class initializer',
      );
  },
};
