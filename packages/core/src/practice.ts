import { parser } from "@lezer/python";
import type { SyntaxNode } from "@lezer/common";

type Value = string | number | boolean | null | number[];
type Scope = Map<string, Value>;
const fail = (message: string): never => {
  throw new Error(message);
};
function children(node: SyntaxNode) {
  const result: SyntaxNode[] = [];
  for (let c = node.firstChild; c; c = c.nextSibling)
    if (!["(", ")", ",", "[", "]", ":", "Comment"].includes(c.name)) result.push(c);
  return result;
}
function num(x: Value) {
  return typeof x === "number" && Number.isFinite(x) ? x : fail("Expected a finite number");
}
function show(x: Value): string {
  if (Array.isArray(x)) return "[" + x.join(", ") + "]";
  return x === null ? "None" : x === true ? "True" : x === false ? "False" : String(x);
}
function op(a: Value, sign: string, b: Value): Value {
  if (sign === "==" || sign === "!=") {
    const match = Array.isArray(a) && Array.isArray(b) ? show(a) === show(b) : a === b;
    return sign === "==" ? match : !match;
  }
  if (sign === "+" && typeof a === "string" && typeof b === "string")
    return a.length + b.length <= 4000 ? a + b : fail("String limit");
  const x = num(a),
    y = num(b);
  if (y === 0 && ["/", "//", "%"].includes(sign)) fail("Division by zero");
  switch (sign) {
    case "+":
      return x + y;
    case "-":
      return x - y;
    case "*":
      return x * y;
    case "/":
      return x / y;
    case "**":
      return x ** y;
    case "//":
      return Math.floor(x / y);
    case "%":
      return x - Math.floor(x / y) * y;
    case "<":
      return x < y;
    case ">":
      return x > y;
    case ">=":
      return x >= y;
    case "<=":
      return x <= y;
    default:
      return fail("Unsupported operator " + sign);
  }
}
const math = new Map<string, (x: number) => number>([
  ["abs", Math.abs],
  ["sqrt", Math.sqrt],
  ["sin", Math.sin],
  ["cos", Math.cos],
  ["log", Math.log],
  ["exp", Math.exp],
]);
export function bisect(formula: string, left: number, right: number, rounds: number) {
  if (
    ![left, right].every(Number.isFinite) ||
    left >= right ||
    !Number.isInteger(rounds) ||
    rounds < 0 ||
    rounds > 40
  )
    return fail("Choose increasing endpoints and up to 40 rounds.");
  const fn = practice(formula, true);
  const sample = (x: number) => fn.sample(x, 1);
  let lo = left,
    hi = right;
  const start = sample(lo),
    end = sample(hi);
  if (start === 0 || end === 0) return { lo, hi, mid: start === 0 ? lo : hi, value: 0, round: 0 };
  if (Math.sign(start) === Math.sign(end)) return fail("Choose endpoints with opposite signs.");
  for (let round = 0; ; round++) {
    const mid = lo + (hi - lo) / 2;
    const value = sample(mid);
    if (round === rounds || value === 0 || mid === lo || mid === hi)
      return { lo, hi, mid, value, round };
    if (Math.sign(value) === Math.sign(start)) lo = mid;
    else hi = mid;
  }
}

