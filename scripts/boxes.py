"""Opens every box of the app (panels, cards, bars) and measures it: nothing sticks out or is cut off, the box is inside
the window and clear of the rows at the top and bottom, and its × is in its top right corner, also after scrolling."""

import contextlib

from playwright.sync_api import TimeoutError as PlaywrightTimeout

MEASURE = r"""([name, selector]) => {
  const box = [...document.querySelectorAll(selector)].find((node) => node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden');
  if (!box) return [`${name}: did not open`];
  const clips = (node, axis) => getComputedStyle(node)[axis] !== 'visible';
  // A box in a column that scrolls ends where the column does.
  const edges = () => {
    const { left, top, right, bottom } = box.getBoundingClientRect(), edge = { left, top, right, bottom };
    for (let up = box.parentElement; up && up !== document.body; up = up.parentElement) if (clips(up, 'overflowY')) { const at = up.getBoundingClientRect(); edge.top = Math.max(edge.top, at.top); edge.bottom = Math.min(edge.bottom, at.bottom); }
    return edge;
  };
  const faults = [], frame = edges(), rtl = document.documentElement.dir === 'rtl';
  const say = (node, what) => faults.push(`${name}: ${node === box ? 'the box' : `"${(node.innerText || node.value || node.getAttribute('aria-label') || node.className || node.tagName).toString().trim().replace(/\s+/g, ' ').slice(0, 40)}"`} ${what}`);
  if (frame.left < 0 || frame.top < 0 || frame.right > innerWidth + 1 || frame.bottom > innerHeight + 1) say(box, `is outside the window (${[frame.left, frame.top, frame.right, frame.bottom].map(Math.round)})`);
  for (const row of document.querySelectorAll('.topbar > *, .statusbar > *, .workspace-dock, .nav-controls, #camera-readout > *, #map-attribution, .side-a')) {
    const other = row.getBoundingClientRect();
    if (!other.width || box.contains(row) || row.contains(box)) continue;
    if (box.matches('.shortcut-card')) break; // a sheet over everything
    if (Math.min(frame.right, other.right) - Math.max(frame.left, other.left) > 1 && Math.min(frame.bottom, other.bottom) - Math.max(frame.top, other.top) > 1) say(box, `covers ${row.id || row.className || row.tagName}`);
  }
  for (const node of box.querySelectorAll('*')) {
    const style = getComputedStyle(node), at = node.getBoundingClientRect();
    if (!at.width || !at.height || style.visibility === 'hidden' || node.closest('svg, canvas, iframe, video, .sr-only, .vjs')) continue;
    const control = node.matches('button, a, input, select, textarea, summary');
    const words = [...node.childNodes].some((child) => child.nodeType === 3 && child.textContent.trim());
    if (!control && !words && !node.matches('img')) continue;
    // What a scrolling part of the box holds counts only where it shows.
    let left = at.left, right = at.right, top = at.top, bottom = at.bottom, seen = true, cut = false;
    for (let up = node.parentElement; up && up !== box.parentElement; up = up.parentElement) {
      const edge = up.getBoundingClientRect();
      if (clips(up, 'overflowY') && (at.bottom <= edge.top + 1 || at.top >= edge.bottom - 1)) seen = false;
      if (up !== box && clips(up, 'overflowY')) { top = Math.max(top, edge.top); bottom = Math.min(bottom, edge.bottom); }
      if (up !== box && clips(up, 'overflowX')) { if (control && (right > edge.right + 1 || left < edge.left - 1)) cut = true; left = Math.max(left, edge.left); right = Math.min(right, edge.right); }
    }
    if (!seen || right <= left) continue;
    if (left < frame.left - 0.5 || right > frame.right + 0.5) say(node, `sticks out by ${Math.round(Math.max(frame.left - left, right - frame.right))} px`);
    else if (cut) say(node, 'is cut off at the side');
    if (!clips(box, 'overflowY') && !clips(box.parentElement, 'overflowY') && (bottom > frame.bottom + 0.5 || top < frame.top - 0.5)) say(node, 'sticks out at the top or bottom');
    // Words wider than the element that holds them, unless they end in an ellipsis on purpose.
    if (words && node.scrollWidth > node.clientWidth + 1 && node.clientWidth && style.display !== 'inline' && style.textOverflow !== 'ellipsis' && !['auto', 'scroll'].includes(style.overflowX)) say(node, `is ${node.scrollWidth - node.clientWidth} px too wide for its place`);
  }
  // Nothing stands under a ×.
  for (const cross of box.querySelectorAll('.box-close')) {
    const on = cross.getBoundingClientRect();
    if (on.width) for (const node of box.querySelectorAll('*')) {
      const texts = [...node.childNodes].filter((child) => child.nodeType === 3 && child.textContent.trim());
      if (cross.contains(node) || !texts.length || node.closest('svg, option')) continue;
      const range = document.createRange(); range.selectNodeContents(node);
      const shown = node.getBoundingClientRect();
      if ([...range.getClientRects()].some((at) => Math.min(at.right, shown.right, on.right - 4) - Math.max(at.left, shown.left, on.left + 4) > 0 && Math.min(at.bottom, on.bottom - 4) - Math.max(at.top, on.top + 4) > 0)) say(node, 'is under the ×');
    }
  }
  const corner = (when) => {
    for (const cross of box.querySelectorAll('button')) {
      if (cross.textContent.trim() !== '×' || !cross.getClientRects().length || cross.closest('[data-chip], .side-a-chip, .clock-watch')) continue;
      const frame = edges(), at = cross.getBoundingClientRect(), side = rtl ? at.left - frame.left : frame.right - at.right, top = at.top - frame.top;
      if (side < 0 || side > 16 || top < 0 || top > 16) say(cross, `is ${Math.round(side)} px from the side and ${Math.round(top)} px from the top${when}`);
    }
  };
  corner('');
  const parts = [box.parentElement, box, ...box.querySelectorAll('*')].filter((node) => node.scrollHeight > node.clientHeight + 2 && ['auto', 'scroll'].includes(getComputedStyle(node).overflowY));
  if (parts.length) { const were = parts.map((node) => node.scrollTop); for (const node of parts) node.scrollTop = 1e6; corner(' once scrolled'); parts.forEach((node, i) => { node.scrollTop = were[i]; }); }
  return faults;
}"""

