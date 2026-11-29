/**
 * Calculadora de Spotlight: evalúa expresiones como "12*(3+4)", "2^10",
 * "sqrt(81)", "15% de 300" o "3,5 + 1,25" sin `eval`.
 *
 * Gramática (descenso recursivo):
 *   expresión := término (("+" | "-") término)*
 *   término   := unario (("*" | "/" | "×" | "÷" | implícito) unario)*
 *   unario    := ("-" | "+") unario | potencia   (-3^2 = -9)
 *   potencia  := postfijo ("^" unario)?          (derecha a izquierda)
 *   postfijo  := primario ("%" | "!")*
 *   primario  := número | constante | función "(" expresión ")" | "(" expresión ")"
 */

const FUNCTIONS: Record<string, (x: number) => number> = {
  sqrt: Math.sqrt,
  raiz: Math.sqrt,
  cbrt: Math.cbrt,
  abs: Math.abs,
  sin: (x) => Math.sin(x),
  sen: (x) => Math.sin(x),
  cos: (x) => Math.cos(x),
  tan: (x) => Math.tan(x),
  asin: Math.asin,
  acos: Math.acos,
  atan: Math.atan,
  ln: Math.log,
  log: Math.log10,
  exp: Math.exp,
  round: Math.round,
  floor: Math.floor,
  ceil: Math.ceil,
};

const CONSTANTS: Record<string, number> = { pi: Math.PI, π: Math.PI, e: Math.E, tau: Math.PI * 2 };

type Token =
  | { kind: "number"; value: number }
  | { kind: "name"; value: string }
  | { kind: "op"; value: string };

class CalcError extends Error {}

function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  // "15% de 300" / "15% of 300" → "15% * 300".
  const text = input
    .toLowerCase()
    .replace(/%\s*(de|of|del)\s+/g, "% * ")
    .replace(/\s+/g, " ")
    .trim();
  let i = 0;
  while (i < text.length) {
    const char = text[i];
    if (char === " ") {
      i++;
      continue;
    }
    const number = /^(\d+(?:[.,]\d+)?|[.,]\d+)(?:e[+-]?\d+)?/.exec(text.slice(i));
    if (number) {
      tokens.push({ kind: "number", value: Number(number[0].replace(",", ".")) });
      i += number[0].length;
      continue;
    }
    const name = /^[a-zπτ]+/.exec(text.slice(i));
    if (name) {
      // "3x4" o "3 x 4": la equis suelta multiplica.
      tokens.push(name[0] === "x" ? { kind: "op", value: "*" } : { kind: "name", value: name[0] });
      i += name[0].length;
      continue;
    }
    if ("+-*/^()%!×÷x·".includes(char)) {
      const op = char === "×" || char === "·" ? "*" : char === "÷" ? "/" : char;
      tokens.push({ kind: "op", value: op });
      i++;
      continue;
    }
    throw new CalcError(`carácter inesperado: ${char}`);
  }
  return tokens;
}

function factorial(n: number): number {
  if (!Number.isInteger(n) || n < 0 || n > 170) throw new CalcError("factorial inválido");
  let result = 1;
  for (let k = 2; k <= n; k++) result *= k;
  return result;
}

class Parser {
  private index = 0;
  constructor(private readonly tokens: Token[]) {}

  parse(): number {
    const value = this.expression();
    if (this.index < this.tokens.length) throw new CalcError("sobran símbolos");
    return value;
  }

  private peek(): Token | undefined {
    return this.tokens[this.index];
  }

  private isOp(value: string): boolean {
    const token = this.peek();
    return token?.kind === "op" && token.value === value;
  }

  private expression(): number {
    let value = this.term();
    for (;;) {
      if (this.isOp("+")) {
        this.index++;
        value += this.term();
      } else if (this.isOp("-")) {
        this.index++;
        value -= this.term();
      } else return value;
    }
  }

  private term(): number {
    let value = this.unary();
    for (;;) {
      const token = this.peek();
      if (token?.kind === "op" && (token.value === "*" || token.value === "x")) {
        this.index++;
        value *= this.unary();
      } else if (token?.kind === "op" && token.value === "/") {
        this.index++;
        value /= this.unary();
      } else if (token && (token.kind === "number" || token.kind === "name" || (token.kind === "op" && token.value === "("))) {
        // Multiplicación implícita: "2pi", "3(4+1)".
        value *= this.power();
      } else return value;
    }
  }

  private unary(): number {
    if (this.isOp("-")) {
      this.index++;
      return -this.unary();
    }
    if (this.isOp("+")) {
      this.index++;
      return this.unary();
    }
    return this.power();
  }

  private power(): number {
    const base = this.postfix();
    if (this.isOp("^")) {
      this.index++;
      return base ** this.unary();
    }
    return base;
  }

  private postfix(): number {
    let value = this.primary();
    for (;;) {
      if (this.isOp("%")) {
        this.index++;
        value /= 100;
      } else if (this.isOp("!")) {
        this.index++;
        value = factorial(value);
      } else return value;
    }
  }

  private primary(): number {
    const token = this.peek();
    if (!token) throw new CalcError("falta un número");
    if (token.kind === "number") {
      this.index++;
      return token.value;
    }
    if (token.kind === "op" && token.value === "(") {
      this.index++;
      const value = this.expression();
      if (!this.isOp(")")) throw new CalcError("falta «)»");
      this.index++;
      return value;
    }
    if (token.kind === "name") {
      this.index++;
      if (Object.hasOwn(CONSTANTS, token.value)) return CONSTANTS[token.value];
      if (Object.hasOwn(FUNCTIONS, token.value)) {
        if (!this.isOp("(")) throw new CalcError("falta «(»");
        this.index++;
        const argument = this.expression();
        if (!this.isOp(")")) throw new CalcError("falta «)»");
        this.index++;
        return FUNCTIONS[token.value](argument);
      }
    }
    throw new CalcError("expresión inválida");
  }
}

/** Solo intenta calcular lo que parece una cuenta, no cualquier texto. */
export function looksLikeMath(input: string): boolean {
  const text = input.trim().toLowerCase();
  if (!text) return false;
  if (!/[\d)πe]/.test(text)) return false;
  // Un número suelto no es una cuenta ("2026" busca archivos, no calcula).
  if (/^[\d.,\s]+$/.test(text)) return false;
  return /[-+*/^%!×÷()·]|\dx\d|(?<![a-z])(sqrt|raiz|cbrt|abs|sin|sen|cos|tan|asin|acos|atan|ln|log|exp|round|floor|ceil|pi)(?![a-z])|π/.test(text);
}

/** El resultado, o `null` si no es una cuenta válida. */
export function evaluate(input: string): number | null {
  if (!looksLikeMath(input)) return null;
  try {
    const value = new Parser(tokenize(input)).parse();
    return Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

/** Formatea sin el ruido de coma flotante (0.1 + 0.2 → 0,3). */
export function formatResult(value: number, locale: string): string {
  const rounded = Number(value.toPrecision(12));
  if (Math.abs(rounded) >= 1e15 || (rounded !== 0 && Math.abs(rounded) < 1e-9)) {
    return rounded.toExponential(6).replace(/\.?0+e/, "e");
  }
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 10 }).format(rounded);
}