export function practice(source: string, formula = false) {
  if (source.length > 6000) fail("Use a shorter program");
  const root = parser.parse(source).topNode;
  root.cursor().iterate((n) => {
    if (n.type.isError)
      fail("Check syntax near line " + source.slice(0, n.from).split("\n").length);
  });
  const text = (n: SyntaxNode) => source.slice(n.from, n.to);
  const functions = new Map<string, SyntaxNode>();
  let budget = formula ? 30000 : 12000,
    output = "",
    depth = 0;
  const trace: string[] = [];
  const tick = () => {
    if (--budget < 0) fail("Step limit reached");
  };
  function expr(n: SyntaxNode, env: Scope): Value {
    tick();
    const c = children(n);
    const at = (i: number) => expr(c[i]!, env);
    const name = text(n);
    switch (n.name) {
      case "Number":
        return num(Number(name.replaceAll("_", "")));
      case "Boolean":
        return name === "True";
      case "None":
        return null;
      case "String":
        return name.slice(1, -1).replaceAll("\\n", "\n");
      case "VariableName":
        return env.has(name) ? env.get(name)! : fail("Unknown name " + name);
      case "ArrayExpression":
        return c.map((v) => num(expr(v, env)));
      case "ParenthesizedExpression":
        return at(0);
      case "UnaryExpression": {
        const sign = text(c[0]!);
        if (sign === "not") return !at(1);
        if (sign === "-" || sign === "+") return (sign === "-" ? -1 : 1) * num(at(1));
        return fail("Unsupported unary operator");
      }
      case "BinaryExpression":
        return op(at(0), text(c[1]!), at(2));
      case "MemberExpression": {
        const list = at(0);
        const sub = children(c[1]!);
        if (
          (Array.isArray(list) || typeof list === "string") &&
          c[1]?.name === "Subscript" &&
          sub.length === 1
        )
          return list.at(num(expr(sub[0]!, env))) ?? fail("Index out of bounds");
        return fail("Only indexing is available");
      }
      case "CallExpression": {
        const key = text(c[0]!);
        const args = children(c[1]!).map((v) => expr(v, env));
        const fn = math.get(key);
        if (fn && args.length === 1) return fn(num(args[0]!));
        if (formula) return fail("Unknown math function");
        if (key === "print") {
          output += args.map(show).join(" ") + "\n";
          if (output.length > 12000) fail("Output limit reached");
          return null;
        }
        const first = args[0];
        if (key === "len" && (Array.isArray(first) || typeof first === "string"))
          return first.length;
        if (key === "range") {
          const [start, end, step = 1] = args.length === 1 ? [0, num(first!)] : args.map(num);
          if (!step || ![start, end, step].every(Number.isInteger)) fail("Invalid range");
          const len = Math.max(0, Math.ceil((end! - start!) / step));
          if (len > 1500) fail("Range too large");
          budget -= len;
          return Array.from({ length: len }, (_, i) => start! + i * step);
        }
        if (key.endsWith(".append") || key.endsWith(".sort")) {
          const list = env.get(key.split(".")[0]!);
          if (!Array.isArray(list) || list.length > 1500) return fail("Expected a short list");
          if (key.endsWith(".append")) list.push(num(first!));
          else {
            budget -= list.length;
            list.sort((a, b) => a - b);
          }
          return null;
        }
        const def = functions.get(key);
        if (!def || ++depth > 32) return fail("Unsupported call or recursion limit: " + key);
        const params = children(def.getChild("ParamList")!).filter(
          (p) => p.name === "VariableName",
        );
        if (args.length !== params.length) fail("Check argument count");
        const local: Scope = new Map(params.map((p, i) => [text(p), args[i]!]));
        const value = run(def.getChild("Body")!, local);
        depth--;
        return value ?? null;
      }
      default:
        return fail("Unsupported expression: " + n.name);
    }
  }
  function run(body: SyntaxNode, env: Scope): Value | undefined {
    for (const n of children(body)) {
      tick();
      const c = children(n);
      const key = text(c[0]!);
      switch (n.name) {
        case "FunctionDefinition":
          functions.set(text(c[1]!), n);
          break;
        case "ReturnStatement":
          return c[1] ? expr(c[1], env) : null;
        case "ExpressionStatement":
          expr(c[0]!, env);
          break;
        case "AssignStatement":
        case "UpdateStatement": {
          if (c[0]?.name !== "VariableName" || c.length !== 3) fail("Assign to one variable");
          const rhs = expr(c[2]!, env);
          const val =
            n.name === "UpdateStatement"
              ? op(expr(c[0]!, env), text(c[1]!).slice(0, -1), rhs)
              : rhs;
          env.set(key, val);
          if (trace.length < 100) trace.push(key + " = " + show(val).slice(0, 150));
          break;
        }
        case "IfStatement": {
          if (c.length > 5) fail("Use nested if instead of elif");
          const branch = expr(c[1]!, env) ? c[2] : c[4];
          const v = branch ? run(branch, env) : undefined;
          if (v !== undefined) return v;
          break;
        }
        case "WhileStatement":
          while (expr(c[1]!, env)) {
            tick();
            const v = run(c[2]!, env);
            if (v !== undefined) return v;
          }
          break;
        case "ForStatement": {
          const seq = expr(c[3]!, env);
          if (!Array.isArray(seq) && typeof seq !== "string")
            return fail("Expected a list or string");
          for (const x of seq) {
            tick();
            env.set(text(c[1]!), x);
            const v = run(c[4]!, env);
            if (v !== undefined) return v;
          }
          break;
        }
        default:
          fail("Unsupported statement: " + n.name);
      }
    }
    return undefined;
  }
  return {
    execute() {
      run(root, new Map());
      return { output, trace };
    },
    sample(x: number, a: number) {
      if (
        !formula ||
        children(root).length !== 1 ||
        root.firstChild?.name !== "ExpressionStatement"
      )
        return fail("Expected one expression");
      return num(
        expr(
          root.firstChild.firstChild!,
          new Map([
            ["x", x],
            ["a", a],
            ["pi", Math.PI],
          ]),
        ),
      );
    },
  };
}