# A box slides in as it opens, on a slow computer long after it was asked to. It is measured where it comes to rest.
SHOWN = """(selector) => [...document.querySelectorAll(selector)].some((node) => node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden')"""
ARRIVED = """(selector) => [...document.querySelectorAll(selector)].every((box) => [...box.getAnimations({ subtree: true }), ...(box.parentElement?.getAnimations() ?? [])]
  .every((one) => one.playState !== 'running' || one.effect.getComputedTiming().endTime === Infinity))"""

LONG = "A very long name that goes on and on, International Airport and Seaplane Base of Saint-Pierre"
FEATURE = """{ type: 'Feature', geometry: { type: 'Point', coordinates: [-90, 24] }, properties: { title: '%s', subtitle: 'Somewhere in the Gulf of Mexico',
  Operator: 'Long Operator Name Without Any End Incorporated', Website: 'https://example.org/a/very/long/address/without/any/space/in/it/at/all/index.html', 'Altitude (km)': 415 } }""" % LONG
SHIPS = ("MMSI,BaseDateTime,LAT,LON,SOG,COG,Heading,VesselName,IMO,CallSign,VesselType,Status,Length,Width,Draft,Cargo,TransceiverClass\n"
         + "".join(f"36700000{v},2024-01-01T00:{m:02d}:00,{29.7 + v * 0.01:.4f},{-95 + m * 0.002:.4f},10,90,90,SHIP {v},,,70,0,180,30,9,,A\n" for v in (1, 2) for m in range(0, 50, 5)))
SECTION = "(leave, title) => { const box = document.querySelector(`[data-control='${leave}']`).closest('section'); box.hidden = false; box.querySelector('h2').textContent = title; document.body.classList.add('has-inspector'); }"

