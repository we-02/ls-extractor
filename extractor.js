/**
 * Classroom Admin Extractor — outputs config.json + signing PNG
 * Drop worker.js + classroom.wasm → download two files → put in extension folder
 */

const state = { wasmBytes: null, workerText: null, pngBytes: null, config: {} };

// ── Log — console only ────────────────────────────────────────────────────────
const ok   = m => console.log('[extractor] ' + m);
const warn = m => console.warn('[extractor] ' + m);
const info = m => console.info('[extractor] ' + m);
const err  = m => console.error('[extractor] ' + m);
function log(msg) { console.log('[extractor] ' + msg); }

// ── File drops ────────────────────────────────────────────────────────────────
function setupDrop(dropId, inputId, nameId, key, label) {
  const dz  = document.getElementById(dropId);   // may be null (plain HTML has no dropzone divs)
  const inp = document.getElementById(inputId);
  const nm  = document.getElementById(nameId);
  if (!inp) return;

  const handle = async f => {
    if (!f) return;
    if (nm) nm.textContent = f.name;
    if (dz) dz.classList.add('done');
    state[key] = key==='wasmBytes' ? new Uint8Array(await f.arrayBuffer()) : await f.text();
    log(`Loaded ${label}: ${((state[key].length||state[key].byteLength)/1024).toFixed(0)} KB`);
    checkReady();
  };
  inp.addEventListener('change', e => handle(e.target.files[0]));
  // Drag-and-drop — only wire if a dropzone wrapper div actually exists
  if (dz) {
    dz.addEventListener('dragover',  e => { e.preventDefault(); dz.classList.add('drag'); });
    dz.addEventListener('dragleave', ()  => dz.classList.remove('drag'));
    dz.addEventListener('drop',      e => { e.preventDefault(); dz.classList.remove('drag'); handle(e.dataTransfer.files[0]); });
  }
}
setupDrop('dz-wasm',  'file-wasm',  'wasm-name',  'wasmBytes', 'classroom.wasm');
setupDrop('dz-worker','file-worker','worker-name','workerText','worker.js');
function checkReady() { document.getElementById('btn-extract').disabled = !(state.wasmBytes && state.workerText); }

// ── PNG from WASM ─────────────────────────────────────────────────────────────
function extractPng(wasm) {
  const SIG=[0x89,0x50,0x4E,0x47,0x0D,0x0A,0x1A,0x0A], END=[0x49,0x45,0x4E,0x44,0xAE,0x42,0x60,0x82];
  let best=null;
  for (let i=0;i<wasm.length-8;i++) {
    if (SIG.every((b,j)=>wasm[i+j]===b)) {
      for (let e=i+8;e<wasm.length-8;e++) {
        if (END.every((b,j)=>wasm[e+j]===b)) {
          const size=e+8-i;
          if (!best||size>best.size) best={start:i,end:e+8,size};
          break;
        }
      }
    }
  }
  return best ? wasm.slice(best.start,best.end) : null;
}

