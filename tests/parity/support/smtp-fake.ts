// Minimal SMTP sink for the parity suite. Started by scripts/parity/run.sh as
// its own process (so every test worker sees the same mailbox):
//
//   bun tests/parity/support/smtp-fake.ts
//
//   PARITY_SMTP_PORT      SMTP listener, plain text, no TLS, no AUTH (2525)
//   PARITY_SMTP_API_PORT  HTTP API for tests (2526):
//                           GET    /messages            all captured messages
//                           GET    /messages?to=<addr>  messages with <addr> among RCPT TO
//                           DELETE /messages            forget everything
//
// It speaks just enough ESMTP for nodemailer and Go's net/smtp: EHLO/HELO,
// MAIL, RCPT, DATA, RSET, NOOP, QUIT. STARTTLS and AUTH are not advertised, so
// clients configured with SMTP_SECURE=false send in plain text.

export interface CapturedMail {
  /** 1-based arrival order. */
  seq: number;
  receivedAt: string;
  envelope: { from: string; to: string[] };
  /** Top-level message headers, lower-case names, unfolded, RFC 2047-decoded. */
  headers: Record<string, string>;
  subject: string;
  /** Decoded text/plain part ('' if none), line endings normalised to \n. */
  text: string;
  /** Decoded text/html part ('' if none), line endings normalised to \n. */
  html: string;
  /** Raw DATA payload (dot-unstuffed, CRLF line endings). */
  raw: string;
}

// ---- MIME decoding ---------------------------------------------------------

