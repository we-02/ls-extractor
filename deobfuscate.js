/**
 * Portable obfuscator.io string-array deobfuscator
 * Uses Node built-in `vm` only — no native deps, no isolated-vm.
 *
 * Key insight for Lightspeed worker.js:
 *   - Top-level decoder:  a1_0x46b3(hex)
 *   - Array:              a1_0x5977 = [...]
 *   - Local aliases:      const _0x5ab3b4 = a1_0x46b3  (inside closures)
 *   We replace BOTH the direct calls and the local alias calls.
 */
'use strict';

function deobfuscate(code) {
  const vm = require('vm');

  // Find top-level decoder: the FIRST function declaration in the file
  // Handles both _0xXXXX and a1_0xXXXX naming (Lightspeed uses a1_)
  const topLevelFnRe = /function\s+((?:[a-z]\d+_)?_?0x[0-9a-fA-F]{4,})\s*\(/;
  const tlMatch = code.match(topLevelFnRe);
  const mainDecoder = tlMatch ? tlMatch[1] : null;

  if (!mainDecoder) {
    console.error('[deobfuscate] No top-level decoder found');
    return code;
  }
  console.error('[deobfuscate] Main decoder:', mainDecoder);

  // ── 2. Run preamble in sandbox to initialize decoder + array ───────────────
  const sandbox = {};
  vm.createContext(sandbox);

  let initialized = false;
  // The array function (a1_0x5977) is near the end of the file — need to run most of it
  // Run the full file but catch any errors from the main IIFE executing extension code
  try {
    vm.runInContext(code, sandbox, { timeout: 10000 });
  } catch {}  // ignore errors from the main app code running in sandbox
  if (typeof sandbox[mainDecoder] === 'function') {
    initialized = true;
  } else {
    // Try progressively larger chunks until decoder is ready
    for (const size of [100000, 300000, 500000, code.length]) {
      try { vm.runInContext(code.slice(0, size), sandbox, { timeout: 5000 }); } catch {}
      if (typeof sandbox[mainDecoder] === 'function') { initialized = true; break; }
    }
  }

  if (!initialized) {
    console.error('[deobfuscate] Failed to init decoder in sandbox');
    return code;
  }

  const decoder = sandbox[mainDecoder];
  console.error('[deobfuscate] Decoder ready, sample:', decoder(0x16c));

  // ── 3. Find all local aliases: const _0xABCD = mainDecoder ────────────────
  const aliasRe = new RegExp(
    `(?:const|let|var)\\s+(_0x[0-9a-fA-F]{4,})\\s*=\\s*${mainDecoder.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}\\b`,
    'g'
  );
  const aliases = new Set([mainDecoder]);
  let am;
  while ((am = aliasRe.exec(code)) !== null) aliases.add(am[1]);
  console.error('[deobfuscate] Aliases found:', aliases.size - 1);

  // ── 4. Replace ALL calls (main + aliases) ──────────────────────────────────
  const allNames = [...aliases].map(n => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const callRe = new RegExp(
    `(?:${allNames})\\s*\\(\\s*(0x[0-9a-fA-F]+)\\s*(?:,\\s*(?:'[^']*'|"[^"]*")\\s*)?\\)`,
    'g'
  );

  let total = 0;
  const result = code.replace(callRe, (match, hex) => {
    try {
      const val = decoder(parseInt(hex, 16));
      if (typeof val === 'string') { total++; return JSON.stringify(val); }
    } catch {}
    return match;
  });

  console.error(`[deobfuscate] Resolved ${total} string references`);
  return result;
}

// ── Browser version ───────────────────────────────────────────────────────────
function deobfuscateBrowser(code) {
  const topLevelFnRe = /function\s+((?:[a-z]\d+_)?_?0x[0-9a-fA-F]{4,})\s*\(/;
  const tlMatch = code.match(topLevelFnRe);
  const mainDecoder = tlMatch ? tlMatch[1] : null;
  if (!mainDecoder) return code;

  // Run preamble with Function to initialize decoder
  // a1_0x5977 (array) is defined ~600KB into the file so try full file
  let decoder = null;
  const esc2 = mainDecoder.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  for (const size of [5000, 50000, 200000, 500000, code.length]) {
    try {
      const fn = new Function(
        `'use strict';var __out=null;` +
        `try{${code.slice(0,size)}}catch(e){}` +
        `try{if(typeof ${mainDecoder}==="function")__out=${mainDecoder};}catch(e){}` +
        `return __out;`
      );
      decoder = fn();
      if (typeof decoder === 'function') break;
    } catch {}
  }
  if (!decoder) return code;

  // Find aliases
  const aliasRe = new RegExp(
    `(?:const|let|var)\\s+(_0x[0-9a-fA-F]{4,})\\s*=\\s*${mainDecoder.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}\\b`, 'g'
  );
  const aliases = new Set([mainDecoder]);
  let m;
  while ((m = aliasRe.exec(code)) !== null) aliases.add(m[1]);

  const allNames = [...aliases].map(n=>n.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('|');
  const callRe = new RegExp(`(?:${allNames})\\s*\\(\\s*(0x[0-9a-fA-F]+)\\s*(?:,\\s*(?:'[^']*'|"[^"]*")\\s*)?\\)`,'g');

  let total = 0;
  const result = code.replace(callRe, (match, hex) => {
    try {
      const val = decoder(parseInt(hex, 16));
      if (typeof val === 'string') { total++; return JSON.stringify(val); }
    } catch {}
    return match;
  });
  console.log(`[deobfuscate] ${total} strings resolved`);
  return result;
}

// ── CLI ───────────────────────────────────────────────────────────────────────
if (require.main === module) {
  const fs = require('fs');
  const [,, inFile, outFile] = process.argv;
  if (!inFile) { console.error('Usage: node deobfuscate.js input.js [output.js]'); process.exit(1); }
  const code  = fs.readFileSync(inFile, 'utf-8');
  const clean = deobfuscate(code);
  if (outFile) fs.writeFileSync(outFile, clean, 'utf-8');
  else process.stdout.write(clean);
}

module.exports = { deobfuscate, deobfuscateBrowser };