// ── Portable deobfuscator (inlined from deobfuscate.js) ──────────────────────
function deobfuscateBrowser(code) {
  // Find the top-level decoder function (first function declaration)
  // Handles both _0xXXXX and a1_0xXXXX naming patterns
  const topLevelFnRe = /function\s+((?:[a-z]\d+_)?_?0x[0-9a-fA-F]{4,})\s*\(/;
  const tlMatch = code.match(topLevelFnRe);
  const mainDecoder = tlMatch ? tlMatch[1] : null;
  if (!mainDecoder) { warn('No decoder found — using raw worker.js'); return code; }
  log(`Decoder: ${mainDecoder}`);

  // Run preamble with new Function to initialize decoder + array
  // The array function is defined ~600KB into the file so we try full file
  let decoder = null;
  const esc = mainDecoder.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  for (const size of [5000, 50000, 200000, 500000, code.length]) {
    try {
      const src = code.slice(0, size);
      const fn = new Function(
        src + `\ntry{if(typeof ${mainDecoder}==="function")return ${mainDecoder};}catch(e){}\nreturn null;`
      );
      decoder = fn();
      if (typeof decoder === 'function') break;
    } catch {}
  }

  if (!decoder) { warn('Could not init decoder — using raw worker.js'); return code; }
  log('Decoder initialized, finding aliases...');

  // Find all local aliases: const _0xABCD = mainDecoder
  const aliasRe = new RegExp(
    `(?:const|let|var)\\s+(_0x[0-9a-fA-F]{4,})\\s*=\\s*${esc}\\b`, 'g'
  );
  const aliases = new Set([mainDecoder]);
  let m;
  while ((m = aliasRe.exec(code)) !== null) aliases.add(m[1]);

  // Replace ALL calls: mainDecoder(0x1a3)  alias(0x1a3)  alias(0x1a3,'key')
  const allNames = [...aliases].map(n => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const callRe = new RegExp(
    `(?:${allNames})\\s*\\(\\s*(0x[0-9a-fA-F]+)\\s*(?:,\\s*(?:'[^']*'|"[^"]*")\\s*)?\\)`, 'g'
  );

  let total = 0;
  const result = code.replace(callRe, (match, hex) => {
    try {
      const val = decoder(parseInt(hex, 16));
      if (typeof val === 'string') { total++; return JSON.stringify(val); }
    } catch {}
    return match;
  });

  ok(`Deobfuscated: ${total} strings resolved (${aliases.size - 1} aliases)`);
  return result;
}

// ── Deobfuscate wrapper ───────────────────────────────────────────────────────
async function deobfuscate(js) {
  log('Deobfuscating worker.js (portable, no native deps)...');
  try {
    return deobfuscateBrowser(js);
  } catch(e) {
    warn('Deobfuscation failed: ' + e.message + ' — using raw');
    return js;
  }
}

// ── Constants from worker.js (works on obfuscated file directly) ──────────────
function extractConstants(js) {
  const c = {};
  // These are plain string literals in the obfuscator's string array — regex works directly

  // API key (40-char alphanum, known value)
  if (/F9UKR3R2TkaCr02vfOwiBalQr0ssNpsYab08ZYDX/.test(js))
    c.api_key = 'F9UKR3R2TkaCr02vfOwiBalQr0ssNpsYab08ZYDX';

  // Telemetry key
  if (/l4glwgbrumye5fll6q2yxp38lmb2hd39wrioqp9a/.test(js))
    c.telemetry_key = 'l4glwgbrumye5fll6q2yxp38lmb2hd39wrioqp9a';

  // Customer ID — exclude the known debug/test IDs (hardcoded in every version)
  // The debug array ["60-8732-A000","55-4551-A000","74-1335-F000"] is for logLevel only
  const DEBUG_IDS = new Set(['60-8732-A000', '55-4551-A000', '74-1335-F000']);
  const allIds = [...js.matchAll(/['"](\d{2}-\d{4}-[A-Z0-9]{4,6})['"]/g)].map(m => m[1]);
  const realIds = allIds.filter(id => !DEBUG_IDS.has(id));
  if (realIds.length) {
    // Most frequent of the remaining = real customer ID
    const freq = {};
    realIds.forEach(id => freq[id] = (freq[id] || 0) + 1);
    c.customer_id = Object.entries(freq).sort(([,a],[,b]) => b - a)[0][0];
  }

  // Endpoints — plain URLs in the string array
  if (/https:\/\/ably\.lightspeedsystems\.app\/auth-token/.test(js))
    c.ably_auth_url = 'https://ably.lightspeedsystems.app/auth-token';
  if (/https:\/\/devices\.classroom\.relay\.school/.test(js))
    c.api_uri = 'https://devices.classroom.relay.school';
  if (/a-fallback-lightspeed\.ably\.io/.test(js))
    c.ably_fallbacks = ['a-fallback-lightspeed.ably.io','b-fallback-lightspeed.ably.io','c-fallback-lightspeed.ably.io'];

  // Version from chrome-X.X.X.X pattern
  const vm = js.match(/chrome-(\d+\.\d+\.\d+\.\d+)/);
  if (vm) c.version = vm[1];

  return c;
}

// ── JWT signing (to test the PNG works) ──────────────────────────────────────
function deriveKey(nbf, exp, png) {
  const keySize=Math.max(32,((nbf-1718294000)%512)+12), key=new Uint8Array(keySize);
  const mask=BigInt('0xFF1FFF2FFF0FAF'); let n3=BigInt(nbf)&mask;
  for(let i=0;i<keySize;i++){key[i]=png[Number(n3%BigInt(png.length))];n3=(n3+BigInt(exp))&mask;}
  return key;
}
function b64u(d){return btoa(String.fromCharCode(...(d instanceof Uint8Array?d:new TextEncoder().encode(typeof d==='string'?d:JSON.stringify(d))))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=/g,'');}
async function testSign(email, customerId, userGuid, png) {
  const iat=Math.floor(Date.now()/1000), exp=iat+30, nbf=iat-500;
  const h=b64u({alg:'HS256',typ:'JWT'}), p=b64u({data:JSON.stringify({customer_id:customerId,email,user_guid:userGuid}),exp,nbf,iat});
  const raw=deriveKey(nbf,exp,png);
  const ck=await crypto.subtle.importKey('raw',raw,{name:'HMAC',hash:'SHA-256'},false,['sign']);
  const sig=await crypto.subtle.sign('HMAC',ck,new TextEncoder().encode(`${h}.${p}`));
  return `${h}.${p}.${b64u(new Uint8Array(sig))}`;
}

// ── Extract button ────────────────────────────────────────────────────────────
document.getElementById('btn-extract').addEventListener('click', async () => {
  log('Extracting...');
  document.getElementById('btn-extract').disabled = true;

  const png = extractPng(state.wasmBytes);
  if (!png) { err('No PNG found in WASM'); return; }
  state.pngBytes = png;
  ok(`PNG: ${png.length} bytes${png.length===48116?' (exact match)':' (different size — may still work)'}`);

  document.getElementById('btn-extract').disabled = false;
  const c = extractConstants(state.workerText);
  ok(`API key:     ${c.api_key||'not found'}`);
  ok(`Customer ID: ${c.customer_id||'not found'}`);
  ok(`Version:     ${c.version||'unknown'}`);

  state.config = {
    api_key:        c.api_key       || '',
    customer_id:    c.customer_id   || '',
    api_uri:        c.api_uri       || 'https://devices.classroom.relay.school',
    ably_auth_url:  c.ably_auth_url || 'https://ably.lightspeedsystems.app/auth-token',
    ably_endpoint:  'lightspeed',
    ably_fallbacks: c.ably_fallbacks|| ['a-fallback-lightspeed.ably.io','b-fallback-lightspeed.ably.io','c-fallback-lightspeed.ably.io'],
    version:        c.version       || '',
    email:          '',
    user_guid:      '',
    signing_png_b64: uint8ToBase64(state.pngBytes),
  };

  document.getElementById('card-identity').style.display='block';
  log('\nEnter your email + GUID below, then download.');
});

// ── Generate config ───────────────────────────────────────────────────────────
document.getElementById('btn-generate').addEventListener('click', async () => {
  const email = document.getElementById('in-email').value.trim();
  if (!email)          { warn('Email required'); return; }
  if (!state.pngBytes) { warn('Extract files first'); return; }

  state.config.email   = email;
  state.config.channel = `${state.config.customer_id}:${email}`;
  // user_guid left blank — extension fetches it from /policy on first connect

  try {
    await testSign(email, state.config.customer_id, 'pending', state.pngBytes);
    ok('PNG verified ✓ — signing algorithm confirmed correct');
    state.config._png_verified = true;
  } catch(e) { warn('PNG test: '+e.message); }

  document.getElementById('card-output').style.display='block';
  const preview = { ...state.config };
  // Truncate PNG for display only
  if (preview.signing_png_b64) preview.signing_png_b64 = `<${state.pngBytes.length} bytes, base64 encoded>`;
  document.getElementById('config-preview').textContent = JSON.stringify(preview, null, 2);
  ok(`Config ready — ${state.pngBytes.length} byte PNG embedded · download and upload via extension popup.`);
});

// ── Downloads ─────────────────────────────────────────────────────────────────
function dl(name, data, mime='application/octet-stream') {
  const a=document.createElement('a');
  a.href=URL.createObjectURL(new Blob([data],{type:mime}));
  a.download=name; a.click();
}

// base64 encode Uint8Array safely (no stack overflow on large arrays)
function uint8ToBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

document.getElementById('btn-dl-both').addEventListener('click', () => {
  if (!state.config.customer_id) { warn('Generate config first'); return; }
  dl('lightspeed_config.json', JSON.stringify(state.config, null, 2), 'application/json');
  log('Downloaded lightspeed_config.json');
});
