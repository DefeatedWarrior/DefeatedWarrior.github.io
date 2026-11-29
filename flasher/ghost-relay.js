/*
 * Ghost Relay on the flasher page (flasher.html, the "Ghost Relay" project).
 *
 * Install: initInstall() from flasher.js, fed by flasher/ghost-relay/
 * boards.json (the "Ghost Relay firmware" workflow writes it from the newest
 * release of DefeatedWarrior/ghost-relay).
 *
 * Set up over USB: the firmware's USB setup (components/serial_setup in
 * ghost-relay), the same "#GL" protocol as the Ghostlight Node: one request
 * per line, "#GL {json}", one reply line "#GL> {json}" with the same id.
 * Ghost Relay's settings differ from Ghostlight's: one output universe
 * (outputs.universe), a start address (outputs.patch.start) and DMX ports
 * that only receive (off, DMX input, RDM responder).
 *
 * URLs: #ghost-relay (Install), #ghost-relay-setup, #ghost-relay-update.
 */
(function () {
  'use strict';

  var F = window.Flasher;
  if (!F) return;
  var esc = F.esc, sleep = F.sleep, utf8len = F.utf8len;

  var REPO = 'https://github.com/DefeatedWarrior/ghost-relay';
  var BAUD = 115200;
  var $ = function (id) { return document.getElementById('gr-' + id); };

  // ===================================================================
  // Install / Set up steps
  // ===================================================================

  var tabs = { install: $('tab-install'), setup: $('tab-setup') };
  var panels = { install: $('panel-install'), setup: $('panel-setup') };
  var projectTab = document.getElementById('proj-tab-ghost-relay');

  function showTab(name, focus) {
    Object.keys(tabs).forEach(function (k) {
      var on = k === name;
      tabs[k].setAttribute('aria-selected', on ? 'true' : 'false');
      tabs[k].tabIndex = on ? 0 : -1;
      panels[k].hidden = !on;
    });
    if (focus) tabs[name].focus();
    var h = location.hash;
    var want = name === 'setup' ? '#ghost-relay-setup' : (h === '#ghost-relay-update' ? h : '#ghost-relay');
    if (projectTab.getAttribute('aria-selected') === 'true' && h !== want) {
      history.replaceState(null, '', location.pathname + location.search + want);
    }
  }
  Object.keys(tabs).forEach(function (k) {
    tabs[k].addEventListener('click', function () { showTab(k); });
    tabs[k].addEventListener('keydown', function (e) {
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault();
        showTab(k === 'install' ? 'setup' : 'install', true);
      }
    });
  });
  document.querySelectorAll('[data-gr-tab]').forEach(function (a) {
    a.addEventListener('click', function (e) {
      e.preventDefault();
      showTab(a.getAttribute('data-gr-tab'));
      window.scrollTo({ top: $('tab-install').getBoundingClientRect().top + window.scrollY - 90 });
    });
  });
  // Choosing the project again shows the step it was on
  projectTab.addEventListener('click', function () { showTab(tabs.setup.getAttribute('aria-selected') === 'true' ? 'setup' : 'install'); });

  function route() {
    var h = location.hash;
    if (h === '#ghost-relay-setup') showTab('setup');
    else if (h === '#ghost-relay' || h === '#ghost-relay-update') showTab('install');
  }
  window.addEventListener('hashchange', route);
  route();

  F.initInstall({
    fw: 'flasher/ghost-relay/',
    repo: REPO,
    storeKey: 'flasher.ghost-relay.board',
    beforeInstall: function () { if (S.link) disconnect(); },
    noReleaseHtml: 'The first release isn\'t out yet. Until then, build the firmware with ESP-IDF: see <a href="' + REPO + '/blob/main/docs/DEVELOPING.md">DEVELOPING.md</a>.',
    ids: { version: 'gr-fw-version', select: 'gr-board', desc: 'gr-board-desc', install: 'gr-install', button: 'gr-install-btn', ota: 'gr-ota-link' }
  });

  // ===================================================================
  // Connection
  // ===================================================================

  var S = {
    link: null,
    portInfo: null,     // USB ids of the chosen port, to find it again after a reset
    info: null,
    config: null,
    waiting: false,     // the port went away; reattach when it comes back
    busy: false,        // saving: don't redraw the form under the user
    attaching: false
  };

  var connBtn = $('connect-btn');
  var retryBtn = $('retry-btn');
  var discBtn = $('disconnect-btn');

  function setConn(kind, title, text) {
    $('conn-dot').className = 'fl-dot' + (kind ? ' ' + kind : '');
    $('conn-title').textContent = title;
    $('conn-text').innerHTML = text || '';
    connBtn.hidden = !!S.link || S.waiting;
    discBtn.hidden = !S.link && !S.waiting;
  }

  var logLines = [];
  var logTimer = null;
  function logLine(line) {
    if (!line.trim()) return;
    logLines.push(line);
    if (logLines.length > 500) logLines.splice(0, logLines.length - 500);
    if (!logTimer) logTimer = setTimeout(drawLog, 120);
  }
  function drawLog() {
    logTimer = null;
    var pre = $('log');
    var atEnd = pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 8;
    pre.textContent = logLines.length ? logLines.join('\n') : 'Nothing received yet.';
    $('log-count').textContent = logLines.length ? '(' + logLines.length + ' lines)' : '';
    if (atEnd) pre.scrollTop = pre.scrollHeight;
  }
  $('log-clear').addEventListener('click', function () { logLines = []; drawLog(); });

  if (!('serial' in navigator)) {
    $('no-serial').hidden = false;
    connBtn.disabled = true;
    setConn('err', 'Not available in this browser', 'USB setup needs Web Serial: Chrome or Edge on a desktop or laptop.');
  }

  connBtn.addEventListener('click', async function () {
    var port;
    try {
      port = await navigator.serial.requestPort();
    } catch (e) {
      return;   // the user closed the port picker
    }
    S.portInfo = port.getInfo();
    attach(port);
  });
  retryBtn.addEventListener('click', function () { retryBtn.hidden = true; handshake(); });
  discBtn.addEventListener('click', function () { disconnect(); });

  async function disconnect() {
    S.waiting = false;
    var l = S.link;
    S.link = null;
    retryBtn.hidden = true;
    if (l) await l.close();
    setConn('', 'Not connected', 'Click Connect to talk to the unit again.');
  }

  function samePort(info) {
    return S.portInfo && info &&
      info.usbVendorId === S.portInfo.usbVendorId && info.usbProductId === S.portInfo.usbProductId;
  }

  async function attach(port) {
    if (S.attaching) return false;
    S.attaching = true;
    retryBtn.hidden = true;
    try {
      if (S.link) await S.link.close();
      S.link = null;
      setConn('busy', 'Opening the port…', '');
      try {
        await port.open({ baudRate: BAUD, bufferSize: 16384 });
      } catch (e) {
        if (S.waiting) {
          setConn('busy', 'The unit went away', 'Waiting for it to come back…');
          return false;
        }
        setConn('err', 'Can\'t open the port',
          'Another window, tab or program is using it (the install window, a serial monitor, or the Ghostlight Node tab). Close it, then click Connect again.' +
          ' <span class="muted">(' + esc(e.message) + ')</span>');
        return false;
      }
      S.waiting = false;
      var link = new F.Link(port, logLine, lost);
      S.link = link;
      await link.quiet();
      link.start();
    } finally {
      S.attaching = false;
    }
    await handshake();
    return true;
  }

  function lost(link) {
    if (S.link !== link) return;
    S.link = null;
    try { link.port.close(); } catch (e) { /* gone */ }
    S.waiting = true;
    setConn('busy', 'The unit went away', 'Waiting for it to come back. If you unplugged it, plug it in again.');
    waitForPort(Date.now() + 40000);
  }

  async function waitForPort(until) {
    while (S.waiting && Date.now() < until) {
      if (!S.attaching) {
        var ports = await navigator.serial.getPorts();
        var p = ports.filter(function (x) { return samePort(x.getInfo()) && !x.readable; })[0];
        if (p && await attach(p)) return;
      }
      await sleep(700);
    }
    if (S.waiting) {
      S.waiting = false;
      setConn('err', 'Disconnected', 'The unit didn\'t come back. Plug it in and click Connect.');
    }
  }
  if ('serial' in navigator) {
    navigator.serial.addEventListener('connect', function (e) {
      if (S.waiting && samePort(e.target.getInfo())) attach(e.target);
    });
  }

  function isGhostRelay(info, config) {
    return !!(config && config.outputs && config.outputs.universe && config.outputs.patch);
  }

  async function handshake() {
    var link = S.link;
    if (!link) return;
    setConn('busy', 'Waiting for the unit…', 'A unit that has just been installed or restarted takes a few seconds.');
    var until = Date.now() + 20000;
    var info = null;
    while (S.link === link && Date.now() < until) {
      try {
        info = await link.send('info', null, 1500);
        break;
      } catch (e) {
        if (e.fromNode || S.link !== link) break;
      }
    }
    if (S.link !== link) return;
    if (!info) {
      retryBtn.hidden = false;
      setConn('err', 'No answer from the unit',
        'Check that this is the unit\'s port and that it runs Ghost Relay. ' +
        'A different program only prints its log; open the serial log below to see what arrives.');
      return;
    }
    var config;
    try {
      config = (await link.send('get', null, 4000)).config;
    } catch (e) {
      setConn('err', 'The unit didn\'t send its settings', esc(e.message));
      retryBtn.hidden = false;
      return;
    }
    if (!isGhostRelay(info, config)) {
      setConn('err', 'This isn\'t Ghost Relay',
        esc(info.board) + ' · firmware ' + esc(info.firmware_version) +
        '. A Ghostlight Node is set up in the Ghostlight Node tab; to turn this board into a Ghost Relay unit, install Ghost Relay first.');
      $('node').hidden = true;
      return;
    }
    S.info = info;
    S.config = config;
    connected();
    drawFacts();
    if (!S.busy) drawForm();
    $('node').hidden = false;
  }

  function connected() {
    setConn('ok', 'Connected to ' + ((S.config.node_info && S.config.node_info.short_name) || S.info.board),
      esc(S.info.board) + ' · firmware ' + esc(S.info.firmware_version));
  }

  // ===================================================================
  // Summary
  // ===================================================================

  function has(f) { return !!(S.info && S.info.features && S.info.features[f]); }

  function netSummary(info) {
    var n = info.network || {};
    var w = n.wifi || {};
    var parts = [];
    if (n.primary === 'ethernet') parts.push('Ethernet · ' + esc(n.ip_address));
    else if (n.primary === 'wifi') parts.push('Wi-Fi “' + esc(w.ssid) + '” · ' + esc(n.ip_address));
    if (n.ap && n.ap.active) parts.push('own network “' + esc(n.ap.ssid) + '” · ' + esc(n.ap.ip));
    if (!parts.length) {
      if (w.state === 'connecting' || w.state === 'getting_ip') parts.push('joining “' + esc(w.ssid) + '”…');
      else parts.push('not connected');
    }
    if (n.primary !== 'wifi' && (w.state === 'failed' || w.state === 'off') && w.reason && w.reason_text) {
      parts.push('Wi-Fi failed: ' + esc(w.reason_text));
    }
    return parts.join('<br>');
  }

  function webLinks(info) {
    var n = info.network || {};
    var out = [];
    var ip = n.ip_address || (n.ap && n.ap.active && n.ap.ip);
    if (ip) out.push('http://' + ip + '/');
    if (n.hostname && has('mdns') && n.primary !== 'none' && n.primary !== 'ap') out.push('http://' + n.hostname + '.local/');
    return out;
  }

  function relayCount() { return (S.config.outputs && S.config.outputs.count) || 0; }

  function drawFacts() {
    var i = S.info;
    var links = webLinks(i).map(function (u) { return '<a href="' + esc(u) + '" target="_blank" rel="noopener">' + esc(u) + '</a>'; });
    var n = relayCount();
    var rows = [
      ['Board', esc(i.board) + ' <span class="muted">(' + esc(i.chip) + ')</span>'],
      ['Firmware', esc(i.firmware_version)],
      ['Relays', n ? n + (n === 1 ? ' relay' : ' relays') : '<span class="muted">none set up</span>'],
      ['Network', netSummary(i)],
      ['Web page', links.length ? links.join('<br>') : '<span class="muted">once it is on a network</span>'],
      ['Sign-in', firstSetup() ? '<span class="muted">not set up yet</span>' : loginOff() ? 'off: no password' : 'admin password'],
      ['MAC address', '<code>' + esc(i.mac) + '</code>']
    ];
    if (i.settings_notice) rows.push(['Settings', esc(i.settings_notice)]);
    $('facts').innerHTML = rows.map(function (r) { return '<div><dt>' + r[0] + '</dt><dd>' + r[1] + '</dd></div>'; }).join('');
  }

  // ===================================================================
  // Form
  // ===================================================================

  // Ports only receive (Ghost Relay never sends DMX)
  var PORT_MODES = [[0, 'Off'], [2, 'DMX input']];
  var RDM_MODES = [[4, 'RDM responder']];

  function options(list, sel) {
    return list.map(function (o) {
      return '<option value="' + o[0] + '"' + (o[0] === sel ? ' selected' : '') + '>' + esc(o[1]) + '</option>';
    }).join('');
  }
  function profiles() { return (S.config.network && S.config.network.wifi_profiles) || []; }
  function firstSetup() { return !!S.info && !S.info.setup_done; }
  function loginOff() { return !!S.info && S.info.setup_done && !S.info.login_required; }
  function apWasOpen() { return !!(S.config && S.config.network && S.config.network.ap_open); }
  function customPatch() { return S.config.outputs.patch.mode === 'custom'; }
  function universe() { return S.config.outputs.universe; }
  function num(id) { return parseInt($(id).value, 10); }

  function pwChoices() {
    var nopw = $('nopw').checked;
    var open = $('apopen').checked;
    $('pw-fields').hidden = nopw;
    $('appw-field').hidden = open;
    $('pw-help').textContent = nopw
      ? (loginOff() ? 'Sign-in is off now. Untick to choose a password and turn it on.'
                    : 'You can set a password later, here or on the unit\'s web page.')
      : firstSetup()
        ? 'This unit has no admin password yet. Choose one (8 to 63 characters); you\'ll sign in to the web page with it.'
        : loginOff()
          ? 'Sign-in is off now. Choose a password (8 to 63 characters) to turn it on.'
          : 'Leave empty to keep the current password. Typing a new one replaces it, also when the old one is forgotten.';
    $('appw-help').textContent = apWasOpen()
      ? 'The network is open now. Enter a password (8 to 63 characters) to close it.'
      : firstSetup()
        ? 'Change it from the default 12345678: 8 to 63 characters.'
        : 'Leave empty to keep the current password.';
  }
  $('nopw').addEventListener('change', pwChoices);
  $('apopen').addEventListener('change', pwChoices);

  function modeList() {
    var l = [];
    l.push([0, has('ethernet') ? 'Automatic: Ethernet, else Wi-Fi, else its own network' : 'Automatic: Wi-Fi, else its own network']);
    if (has('ethernet')) l.push([1, 'Ethernet only']);
    l.push([2, 'Wi-Fi only']);
    l.push([3, 'Own network only (access point)']);
    return l;
  }
  var MODE_HELP = {
    0: 'Uses the first connection that works and keeps checking for a better one.',
    1: 'Wi-Fi stays off. The unit opens its own network only while Ethernet is unplugged.',
    2: 'Ethernet stays off. The unit opens its own network while it can\'t join Wi-Fi.',
    3: 'The unit doesn\'t join a network. Connect to its own network to reach it.'
  };

  function addressHints() {
    var a = num('artnet');
    $('artnet-hint').textContent = a >= 0 && a <= 32767
      ? 'Net ' + ((a >> 8) & 0x7f) + ' · Sub-Net ' + ((a >> 4) & 0xf) + ' · Universe ' + (a & 0xf)
      : '0 to 32767';
    var s = num('start');
    var n = relayCount();
    if (customPatch()) {
      $('start-hint').textContent = 'Each relay has its own address (set on the unit\'s web page).';
    } else if (s >= 1 && n) {
      var last = s + n - 1;
      $('start-hint').textContent = last > 512 ? 'Too high: ' + n + ' relays need ' + s + ' to ' + last
        : n === 1 ? 'The relay uses address ' + s : 'The relays use addresses ' + s + ' to ' + last;
    } else {
      $('start-hint').textContent = '';
    }
  }
  $('artnet').addEventListener('input', addressHints);
  $('start').addEventListener('input', addressHints);

  function fromChanged() {
    var ports = S.info ? S.info.ports || 0 : 0;
    var wiredOnly = $('from').value === 'wired';
    $('proto').disabled = wiredOnly;
    $('artnet').disabled = wiredOnly;
    $('sacn').disabled = wiredOnly;
    // Wired DMX needs a port that listens
    $('from').querySelectorAll('option').forEach(function (o) {
      if (o.value !== 'network') o.disabled = !ports;
    });
  }
  $('from').addEventListener('change', fromChanged);

  function drawForm() {
    var c = S.config;
    var ni = c.node_info || {};
    var net = c.network || {};
    var u = universe();
    $('short').value = ni.short_name || '';
    $('long').value = ni.long_name || '';

    $('artnet').value = u.artnet;
    $('sacn').value = u.sacn;
    $('sacn-field').hidden = $('proto-field').hidden = !has('sacn');
    $('proto').value = String(u.protocol_mode === 2 || u.protocol_mode === 3 ? 4 : u.protocol_mode);
    $('from').value = u.from || 'both';
    $('start').value = c.outputs.patch.start;
    $('start').disabled = customPatch();
    addressHints();

    var ports = S.info.ports || 0;
    var html = '';
    for (var n = 1; n <= ports; n++) {
      var pc = c['port' + n] || {};
      var modes = PORT_MODES.concat(has('rdm') ? RDM_MODES : []);
      var mode = pc.mode != null ? pc.mode : 4;
      if (!modes.some(function (m) { return m[0] === mode; })) mode = 0;
      html += '<div class="field"><label for="gr-port' + n + '">' + (ports > 1 ? 'Port ' + n : 'Mode') + '</label>' +
        '<select id="gr-port' + n + '" data-port="' + n + '">' + options(modes, mode) + '</select></div>';
    }
    $('ports').innerHTML = html;
    $('ports-box').hidden = !ports;

    $('pw').value = $('pw2').value = '';
    $('nopw').checked = loginOff();

    $('mode').innerHTML = options(modeList(), net.mode || 0);
    if (!modeList().some(function (m) { return m[0] === net.mode; })) $('mode').value = '0';
    var p = profiles()[0];
    $('ssid').value = p ? p.ssid : '';
    $('wpw').value = '';
    $('scan-box').hidden = true;
    ssidChanged();

    $('apssid').value = net.ap_ssid || '';
    $('appw').value = '';
    $('apopen').checked = apWasOpen();
    pwChoices();

    modeChanged();
    fromChanged();
    clearErrors();
  }

  function modeChanged() {
    var m = num('mode');
    $('mode-help').textContent = MODE_HELP[m] || '';
    var wifiOff = m === 1 || m === 3;
    ['ssid', 'wpw', 'scan-btn'].forEach(function (id) { $(id).disabled = wifiOff; });
    if (wifiOff) $('scan-box').hidden = true;
  }
  $('mode').addEventListener('change', modeChanged);

  function ssidChanged() {
    var ssid = $('ssid').value;
    var saved = profiles().filter(function (p) { return p.ssid === ssid; })[0];
    var others = profiles().filter(function (p) { return p.ssid !== ssid; }).map(function (p) { return '“' + p.ssid + '”'; });
    var help = '';
    if (saved) help = 'Saved on the unit' + (saved.has_password ? ', with its password' : '') + '. ';
    if (others.length) help += 'Also saved: ' + others.join(', ') + '. This one is tried first.';
    else if (!ssid) help = 'Leave empty to keep the saved networks as they are.';
    $('ssid-help').textContent = help.trim();
    $('wpw-help').textContent = saved && saved.has_password ? 'Leave empty to keep the saved password.' : 'Leave empty for an open network.';
  }
  $('ssid').addEventListener('input', ssidChanged);

  $('scan-btn').addEventListener('click', async function () {
    if (!S.link) return;
    var btn = $('scan-btn');
    btn.disabled = true;
    btn.textContent = 'Scanning…';
    var list = $('scan-list');
    $('scan-box').hidden = false;
    list.innerHTML = '<li class="muted small">Looking for networks…</li>';
    try {
      var r = await S.link.send('scan', null, 15000);
      var nets = (r.networks || []).slice().sort(function (a, b) { return b.rssi - a.rssi; });
      if (!nets.length) {
        list.innerHTML = '<li class="muted small">No networks found. The unit only sees 2.4 GHz Wi-Fi.</li>';
      } else {
        list.innerHTML = nets.map(function (n, i) {
          var lvl = n.rssi >= -55 ? 4 : n.rssi >= -67 ? 3 : n.rssi >= -78 ? 2 : 1;
          var bars = '<span class="bars" aria-hidden="true">' + [1, 2, 3, 4].map(function (b) {
            return '<i class="' + (b <= lvl ? 'on' : '') + '" style="height:' + (b * 3) + 'px"></i>';
          }).join('') + '</span>';
          var kind = n.enterprise ? 'Enterprise, not supported' : n.secure ? 'Password' : 'Open';
          var saved = profiles().some(function (p) { return p.ssid === n.ssid; }) ? ' · saved' : '';
          return '<li><button type="button" data-i="' + i + '"' + (n.enterprise ? ' disabled' : '') + '>' + bars +
            '<span class="ssid">' + esc(n.ssid) + '</span><span class="meta">' + kind + saved + ' · ' + n.rssi + ' dBm · ch ' + n.channel + '</span></button></li>';
        }).join('');
        list.querySelectorAll('button[data-i]').forEach(function (b) {
          b.addEventListener('click', function () {
            var n = nets[+b.getAttribute('data-i')];
            $('ssid').value = n.ssid;
            ssidChanged();
            $('scan-box').hidden = true;
            if (n.secure) $('wpw').focus();
          });
        });
      }
    } catch (e) {
      list.innerHTML = '<li class="muted small">Scan failed: ' + esc(e.message) + '</li>';
    } finally {
      btn.textContent = 'Scan';
      modeChanged();
    }
  });

  // ----- validation -----
  function clearErrors() {
    document.querySelectorAll('#gr-form .field.bad').forEach(function (f) { f.classList.remove('bad'); });
    document.querySelectorAll('#gr-form small.err').forEach(function (s) { s.remove(); });
  }
  function bad(id, msg) {
    var el = document.getElementById(id.indexOf('gr-') === 0 ? id : 'gr-' + id);
    var f = el.closest('.field');
    f.classList.add('bad');
    var s = document.createElement('small');
    s.className = 'err';
    s.textContent = msg;
    f.appendChild(s);
    return el.id;
  }

  function collect() {
    clearErrors();
    var errs = [];
    var c = S.config;
    var doc = {};

    // Name
    var ni = c.node_info || {};
    var sn = $('short').value.trim();
    var ln = $('long').value.trim();
    if (!sn) errs.push(bad('short', 'Give the unit a short name.'));
    else if (utf8len(sn) > 17) errs.push(bad('short', 'At most 17 characters.'));
    if (utf8len(ln) > 63) errs.push(bad('long', 'At most 63 characters.'));
    if (sn !== (ni.short_name || '') || ln !== (ni.long_name || '')) doc.node_info = { short_name: sn, long_name: ln };

    // DMX address
    var u = universe();
    var nu = {};
    var from = $('from').value;
    if (from !== u.from) nu.from = from;
    if (from !== 'wired') {
      var a = num('artnet');
      if (!(a >= 0 && a <= 32767)) errs.push(bad('artnet', '0 to 32767.'));
      else if (a !== u.artnet) nu.artnet = a;
      if (has('sacn')) {
        var su = num('sacn');
        if (!(su >= 1 && su <= 63999)) errs.push(bad('sacn', '1 to 63999.'));
        else if (su !== u.sacn) nu.sacn = su;
        var pm = num('proto');
        var oldPm = u.protocol_mode === 2 || u.protocol_mode === 3 ? 4 : u.protocol_mode;
        if (pm !== oldPm) nu.protocol_mode = pm;
      }
    }
    var outs = {};
    if (Object.keys(nu).length) outs.universe = nu;
    if (!customPatch()) {
      var s = num('start');
      var n = Math.max(relayCount(), 1);
      if (!(s >= 1 && s + n - 1 <= 512)) errs.push(bad('start', '1 to ' + (513 - n) + (n > 1 ? ' for ' + n + ' relays.' : '.')));
      else if (s !== c.outputs.patch.start) outs.patch = { start: s };
    }
    if (Object.keys(outs).length) doc.outputs = outs;

    // Ports
    document.querySelectorAll('#gr-ports select[data-port]').forEach(function (sel) {
      var pn = sel.getAttribute('data-port');
      var v = parseInt(sel.value, 10);
      var old = (c['port' + pn] || {}).mode;
      if (v !== old) doc['port' + pn] = { mode: v };
    });
    var listening = Array.prototype.some.call(document.querySelectorAll('#gr-ports select[data-port]'), function (x) { return x.value !== '0'; });
    if (from === 'wired' && !listening) {
      errs.push(bad('from', 'Wired DMX only needs a port that listens: set the port to DMX input or RDM responder.'));
    }

    // Admin password, or none
    var noPw = $('nopw').checked;
    var pw = noPw ? '' : $('pw').value;
    var pwNeeded = firstSetup() || loginOff();
    if (!noPw && (pw || $('pw2').value || pwNeeded)) {
      if (pw.length < 8 || pw.length > 63) errs.push(bad('pw', pwNeeded ? 'Required: 8 to 63 characters.' : '8 to 63 characters.'));
      else if (pw !== $('pw2').value) errs.push(bad('pw2', 'The two passwords differ.'));
    }
    var turnOff = noPw && !loginOff();

    // Network
    var oldNet = c.network || {};
    var net = {};
    var mode = num('mode');
    if (mode !== (oldNet.mode || 0)) net.mode = mode;
    var ssid = $('ssid').value;
    var wpw = $('wpw').value;
    var wifiOn = mode === 0 || mode === 2;
    if (wifiOn && ssid) {
      if (utf8len(ssid) > 32) errs.push(bad('ssid', 'At most 32 bytes.'));
      if (wpw && (wpw.length < 8 || wpw.length > 64)) errs.push(bad('wpw', 'Wi-Fi passwords are 8 to 63 characters (or 64 hex digits).'));
      var list = profiles();
      var first = list[0];
      if (!first || first.ssid !== ssid || wpw) {
        var keep = list.filter(function (p) { return p.ssid !== ssid; });
        var mine = list.filter(function (p) { return p.ssid === ssid; })[0] || { ssid: ssid };
        var entry = {
          ssid: ssid,
          use_static_ip: !!mine.use_static_ip,
          static_ip: mine.static_ip || '',
          gateway: mine.gateway || '',
          netmask: mine.netmask || ''
        };
        if (wpw) entry.password = wpw;   // left out: the unit keeps the saved one
        net.wifi_profiles = [entry].concat(keep.map(function (p) {
          return { ssid: p.ssid, use_static_ip: !!p.use_static_ip, static_ip: p.static_ip || '', gateway: p.gateway || '', netmask: p.netmask || '' };
        })).slice(0, 5).map(function (p, i) { p.priority = i; return p; });
      }
    } else if (mode === 2 && !ssid && !profiles().length) {
      errs.push(bad('ssid', 'Wi-Fi only needs a network to join.'));
    }

    var apssid = $('apssid').value.trim();
    if (!apssid) errs.push(bad('apssid', 'Give the network a name.'));
    else if (utf8len(apssid) > 31) errs.push(bad('apssid', 'At most 31 bytes.'));
    else if (apssid !== (oldNet.ap_ssid || '')) net.ap_ssid = apssid;
    var apOpen = $('apopen').checked;
    var appw = apOpen ? '' : $('appw').value;
    var appwNeeded = firstSetup() || apWasOpen();
    if (apOpen) {
      if (!apWasOpen()) net.ap_password = '';
    } else if (appw || appwNeeded) {
      if (appw.length < 8 || appw.length > 63) errs.push(bad('appw', appwNeeded ? 'Required: 8 to 63 characters.' : '8 to 63 characters.'));
      else if (appw === '12345678') errs.push(bad('appw', 'Pick something other than the default.'));
      else net.ap_password = appw;
    }
    if (Object.keys(net).length) doc.network = net;

    return { errs: errs, doc: doc, password: pw || null, noPassword: turnOff, ssid: wifiOn && ssid ? ssid : null, mode: mode };
  }

  // ----- saving -----
  function progress(text) {
    var li = document.createElement('li');
    li.className = 'busy';
    li.textContent = text;
    $('progress').appendChild(li);
    return {
      done: function (t) { li.className = 'done'; if (t) li.textContent = t; },
      fail: function (t) { li.className = 'fail'; if (t) li.textContent = t; },
      text: function (t) { li.textContent = t; }
    };
  }

  function setFormDisabled(off) {
    document.querySelectorAll('#gr-form input, #gr-form select, #gr-form button').forEach(function (el) { el.disabled = off; });
    if (!off) { modeChanged(); pwChoices(); fromChanged(); $('start').disabled = customPatch(); }
  }

  async function infoNow(ms) {
    var until = Date.now() + ms;
    while (Date.now() < until) {
      if (S.link && !S.attaching) {
        try { return await S.link.send('info', null, 1500); } catch (e) { /* not back yet */ }
      } else {
        await sleep(500);
      }
    }
    return null;
  }

  $('form').addEventListener('submit', async function (ev) {
    ev.preventDefault();
    if (!S.link || S.busy) return;
    var r = collect();
    if (r.errs.length) {
      document.getElementById(r.errs[0]).focus();
      return;
    }
    if (!Object.keys(r.doc).length && !r.password && !r.noPassword) {
      $('save-note').textContent = 'Nothing changed.';
      return;
    }
    $('save-note').textContent = 'Only what you change here is sent. Relays and switching settings are on the unit\'s web page.';

    S.busy = true;
    setFormDisabled(true);
    $('result').hidden = false;
    $('result-title').textContent = 'Saving';
    $('progress').innerHTML = '';
    $('done-links').innerHTML = '';
    $('result').scrollIntoView({ behavior: 'smooth', block: 'nearest' });

    var ok = true;
    var restart = false;
    try {
      if (Object.keys(r.doc).length) {
        var st = progress('Saving the settings');
        try {
          var res = await S.link.send('set', { config: r.doc }, 10000);
          restart = !!res.restart_needed;
          st.done('Settings saved');
        } catch (e) {
          st.fail('Settings not saved: ' + e.message);
          throw e;
        }
      }
      if (r.password) {
        var sp = progress('Setting the admin password');
        try {
          await S.link.send('password', { password: r.password }, 8000);
          sp.done('Admin password set');
          S.info.password_set = S.info.setup_done = S.info.login_required = true;
        } catch (e) {
          sp.fail('Admin password not set: ' + e.message);
          throw e;
        }
      }
      if (r.noPassword) {
        var sn = progress('Turning off the web page password');
        try {
          await S.link.send('password', { no_password: true }, 8000);
          sn.done('Web page sign-in is off');
          S.info.password_set = S.info.login_required = false;
          S.info.setup_done = true;
        } catch (e) {
          sn.fail('Sign-in not turned off: ' + e.message);
          throw e;
        }
      }
      if (r.ssid && r.doc.network && r.doc.network.wifi_profiles && !restart) {
        try { await S.link.send('connect', { ssid: r.ssid }, 3000); } catch (e) { /* it connects on its own */ }
      }
      if (restart) {
        var sr = progress('Restarting the unit');
        try { await S.link.send('restart', null, 3000); } catch (e) { /* it may go before it answers */ }
        await sleep(1500);
        var back = await infoNow(30000);
        if (!back) { sr.fail('The unit didn\'t come back after restarting. Check the serial log.'); throw new Error('no restart'); }
        S.info = back;
        sr.done('Restarted');
      }
      if (!(await watchNetwork(r))) ok = false;
    } catch (e) {
      ok = false;
    }

    try {
      if (S.link) {
        S.info = (await S.link.send('info', null, 3000)) || S.info;
        S.config = (await S.link.send('get', null, 4000)).config;
      }
    } catch (e) { /* keep the old copy */ }
    S.busy = false;
    setFormDisabled(false);
    if (S.config) drawForm();
    if (S.info) drawFacts();
    $('result-title').textContent = ok ? 'Done' : 'Not finished';
    if (S.link && S.config && S.info) connected();
    var links = S.info ? webLinks(S.info) : [];
    $('done-links').innerHTML = links.map(function (u, i) {
      return '<a class="btn small' + (i === 0 ? ' primary' : '') + '" href="' + esc(u) + '" target="_blank" rel="noopener">Open ' + esc(u) + '</a>';
    }).join('');
  });

  async function watchNetwork(r) {
    if (!r.doc.network) return true;
    var sw = progress('Waiting for the network');
    var until = Date.now() + 45000;
    var failedSince = 0;
    var tried = false;
    var started = Date.now();
    while (Date.now() < until) {
      var info = await infoNow(3000);
      if (info) {
        S.info = info;
        drawFacts();
        var n = info.network || {};
        var w = n.wifi || {};
        if (r.mode === 3) {
          if (n.ap && n.ap.active) { sw.done('Own network “' + n.ap.ssid + '” is up at ' + n.ap.ip); return true; }
        } else if (r.ssid) {
          if (w.state === 'connected' && w.ssid === r.ssid) { sw.done('Joined “' + w.ssid + '”: ' + (w.ip || n.ip_address)); return true; }
          if (n.primary === 'ethernet' && r.mode === 0) { sw.done('On Ethernet: ' + n.ip_address + ' (Wi-Fi is used when the cable is out)'); return true; }
          var why = w.reason_text ? ': ' + w.reason_text : '';
          if (w.state === 'connecting' || w.state === 'getting_ip') tried = true;
          if (w.state === 'off' && w.reason && (tried || Date.now() - started > 10000)) {
            sw.fail('Couldn\'t join “' + r.ssid + '”' + why + '. Check the name and password, then save again.');
            return false;
          }
          if (w.state === 'failed') {
            failedSince = failedSince || Date.now();
            sw.text('Joining “' + r.ssid + '” failed' + why + '. Retrying…');
            if (Date.now() - failedSince > 15000) {
              sw.fail('Couldn\'t join “' + r.ssid + '”' + why + '. Check the name and password, then save again.');
              return false;
            }
          } else {
            failedSince = 0;
            sw.text('Joining “' + r.ssid + '”…' + (w.state === 'getting_ip' ? ' getting an address' : ''));
          }
        } else if (n.primary === 'ap') {
          sw.done('Own network “' + n.ap.ssid + '” is up at ' + n.ap.ip + '. Join it to reach the unit.');
          return true;
        } else if (n.primary && n.primary !== 'none') {
          sw.done('On the network: ' + (n.ip_address || ''));
          return true;
        }
      }
      await sleep(1500);
    }
    sw.fail('Still not on the network after 45 seconds. The unit keeps trying; the summary above updates when you reconnect.');
    return false;
  }
})();
