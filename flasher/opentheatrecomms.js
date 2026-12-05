/*
 * OpenTheatreComms on the flasher page (flasher.html, the "OpenTheatreComms Beltpack" project).
 *
 * Install: two blocks fed by one list, flasher/opentheatrecomms-beltpack/boards.json (the
 * "OpenTheatreComms firmware" workflow writes it from the newest release of
 * DefeatedWarrior/OpenTheatreComms-Firmware): the beltpack firmware, and the hardware test apps
 * (the images whose name has "test" in it).
 *
 * Test console: the test apps' text menu over Web Serial. What the board sends is shown as it
 * arrives, the unfinished last line (the "test>" prompt) included. What is typed goes out ending
 * in a carriage return, as a terminal sends it. The beltpack firmware's own console works too.
 *
 * URLs: #beltpack (install), #beltpack-test (hardware tests), #beltpack-update.
 */
(function () {
  'use strict';

  var F = window.Flasher;
  if (!F) return;
  var esc = F.esc, sleep = F.sleep;
  var $ = function (id) { return document.getElementById(id); };

  var REPO = 'https://github.com/DefeatedWarrior/OpenTheatreComms-Firmware';
  var GUIDE = 'projects/opentheatrecomms-beltpack/bringup.html';
  var BAUD = 115200;
  var MAX_LINES = 20000;

  function isTest(b) { return /(^|-)test(-|$)/.test(b.board); }

  // ===================================================================
  // Install
  // ===================================================================

  F.initInstall({
    fw: 'flasher/opentheatrecomms-beltpack/',
    repo: REPO,
    filter: function (b) { return !isTest(b); },
    boards: {
      'beltpack': ['OpenTheatreComms beltpack (main board v1)', '']
    },
    beforeInstall: function () { disconnect(); },
    noReleaseHtml: 'The first release isn\'t out yet. Until then, build the firmware with ESP-IDF: see the <a href="' + REPO + '#-build-from-source">README</a>.',
    ids: { version: 'bp-fw-version', select: 'bp-board', desc: 'bp-board-desc', install: 'bp-install', button: 'bp-install-btn', ota: 'bp-ota-link' }
  });

  F.initInstall({
    fw: 'flasher/opentheatrecomms-beltpack/',
    repo: REPO,
    filter: isTest,
    versionLabel: 'Test apps',
    boards: {
      'beltpack-test': ['Beltpack', ''],
      'base-test': ['Base station, ESP32-P4 revision 3.1 or later', 'Not sure which chip the NANO has? Try this one first. If the test console shows "chip revision check failed", or the board never reaches the test menu, install the other base station build.'],
      'base-test-rev1': ['Base station, ESP32-P4 revision 0.x or 1.x', 'If the test console shows "chip revision check failed", or the board never reaches the test menu, install the revision 3.1 build.']
    },
    beforeInstall: function () { disconnect(); },
    emptyVersionHtml: 'Not in a release yet · <a href="' + GUIDE + '">build them with ESP-IDF</a>',
    noReleaseHtml: 'The newest release has no test apps yet. Until one does, build them with ESP-IDF: see the <a href="' + GUIDE + '">bring-up guide</a>.',
    ids: { version: 'bt-fw-version', select: 'bt-board', desc: 'bt-board-desc', install: 'bt-install', button: 'bt-install-btn' }
  });

  // ===================================================================
  // Test console
  // ===================================================================

  var C = { link: null, info: null, waiting: false, attaching: false, lines: [], timer: null, sent: [], back: 0 };
  var log = $('bt-log'), input = $('bt-input'), form = $('bt-form');
  var connBtn = $('bt-connect'), discBtn = $('bt-disconnect');
  var cmdButtons = Array.prototype.slice.call(document.querySelectorAll('[data-otc-cmd]'));
  if (!log || !connBtn) return;

  // Colours, cursor moves and the console's "are you a terminal?" probe (ESC [5n) come out.
  // Unanswered, the probe makes the console fall back to plain lines, which suits this page.
  function clean(text) {
    return text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\x1b[^[]/g, '')
      .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '');
  }

  function setConn(kind, title, html) {
    $('bt-dot').className = 'fl-dot' + (kind ? ' ' + kind : '');
    $('bt-title').textContent = title;
    $('bt-text').innerHTML = html || '';
    var linked = !!C.link;
    connBtn.hidden = linked || C.waiting;
    discBtn.hidden = !linked && !C.waiting;
    input.disabled = !linked;
    form.querySelector('button').disabled = !linked;
    cmdButtons.forEach(function (b) { b.disabled = !linked; });
  }

  function addLine(line) {
    line = clean(line);
    if (!C.lines.length && !line.trim()) return;   // no blank first line
    C.lines.push(line);
    if (C.lines.length > MAX_LINES) C.lines.splice(0, C.lines.length - MAX_LINES);
    redraw();
  }
  function redraw() {
    if (!C.timer) C.timer = setTimeout(draw, 80);
  }
  function draw() {
    C.timer = null;
    var atEnd = log.scrollTop + log.clientHeight >= log.scrollHeight - 8;
    var text = C.lines.join('\n');
    var partial = C.link && C.link.buf ? clean(C.link.buf) : '';
    if (partial) text += (text ? '\n' : '') + partial;
    log.textContent = text || 'Nothing received yet.';
    if (atEnd) log.scrollTop = log.scrollHeight;
  }

  function samePort(info) {
    return C.info && info &&
      info.usbVendorId === C.info.usbVendorId && info.usbProductId === C.info.usbProductId;
  }

  // Returns false when the port didn't open. While waiting for a board that restarted, that is
  // not final: waitForPort() keeps trying.
  async function attach(port) {
    if (C.attaching) return false;
    C.attaching = true;
    var again = C.waiting;
    try {
      if (C.link) await C.link.close();
      C.link = null;
      setConn('busy', 'Opening the port…', '');
      try {
        await port.open({ baudRate: BAUD, bufferSize: 16384 });
      } catch (e) {
        if (C.waiting) return false;
        setConn('err', 'Can\'t open the port',
          'Another window or program is using it. Close the install window and any serial monitor ' +
          '(minicom, screen, idf.py monitor), then click Connect again. <span class="muted">(' + esc(e.message) + ')</span>');
        return false;
      }
      C.waiting = false;
      var link = new F.Link(port, addLine, lost, null);
      var feed = link.feed;
      link.feed = function (text) { feed.call(link, text); redraw(); };
      C.link = link;
      // Reset lines released, so opening the port doesn't restart the board.
      await link.quiet();
      link.start();
      if (again) addLine('--- connected again ---');
      setConn('ok', 'Connected',
        'Type a test\'s name or number below, or use the buttons. <strong>Menu</strong> lists the tests.');
      link.write('\r').catch(function () { /* the reader notices a lost board */ });
    } finally {
      C.attaching = false;
    }
    return true;
  }

  // The board restarted (its USB drops off the bus), switched off or was unplugged.
  function lost(link) {
    if (C.link !== link) return;
    C.link = null;
    try { link.port.close(); } catch (e) { /* gone */ }
    C.waiting = true;
    addLine('--- the board went away ---');
    setConn('busy', 'The board went away',
      'Waiting for it to come back. It restarts after an install; a beltpack that switched off needs its side button.');
    waitForPort(Date.now() + 60000);
  }

  async function waitForPort(until) {
    while (C.waiting && Date.now() < until) {
      if (!C.attaching) {
        var ports = await navigator.serial.getPorts();
        var p = ports.filter(function (x) { return samePort(x.getInfo()) && !x.readable; })[0];
        if (p && await attach(p)) return;
      }
      await sleep(700);
    }
    if (C.waiting) {
      C.waiting = false;
      setConn('err', 'Disconnected', 'The board didn\'t come back. Plug it in, switch it on and click Connect.');
    }
  }

  async function disconnect() {
    C.waiting = false;
    var l = C.link;
    C.link = null;
    if (l) await l.close();
    setConn('', 'Not connected', 'Click Connect and choose the board\'s port.');
  }

  function send(text) {
    if (!C.link) return;
    C.link.write(text + '\r').catch(function () { /* the reader notices a lost board */ });
  }

  if (!('serial' in navigator)) {
    setConn('err', 'Not available in this browser', 'The test console needs Web Serial: Chrome or Edge on a desktop or laptop.');
    connBtn.disabled = true;
  } else {
    setConn('', 'Not connected', 'Click Connect and choose the board\'s port. It works with the test apps and with the beltpack firmware\'s own console.');
    navigator.serial.addEventListener('connect', function (e) {
      if (C.waiting && samePort(e.target.getInfo())) attach(e.target);
    });
  }

  connBtn.addEventListener('click', async function () {
    var port;
    try {
      port = await navigator.serial.requestPort();
    } catch (e) {
      return;   // the port picker was closed
    }
    C.info = port.getInfo();
    attach(port);
  });
  discBtn.addEventListener('click', function () { disconnect(); });

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    var text = input.value;
    input.value = '';
    if (text.trim() && C.sent[C.sent.length - 1] !== text) C.sent.push(text);
    C.back = 0;
    send(text);
  });
  // Up and Down go through what was sent before.
  input.addEventListener('keydown', function (e) {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    C.back = Math.max(0, Math.min(C.sent.length, C.back + (e.key === 'ArrowUp' ? 1 : -1)));
    input.value = C.back ? C.sent[C.sent.length - C.back] : '';
  });
  cmdButtons.forEach(function (b) {
    b.addEventListener('click', function () { send(b.getAttribute('data-otc-cmd')); input.focus(); });
  });

  $('bt-save').addEventListener('click', function () {
    var a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([C.lines.join('\n') + '\n'], { type: 'text/plain' }));
    a.download = 'opentheatrecomms-test-' + new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-') + '.txt';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
  });
  $('bt-clear').addEventListener('click', function () { C.lines = []; draw(); });
})();
