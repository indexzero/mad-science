// A reader for the bash that build.sh is written in. It executes nothing.
//
// It answers what a text search cannot: which word sits in every command
// position (at the start of a line, after ";", "&&", "||", "|", and "&",
// inside "$( )" and "( )", after "then", "do", and "else", and in each arm of
// a case), which variables are assigned, where input and output are
// redirected, which functions are defined, and what each here-document holds.
//
// It reads the constructs build.sh uses and throws on any other: backticks,
// arithmetic, process substitution, here-strings, ANSI-C quoting, and a
// command substitution inside a here-document. A construct that could hide a
// command therefore fails the test that calls this, instead of passing
// unread.

const WORD_END = /[\s;&|()<>]/;
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
// After each of these words the next word is again in command position.
const LEADS_COMMAND = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '{', '!']);

// Returns
//   commands     [{ word, args }] in the order they are written; args are the
//                raw words, quotes included
//   assignments  the name of every variable assigned in command position
//   redirects    every redirection as operator plus target, without the file
//                descriptor: ">/dev/null", ">&2", "<<EOF"
//   functions    the name of every function defined
//   heredocs     [{ delimiter, expands, body }]
export function readShell(source) {
  const commands = [];
  const assignments = [];
  const redirects = [];
  const functions = [];
  const heredocs = [];
  // Here-documents opened on the current line; their bodies start after it.
  const pending = [];
  let at = 0;

  const fail = (what) => {
    throw new Error(`readShell: ${what}, at ${JSON.stringify(source.slice(Math.max(0, at - 20), at + 40))}`);
  };
  const peek = (offset = 0) => source[at + offset];
  const op = (text) => ({ type: 'op', text });

  function skipBlanks() {
    for (;;) {
      if (peek() === ' ' || peek() === '\t') at += 1;
      else if (peek() === '\\' && peek(1) === '\n') at += 2;
      else return;
    }
  }

  // `at` is on a "$". Reads a substitution or an expansion and leaves `at`
  // after it. The commands of a "$( )" are recorded as they are read.
  function readDollar() {
    if (peek(1) === '(') {
      if (peek(2) === '(') fail('arithmetic expansion is not read');
      at += 2;
      parseList(true);
      return;
    }
    if (peek(1) === "'") fail('ANSI-C quoting is not read');
    if (peek(1) !== '{') {
      at += 1;
      return;
    }
    at += 2;
    for (let depth = 1; depth > 0; ) {
      if (at >= source.length) fail('an expansion that never closes');
      const char = peek();
      if (char === '`') fail('a backtick substitution is not read');
      if (char === '\\') at += 2;
      else if (char === '"') {
        at += 1;
        readDoubleQuoted();
      } else if (char === '$') readDollar();
      else {
        if (char === '}') depth -= 1;
        at += 1;
      }
    }
  }

  // `at` is just past an opening double quote.
  function readDoubleQuoted() {
    for (;;) {
      if (at >= source.length) fail('a double quote that never closes');
      const char = peek();
      if (char === '`') fail('a backtick substitution is not read');
      if (char === '"') {
        at += 1;
        return;
      }
      if (char === '\\') at += 2;
      else if (char === '$') readDollar();
      else at += 1;
    }
  }

  // Reads one word and returns its raw text.
  function readWord() {
    const start = at;
    while (at < source.length) {
      const char = peek();
      if (char === '`') fail('a backtick substitution is not read');
      if (char === '\\') at += 2;
      else if (char === "'") {
        const close = source.indexOf("'", at + 1);
        if (close === -1) fail('a single quote that never closes');
        at = close + 1;
      } else if (char === '"') {
        at += 1;
        readDoubleQuoted();
      } else if (char === '$') readDollar();
      else if (WORD_END.test(char)) break;
      else at += 1;
    }
    return source.slice(start, at);
  }

  // `at` is on "<" or ">".
  function readRedirect() {
    let operator = peek();
    at += 1;
    if (operator === '<' && peek() === '<') {
      operator = '<<';
      at += 1;
      if (peek() === '<') fail('a here-string is not read');
      if (peek() === '-') {
        operator = '<<-';
        at += 1;
      }
    } else if (operator === '>' && (peek() === '>' || peek() === '|')) {
      operator += peek();
      at += 1;
    }
    if (peek() === '&') {
      operator += '&';
      at += 1;
    }
    if (peek() === '(') fail('process substitution is not read');
    skipBlanks();
    if (at >= source.length || WORD_END.test(peek())) fail('a redirection with no target');
    const target = readWord();
    redirects.push(`${operator}${target}`);
    if (operator.startsWith('<<')) {
      pending.push({
        delimiter: target.replace(/['"\\]/g, ''),
        // The shell expands the body unless the delimiter is quoted.
        expands: !/['"\\]/.test(target),
        strip: operator === '<<-',
      });
    }
  }

  function readHeredocBody(doc) {
    const lines = [];
    for (;;) {
      if (at >= source.length) fail(`the here-document ${doc.delimiter} never ends`);
      let end = source.indexOf('\n', at);
      if (end === -1) end = source.length;
      const line = source.slice(at, end);
      at = Math.min(end + 1, source.length);
      if ((doc.strip ? line.replace(/^\t+/, '') : line) === doc.delimiter) break;
      lines.push(line);
    }
    const body = lines.join('\n');
    if (doc.expands && /\$\(|`/.test(body)) {
      throw new Error(`readShell: a command substitution inside the here-document ${doc.delimiter}, which the shell would run`);
    }
    heredocs.push({ delimiter: doc.delimiter, expands: doc.expands, body });
  }

  function nextToken() {
    for (;;) {
      skipBlanks();
      if (at >= source.length) {
        if (pending.length > 0) fail(`the here-document ${pending[0].delimiter} never starts`);
        return null;
      }
      const char = peek();
      if (char === '#') {
        while (at < source.length && peek() !== '\n') at += 1;
        continue;
      }
      if (char === '\n') {
        at += 1;
        while (pending.length > 0) readHeredocBody(pending.shift());
        return op('\n');
      }
      if (char === '\r') fail('a carriage return');
      if (char === ';' || char === '&' || char === '|') {
        if (char === '&' && peek(1) === '>') fail('an "&>" redirection is not read');
        const doubled = peek(1) === char;
        at += doubled ? 2 : 1;
        return op(doubled ? `${char}${char}` : char);
      }
      if (char === '(' || char === ')') {
        at += 1;
        return op(char);
      }
      if (char === '<' || char === '>') {
        readRedirect();
        continue;
      }
      const word = readWord();
      // Digits directly before a redirection name its file descriptor.
      if (/^[0-9]+$/.test(word) && (peek() === '<' || peek() === '>')) {
        readRedirect();
        continue;
      }
      return { type: 'word', text: word };
    }
  }

  // Reads commands to the end of the source, or to the ")" that closes a
  // substitution or a subshell when `nested`.
  function parseList(nested) {
    let current = null;
    let expect = true;
    // One entry per open case statement: reading a 'pattern' or a 'body'.
    const arms = [];
    for (;;) {
      const token = nextToken();
      if (token === null) {
        if (nested) fail('a "(" that never closes');
        if (arms.length > 0) fail('a case that never closes');
        return;
      }
      const arm = arms.at(-1);
      if (token.type === 'op') {
        if (token.text === ')') {
          if (arm === 'pattern') {
            arms[arms.length - 1] = 'body';
            current = null;
            expect = true;
            continue;
          }
          if (!nested) fail('a ")" with nothing to close');
          if (arms.length > 0) fail('a case that never closes');
          return;
        }
        if (token.text === '(') {
          if (arm === 'pattern') continue;
          if (current !== null && current.args.length === 0) {
            const close = nextToken();
            if (close === null || close.type !== 'op' || close.text !== ')') fail('a "(" in the middle of a command');
            commands.pop();
            functions.push(current.word);
          } else if (expect) {
            parseList(true);
            current = null;
            expect = false;
            continue;
          } else {
            fail('a "(" in the middle of a command');
          }
          current = null;
          expect = true;
          continue;
        }
        if (token.text === ';;') {
          if (arm !== 'body') fail('";;" outside a case arm');
          arms[arms.length - 1] = 'pattern';
        } else if (arm === 'pattern' && token.text !== '|' && token.text !== '\n') {
          fail(`"${token.text}" inside a case pattern`);
        }
        current = null;
        expect = true;
        continue;
      }

      const word = token.text;
      if (arm === 'pattern') {
        // Every word up to the ")" is part of the pattern, except the word
        // that ends the case.
        if (word === 'esac') {
          arms.pop();
          commands.push({ word, args: [] });
          current = null;
          expect = false;
        }
        continue;
      }
      if (expect) {
        if (ASSIGNMENT.test(word)) {
          assignments.push(word.slice(0, word.indexOf('=')));
          continue;
        }
        if (word === 'esac') {
          if (arms.length === 0) fail('"esac" outside a case');
          arms.pop();
        }
        current = { word, args: [] };
        commands.push(current);
        expect = LEADS_COMMAND.has(word);
        if (expect) current = null;
        continue;
      }
      if (current === null) fail(`the word ${word} follows a subshell`);
      current.args.push(word);
      if (current.word === 'case' && word === 'in') {
        arms.push('pattern');
        current = null;
        expect = true;
      }
    }
  }

  parseList(false);
  return { commands, assignments, redirects, functions, heredocs };
}

// A command as one line of text: its word and its raw arguments.
export function commandText(command) {
  return [command.word, ...command.args].join(' ');
}
