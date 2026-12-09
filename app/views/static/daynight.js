// Day and night: shades the night side of the Earth from the Sun's real position, with soft
// civil, nautical and astronomical twilight bands and a faint warm glow along the terminator.
// Redrawn every minute. The shade is an image in Web Mercator, so like the basemap it stops at
// about 85° latitude.

const SIZE = 512;
const MERCATOR_LIMIT = 85.0511287798;
const STORE = "panopta.daynight";
const DEG = Math.PI / 180;

/** Subsolar point (where the Sun is overhead) at a moment, accurate to about 0.1°. */
export function subsolarPoint(date = new Date()) {
  const days = date.getTime() / 86400000 - 10957.5; // days since J2000.0 (2000-01-01 12:00 UTC)
  const anomaly = (357.529 + 0.98560028 * days) * DEG;
  const meanLongitude = 280.459 + 0.98564736 * days;
  const longitude = (meanLongitude + 1.915 * Math.sin(anomaly) + 0.02 * Math.sin(2 * anomaly)) * DEG;
  const obliquity = (23.439 - 0.00000036 * days) * DEG;
  const rightAscension = Math.atan2(Math.cos(obliquity) * Math.sin(longitude), Math.cos(longitude)) / DEG;
  const declination = Math.asin(Math.sin(obliquity) * Math.sin(longitude)) / DEG;
  const siderealHours = 18.697374558 + 24.06570982441908 * days;
  const lon = ((rightAscension - siderealHours * 15) % 360 + 540) % 360 - 180;
  return { lon, lat: declination };
}

const smooth = (edge0, edge1, x) => {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
};

function paint(context, image, date) {
  const sun = subsolarPoint(date);
  const sinDec = Math.sin(sun.lat * DEG);
  const cosDec = Math.cos(sun.lat * DEG);
  const data = image.data;
  // Longitude terms are the same down every column; latitude terms across every row.
  const cosHour = new Float32Array(SIZE);
  for (let x = 0; x < SIZE; x++) cosHour[x] = Math.cos(((x + 0.5) / SIZE * 360 - 180 - sun.lon) * DEG);
  for (let y = 0; y < SIZE; y++) {
    const lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * (y + 0.5) / SIZE)));
    const a = Math.sin(lat) * sinDec;
    const b = Math.cos(lat) * cosDec;
    for (let x = 0; x < SIZE; x++) {
      const altitude = Math.asin(Math.max(-1, Math.min(1, a + b * cosHour[x]))) / DEG;
      // 0 in daylight (Sun above about +1°), 1 in full night (below -18°).
      const night = smooth(1, -18, altitude);
      // Warm glow strongest around sunset and sunrise (Sun near -2°), gone by -8°.
      const glow = Math.max(0, 1 - Math.abs(altitude + 2) / 6) * (1 - night * 0.6);
      const i = (y * SIZE + x) * 4;
      data[i] = 4 + 120 * glow;
      data[i + 1] = 8 + 46 * glow;
      data[i + 2] = 24 + 10 * glow;
      data[i + 3] = 255 * Math.min(0.82, 0.74 * night + 0.16 * glow);
    }
  }
  context.putImageData(image, 0, 0);
  return sun;
}

export function mountDayNight(map, globe) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = SIZE;
  const context = canvas.getContext("2d");
  const image = context.createImageData(SIZE, SIZE);
  const corners = [[-180, MERCATOR_LIMIT], [180, MERCATOR_LIMIT], [180, -MERCATOR_LIMIT], [-180, -MERCATOR_LIMIT]];
  const toggle = document.querySelector("#daynight");
  let timer;
  let override; // a moment other than now, e.g. from the weather timeline

  function draw() {
    const sun = paint(context, image, override ?? new Date());
    const url = canvas.toDataURL("image/png");
    const source = map.getSource("daynight");
    if (source) source.updateImage({ url, coordinates: corners });
    else {
      map.addSource("daynight", { type: "image", url, coordinates: corners });
      map.addLayer({ id: "daynight", type: "raster", source: "daynight",
        paint: { "raster-fade-duration": 0, "raster-resampling": "linear", "raster-opacity": 1 } },
        // Above the country fills (which otherwise hide it on the globe), below grid, borders and data.
        map.getLayer("graticule") ? "graticule" : undefined);
    }
    globe.sun = sun;
  }

  function setEnabled(on) {
    localStorage.setItem(STORE, on ? "1" : "0");
    clearInterval(timer);
    if (on) {
      draw();
      map.setLayoutProperty("daynight", "visibility", "visible");
      timer = setInterval(draw, 60000);
    } else if (map.getLayer("daynight")) {
      map.setLayoutProperty("daynight", "visibility", "none");
    }
  }

  const enabled = localStorage.getItem(STORE) !== "0";
  if (toggle) {
    toggle.checked = enabled;
    toggle.disabled = false;
    toggle.addEventListener("change", () => setEnabled(toggle.checked));
  }
  setEnabled(enabled);

  globe.dayNight = {
    /** Show the light at another moment (a Date), or pass nothing to follow the clock again. */
    at(date) { override = date ?? undefined; if (map.getLayer("daynight") && toggle?.checked !== false) draw(); },
  };
}
