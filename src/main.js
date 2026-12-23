//#region Errors
window.onerror = function (message, source, line, column, error) {
  let msg = message;

  if (error && error.stack) {
    msg += `\n${error.stack}`;
  } else {
    msg += `\n@${source}:${line}:${column}`;
  }

  logger.error(msg);
  return true;
};

window.onunhandledrejection = function (event) {
  const err = event.reason;

  let msg = err && err.message ? err.message : String(err);

  if (err && err.stack) {
    msg += `\n${err.stack}`;
  }

  logger.error(msg);
};
//#endregion

//#region Loader
const LOAD_TIMEOUT_MS = 15000;
const CACHE_TAG = String(Date.now());

// Base URL for the rest of the src/ chain. Derived from where main.js itself
// was loaded from, so if index.html fell back to the GitHub Pages copy of
// main.js, its dependencies are pulled from the same origin rather than from
// the (possibly broken) host the page is served on.
const CHAIN_BASE = (function () {
  const self = document.currentScript && document.currentScript.src;
  // Strip the trailing "src/main.js" (and any query string) to get the root
  // that contains the src/ directory.
  const m = self && self.match(/^(.*\/)src\/main\.js(?:\?.*)?$/);
  return m ? m[1] : '';
})();

function load_script(src) {
  if (CHAIN_BASE && src.indexOf('://') === -1) {
    src = CHAIN_BASE + src;
  }
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`Timeout loading script: ${src}`));
    }, LOAD_TIMEOUT_MS);

    function cleanup() {
      clearTimeout(timer);
      script.onload = null;
      script.onerror = null;
      script.remove();
    }

    script.src = src.includes('?') ? src : `${src}?v=${CACHE_TAG}`;
    script.onload = () => {
      cleanup();
      resolve();
    };
    script.onerror = () => {
      cleanup();
      reject(new Error(`Failed to load script: ${src}`));
    };

    document.head.appendChild(script);
  });
}
//#endregion

//#region Bootstrap
async function main() {
  await load_script('src/core.js');
  logger.init();

  version.init();

  await load_script('src/firmware/supported.js');

  if (version.console !== 5) throw new Error(`Unsupported console ${version.console}`);

  // Autodetect firmware, show it under the brand, and gate on the supported list.
  const fw_supported =
    typeof SUPPORTED_FIRMWARES !== 'undefined' && SUPPORTED_FIRMWARES.indexOf(FW_VERSION) !== -1;
  show_firmware(FW_VERSION, fw_supported);

  if (!fw_supported) {
    const list =
      typeof SUPPORTED_FIRMWARES !== 'undefined' ? SUPPORTED_FIRMWARES.join(', ') : '(none)';
    logger.info(`Firmware ${FW_VERSION} is not supported by ElNino.`);
    logger.info(`Supported firmwares: ${list}.`);
    set_status('Unsupported firmware');
    return;
  }

  logger.info(`Detected PS5 firmware ${FW_VERSION} — supported.`);

  await load_script(`src/firmware/offsets/${FW_VERSION}.js`);
  if (typeof OFFSETS === 'undefined' || OFFSETS.firmware !== FW_VERSION) {
    throw new Error(`Offsets do not match firmware ${FW_VERSION}`);
  }
  if (OFFSETS.calibrated === false) {
    logger.info(`offsets: placeholder values for ${FW_VERSION}`);
  }
  await load_script(`src/firmware/calibration/${FW_VERSION}.js`);
  if (typeof GEOMETRY === 'undefined' || GEOMETRY.firmware !== FW_VERSION) {
    throw new Error(`Calibration does not match firmware ${FW_VERSION}`);
  }
  if (!GEOMETRY.calibrated) {
    logger.info(`geometry: placeholder values for ${FW_VERSION}`);
  }
  await load_script('src/firmware/impl.js');
  await load_script('src/webkit/arw.js');
  const bootScript = /(?:\?|&)(?:full|debug|slow)=1\b/.test(window.location.search)
 ? 'src/native/boot.original.js'
 : 'src/native/boot.fast.js';
 await load_script(bootScript);
  await load_script('src/native/rop.js');
  await load_script('src/native/call.js');
  await load_script('src/native/arena.js');
  await load_script('src/userland.js');
  await load_script('src/webkit/fontranges-entry.js');

  const result = await fontranges_main();

  if (!result.ok) {
    logger.error(`verdict: ${result.verdict}`);
    return;
  }

  show_success();
  logger.info(`pid = ${result.verdict}`);
  // show_payload_manager_button();
  add_payload_button("Payload Manager", "https://github.com/itsPLK/ps5-payload-manager/releases/download/v0.6.6/pldmgr_v0.6.6.elf");
  add_payload_button("nexHen", "https://github.com/ItsJokerZz/nexHEN/releases/latest/download/nexHEN-PS5.elf");
}
//#endregion

function add_payload_button(name, url) {
  const container = document.getElementById("post-jailbreak");
  const btn = document.createElement("payload-button-" + name);
  
  btn.type = "button";
  btn.textContent = name;
  ELFLDR_PAYLOAD_URI = 
    'http://127.0.0.1:9021/?uri=' + encodeURIComponent(url) + '&t=' + Date.now();
  btn.href = ELFLDR_PAYLOAD_URI

  btn.addEventListener("click", (ev) => {
    LoadPayload(ev, btn, name, ELFLDR_PAYLOAD_URI);
  });
  container.appendChild(btn);
}