function decodeQP(s: string): Uint8Array {
  const soft = s.replace(/=\r?\n/g, '');
  const out: number[] = [];
  for (let i = 0; i < soft.length; i++) {
    const c = soft[i];
    if (c === '=' && /^[0-9A-Fa-f]{2}$/.test(soft.slice(i + 1, i + 3))) {
      out.push(parseInt(soft.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      for (const b of new TextEncoder().encode(c)) out.push(b);
    }
  }
  return new Uint8Array(out);
}

function decodeBody(body: string, encoding: string, charset: string): string {
  const enc = encoding.toLowerCase();
  let bytes: Uint8Array;
  if (enc === 'quoted-printable') bytes = decodeQP(body);
  else if (enc === 'base64') bytes = Uint8Array.from(Buffer.from(body.replace(/\s+/g, ''), 'base64'));
  else bytes = new TextEncoder().encode(body);
  try {
    return new TextDecoder(charset || 'utf-8').decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}

/** Decode RFC 2047 encoded-words (=?charset?Q|B?...?=). */
function decodeWords(value: string): string {
  return value
    .replace(/\?=\s+=\?/g, '?==?')
    .replace(/=\?([^?]+)\?([QqBb])\?([^?]*)\?=/g, (_m, charset: string, kind: string, text: string) => {
      if (kind.toUpperCase() === 'B') return decodeBody(text, 'base64', charset);
      return decodeBody(text.replace(/_/g, ' '), 'quoted-printable', charset);
    });
}

function splitHeaders(part: string): { headers: Record<string, string>; body: string } {
  const sep = part.indexOf('\r\n\r\n');
  const head = sep === -1 ? part : part.slice(0, sep);
  const body = sep === -1 ? '' : part.slice(sep + 4);
  const headers: Record<string, string> = {};
  const unfolded = head.replace(/\r\n[ \t]+/g, ' ');
  for (const line of unfolded.split('\r\n')) {
    const i = line.indexOf(':');
    if (i <= 0) continue;
    const k = line.slice(0, i).trim().toLowerCase();
    headers[k] = decodeWords(line.slice(i + 1).trim());
  }
  return { headers, body };
}

function param(header: string, name: string): string {
  const m = header.match(new RegExp(`${name}\\s*=\\s*("([^"]*)"|[^;\\s]+)`, 'i'));
  return m ? (m[2] ?? m[1]) : '';
}

function collectParts(part: string, out: { text: string; html: string }): void {
  const { headers, body } = splitHeaders(part);
  const ct = headers['content-type'] ?? 'text/plain';
  const type = ct.split(';')[0].trim().toLowerCase();
  if (type.startsWith('multipart/')) {
    const boundary = param(ct, 'boundary');
    if (!boundary) return;
    // RFC 2046: the CRLF before each delimiter belongs to the delimiter, not
    // to the preceding part. Prefix one so a delimiter at the very start of
    // the body matches too.
    const pieces = `\r\n${body}`.split(`\r\n--${boundary}`);
    for (const piece of pieces.slice(1)) {
      if (piece.startsWith('--')) break;
      collectParts(piece.replace(/^[ \t]*\r\n/, ''), out);
    }
    return;
  }
  // Line endings normalised to \n so the content does not depend on the
  // transfer encoding (quoted-printable keeps wire CRLFs, base64 may not).
  const decoded = decodeBody(body, headers['content-transfer-encoding'] ?? '7bit', param(ct, 'charset'))
    .replace(/\r\n/g, '\n');
  if (type === 'text/plain' && !out.text) out.text = decoded;
  else if (type === 'text/html' && !out.html) out.html = decoded;
}

export function parseMessage(raw: string, envelope: { from: string; to: string[] }, seq: number): CapturedMail {
  const { headers } = splitHeaders(raw);
  const parts = { text: '', html: '' };
  collectParts(raw, parts);
  return {
    seq,
    receivedAt: new Date().toISOString(),
    envelope,
    headers,
    subject: headers['subject'] ?? '',
    text: parts.text,
    html: parts.html,
    raw,
  };
}

// ---- server ----------------------------------------------------------------

function addr(arg: string): string {
  const m = arg.match(/<([^>]*)>/);
  return (m ? m[1] : arg.split(/\s+/)[0]).trim().toLowerCase();
}

if (import.meta.main) {
  const smtpPort = Number(process.env.PARITY_SMTP_PORT ?? 2525);
  const apiPort = Number(process.env.PARITY_SMTP_API_PORT ?? 2526);
  const messages: CapturedMail[] = [];
  let seq = 0;

  interface Session {
    buf: string;
    inData: boolean;
    data: string[];
    from: string;
    to: string[];
    decoder: TextDecoder;
  }

  Bun.listen<Session>({
    hostname: '127.0.0.1',
    port: smtpPort,
    socket: {
      open(s) {
        s.data = { buf: '', inData: false, data: [], from: '', to: [], decoder: new TextDecoder() };
        s.write('220 parity-smtp ESMTP ready\r\n');
      },
      data(s, chunk) {
        const st = s.data;
        st.buf += st.decoder.decode(chunk, { stream: true });
        let nl: number;
        while ((nl = st.buf.indexOf('\r\n')) !== -1) {
          const line = st.buf.slice(0, nl);
          st.buf = st.buf.slice(nl + 2);
          if (st.inData) {
            if (line === '.') {
              const raw = st.data.join('\r\n') + '\r\n';
              const mail = parseMessage(raw, { from: st.from, to: st.to }, ++seq);
              messages.push(mail);
              console.log(`[smtp-fake] #${mail.seq} to=${mail.envelope.to.join(',')} subject=${JSON.stringify(mail.subject)}`);
              st.inData = false;
              st.data = [];
              st.from = '';
              st.to = [];
              s.write(`250 2.0.0 Ok: queued as ${mail.seq}\r\n`);
            } else {
              st.data.push(line.startsWith('..') ? line.slice(1) : line);
            }
            continue;
          }
          const [verb, ...rest] = line.split(' ');
          const arg = rest.join(' ');
          switch (verb.toUpperCase()) {
            case 'EHLO':
              s.write('250-parity-smtp\r\n250-8BITMIME\r\n250-SMTPUTF8\r\n250 SIZE 10485760\r\n');
              break;
            case 'HELO':
              s.write('250 parity-smtp\r\n');
              break;
            case 'MAIL':
              st.from = addr(arg.replace(/^FROM:/i, ''));
              st.to = [];
              s.write('250 2.1.0 Ok\r\n');
              break;
            case 'RCPT':
              st.to.push(addr(arg.replace(/^TO:/i, '')));
              s.write('250 2.1.5 Ok\r\n');
              break;
            case 'DATA':
              st.inData = true;
              st.data = [];
              s.write('354 End data with <CR><LF>.<CR><LF>\r\n');
              break;
            case 'RSET':
              st.from = '';
              st.to = [];
              s.write('250 2.0.0 Ok\r\n');
              break;
            case 'NOOP':
              s.write('250 2.0.0 Ok\r\n');
              break;
            case 'QUIT':
              s.write('221 2.0.0 Bye\r\n');
              s.end();
              return;
            default:
              s.write('502 5.5.2 Command not implemented\r\n');
          }
        }
      },
    },
  });

  Bun.serve({
    hostname: '127.0.0.1',
    port: apiPort,
    fetch(req) {
      const url = new URL(req.url);
      if (url.pathname !== '/messages') return new Response('not found', { status: 404 });
      if (req.method === 'DELETE') {
        messages.length = 0;
        return Response.json({ ok: true });
      }
      const to = url.searchParams.get('to')?.toLowerCase();
      return Response.json(to ? messages.filter((m) => m.envelope.to.includes(to)) : messages);
    },
  });

  console.log(`[smtp-fake] SMTP on 127.0.0.1:${smtpPort}, API on http://127.0.0.1:${apiPort}/messages`);
}