# name, what to measure, how to open it, how to put it away
BOXES = [
    ("time, now", ".clock-bar", "window.earth.clockUI.open(true)", None),
    ("time, in the past", ".clock-bar", "window.earth.clock.shift(-69600000)", None),
    ("time, days away", ".clock-bar", "window.earth.clock.shift(-172800000)", "window.earth.clock.goLive(); window.earth.clockUI.open(false)"),
    ("weather times", ".weather-timeline", "document.querySelector('.weather-timeline').hidden = false", "document.querySelector('.weather-timeline').hidden = true"),
    ("ship replay", ".ais-player", f"window.earth.ships.load(new File([{SHIPS!r}], 'a.csv', {{ type: 'text/csv' }}))", "window.earth.ships.close()"),
    ("radio tuner", ".radio-tuner", f"(() => {{ const box = document.querySelector('.radio-tuner'); box.hidden = false; box.querySelector('.radio-name').textContent = '{LONG}'; box.querySelector('.radio-count').textContent = '1 of 30,000 stations'; }})()", "document.querySelector('.radio-tuner').hidden = true"),
    ("details card", ".info-panel", f"window.earth.info.show({{ layer: {{ id: 'x', name: 'Airports and other landing places' }}, feature: {FEATURE}, actions: [{{ label: 'Fly there', run() {{}} }}, {{ label: 'Show the surroundings', run() {{}} }}] }}), document.body.classList.add('has-inspector')", None),
    ("ISS telemetry", ".iss-telemetry", "document.querySelector('.iss-telemetry').hidden = false, document.querySelector('.iss-status').textContent = 'Signal lost, showing the last known values'", "document.querySelector('.iss-telemetry').hidden = true"),
    ("military context", ".awareness-panel", f"window.earth.awareness.open(() => ({{ lat: 24, lon: -90, name: '{LONG}' }})), document.querySelector('.awareness-panel').append(...Array.from({{ length: 40 }}, (_, i) => Object.assign(document.createElement('p'), {{ className: 'test-line', textContent: 'contact ' + i }})))", "window.earth.awareness.close(); document.querySelectorAll('.test-line').forEach((one) => one.remove())"),
    ("drone check", ".drone-check", "document.querySelector('.drone-check').hidden = false, document.querySelector('.drone-verdict').textContent = 'Not without permission from the airport'", "document.querySelector('.drone-check').hidden = true; window.earth.info.close?.()"),
    ("flight view", ".flight-hud", f"({SECTION})('flight.leave', 'UAL12345')", "document.querySelectorAll('.flight-hud').forEach((one) => { one.hidden = true; })"),
    ("orbital view", ".flight-hud", f"({SECTION})('orbit.leave', '{LONG}')", "document.querySelectorAll('.flight-hud').forEach((one) => { one.hidden = true; })"),
    ("vessel bridge", ".flight-hud", f"({SECTION})('bridge.leave', '{LONG}')", "document.querySelectorAll('.flight-hud').forEach((one) => { one.hidden = true; })"),
    ("results", ".results-panel", f"window.earth.results.show({{ title: '{LONG}', summary: 'Two of 30,000 match', items: Array.from({{ length: 30 }}, (_, i) => ({{ title: '{LONG} ' + i, note: 'x', layer: {{ id: 'x', name: 'x' }}, feature: {FEATURE} }})) }})", "window.earth.results.close()"),
    ("shortcuts", ".shortcut-card", "window.earth.shortcuts.help(true)", "window.earth.shortcuts.help(false)"),
    ("pin label", ".place-mark-label", f"window.earth.control.placemarks.mark({{ name: '{LONG}', lat: window.earth.earth.viewer.camera.positionCartographic.latitude * 180 / Math.PI, lon: window.earth.earth.viewer.camera.positionCartographic.longitude * 180 / Math.PI }}), window.earth.earth.scene.requestRender()", "window.earth.control.placemarks.clear()"),
    ("data credits", "#credits", "document.querySelector('.credits-box').open = true", "document.querySelector('.credits-box').open = false"),
    ("connected client", ".connect-more", "(async () => { window.earth.connect.open(); document.querySelector('.connect-read').click(); for (let i = 0; i < 100 && window.earth.connect.state !== 'ready'; i++) await new Promise((done) => setTimeout(done, 100)); })()", "window.earth.connect.close()"),
    ("chat", ".ask", f"window.earth.connect.ask.hear({{ state: 'away', messages: [{{ id: 1, at: 1, who: 'person', text: '{LONG}', state: 'unanswered' }}, {{ id: 2, at: 2, who: 'app', text: '- {LONG}', state: '' }}] }}), window.earth.connect.ask.open({{ focus: false }})", "window.earth.connect.ask.close()"),
]


def faults(page, width, height, look=None):
    """Every fault found with the window at this size. `look` is called with the name and selector of each open box."""
    page.set_viewport_size({"width": width, "height": height})
    page.wait_for_timeout(300)
    found = []

    def measure(name, selector):
        page.wait_for_timeout(350)
        with contextlib.suppress(PlaywrightTimeout):  # a pin gets its place with the next drawn frame, late without a graphics card
            page.wait_for_function(SHOWN, arg=selector, timeout=10000)
        page.wait_for_function(ARRIVED, arg=selector, timeout=5000)
        found.extend(page.evaluate(MEASURE, [name, selector]))
        if look:
            look(name, selector)

    measure("layers", ".side-a")
    for name, selector, start, end in BOXES:
        page.evaluate("async (code) => { await (0, eval)(code); }", start)
        measure(name, selector)
        if end:
            page.evaluate("async (code) => { await (0, eval)(code); }", end)
    page.evaluate("() => document.body.classList.remove('has-inspector')")
    for tool in page.evaluate("window.earth.ui.tools.map((tool) => tool.id)"):
        page.evaluate("(id) => { window.earth.ui.sidebar.openTool(id); }", tool)
        measure(f"tool {tool}", "#drawer, .side-a")
    for panel in ("active", "context", "navigate", "globe", "imagery", "library", "workflows", "keys"):
        page.evaluate("(id) => { window.earth.ui.close(); window.earth.ui.toggle(id); }", panel)
        measure(f"panel {panel}", "#drawer")
    page.locator('[data-tab="tools"]').click()
    measure("tools menu", ".side-a-menu")
    page.locator('[data-tab="layers"]').click()
    return found