async function LoadPayload(ev, btn, name, payload_uri) {
  try {
    if (ev) ev.preventDefault();
  } catch (ignore) {}
  //const btn = document.getElementById("payload-button-" + name);
  if (btn) btn.textContent = 'Starting ' + name + '\u2026';

  // 1) Direct fetch to the loopback loader. elfldr answers 200 with ACAO: *.
  let sent = false;
  let timedOut = false;
  try {
    const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctl ? setTimeout(() => { timedOut = true; ctl.abort(); }, 2500) : 0;
    const r = await fetch(payload_uri, {
      method: 'GET',
      mode: 'cors',
      signal: ctl ? ctl.signal : undefined,
    });
    if (timer) clearTimeout(timer);
    sent = r.ok;
  } catch (ignore_fetch) {
    sent = timedOut; // request was delivered; only the response wait timed out
  }
  if (sent) {
    //if (note) note.textContent = 'Payload Manager is starting\u2026 open http://127.0.0.1:8084/ in a moment.';
    if (btn) btn.textContent = name;
    return;
  }

  // 2) Mixed content / fetch blocked: open or navigate to the same loader URL.
  //    The click is a user gesture, so window.open is normally allowed; if it
  //    is blocked we navigate this tab instead.
  let opened = null;
  try {
    opened = window.open(payload_uri, '_blank');
  } catch (ignore_open) {}
  if (!opened) {
    location.href = payload_uri;
    return;
  }
  //if (note) note.textContent = 'Payload Manager is starting\u2026 open http://127.0.0.1:8084/ in a moment.';
  if (btn) btn.textContent = name;
}

//#region Payload Manager
// On the PS5, 127.0.0.1 is the console itself: the bundled elfldr listens on
// port 9021 and accepts /?uri=<encoded url>, downloads that ELF and runs it.
// https://github.com/itsPLK/ps5-payload-manager/releases/download/v0.6.6/pldmgr_v0.6.6.elf
// https://github.com/ItsJokerZz/nexHEN/releases/latest/download/nexHEN-PS5.elf
const PAYLOAD_MANAGER_URL =
  (typeof window !== 'undefined' && window.PAYLOAD_MANAGER_URL) ||
  'https://github.com/ItsJokerZz/nexHEN/releases/latest/download/nexHEN-PS5.elf';
const ELFLDR_PAYLOAD_URI =
  'http://127.0.0.1:9021/?uri=' + encodeURIComponent(PAYLOAD_MANAGER_URL) + '&t=' + Date.now();

function show_payload_manager_button() {
  try {
    const panel = document.getElementById('post-jailbreak');
    const btn = document.getElementById('open-pldmgr');
    const note = document.getElementById('post-note');
    if (btn) {
      btn.href = ELFLDR_PAYLOAD_URI;
      btn.addEventListener('click', load_payload_manager);
    }
    if (note) note.textContent = 'Jailbreak complete \u2014 load Payload Manager to manage your payloads.';
    if (panel) panel.hidden = false;
  } catch (ignore) {}
}

async function load_payload_manager(ev) {
  try {
    if (ev) ev.preventDefault();
  } catch (ignore) {}
  const btn = document.getElementById('open-pldmgr');
  const note = document.getElementById('post-note');
  if (btn) btn.textContent = 'Starting Payload Manager\u2026';

  // 1) Direct fetch to the loopback loader. elfldr answers 200 with ACAO: *.
  let sent = false;
  let timedOut = false;
  try {
    const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctl ? setTimeout(() => { timedOut = true; ctl.abort(); }, 2500) : 0;
    const r = await fetch(ELFLDR_PAYLOAD_URI, {
      method: 'GET',
      mode: 'cors',
      signal: ctl ? ctl.signal : undefined,
    });
    if (timer) clearTimeout(timer);
    sent = r.ok;
  } catch (ignore_fetch) {
    sent = timedOut; // request was delivered; only the response wait timed out
  }
  if (sent) {
    if (note) note.textContent = 'Payload Manager is starting\u2026 open http://127.0.0.1:8084/ in a moment.';
    if (btn) btn.textContent = 'Load Package Manager';
    return;
  }

  // 2) Mixed content / fetch blocked: open or navigate to the same loader URL.
  //    The click is a user gesture, so window.open is normally allowed; if it
  //    is blocked we navigate this tab instead.
  let opened = null;
  try {
    opened = window.open(ELFLDR_PAYLOAD_URI, '_blank');
  } catch (ignore_open) {}
  if (!opened) {
    location.href = ELFLDR_PAYLOAD_URI;
    return;
  }
  if (note) note.textContent = 'Payload Manager is starting\u2026 open http://127.0.0.1:8084/ in a moment.';
  if (btn) btn.textContent = 'Load Package Manager';
}
//#endregion

//#region Firmware UI
// Shows the autodetected firmware under the brand line and colours it by support.
function show_firmware(fw, supported) {
  try {
    const el = document.getElementById('fw-detect');
    if (!el) return;
    el.textContent = `PS5 firmware ${fw} — ${supported ? 'supported' : 'not supported'}`;
    el.classList.remove('fw-ok', 'fw-bad');
    el.classList.add(supported ? 'fw-ok' : 'fw-bad');
    el.hidden = false;
  } catch (ignore) {}
}

// Updates the console status pill (e.g. "Ready" -> "Unsupported firmware").
function set_status(text) {
  try {
    const t = document.getElementById('status-text');
    if (t) t.textContent = text;
  } catch (ignore) {}
}

// Shown once when the chain succeeds: a success banner at the bottom (the green
// twin of the red restart banner) telling the user the jailbreak is done.
function show_success() {
  try {
    const el = document.getElementById('success-banner');
    if (el) {
      el.innerHTML =
        '\uD83C\uDFC4 <strong>Jailbreak complete!</strong> ElNino rode the wave all the way in &mdash; your PS5 is yours now. Go have some fun. \uD83E\uDD19';
      el.hidden = false;
    }
    set_status('Jailbroken');
  } catch (ignore) {}
}
//#endregion

main().catch((error) => logger.error((error && error.stack) || error));
