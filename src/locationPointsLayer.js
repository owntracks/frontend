import L from "leaflet";

// Points closer than this many pixels are indistinguishable, only draw one
const CELL_SIZE = 2;

/**
 * Draw a single point which can then be copied to wherever it's needed, which
 * is a lot faster than drawing a new circle each time.
 *
 * @param {Object} options Leaflet path options
 * @param {Number} ratio Device pixels per CSS pixel
 * @returns {HTMLCanvasElement} Canvas with the point in its center
 */
const createSprite = (options, ratio) => {
  const { radius, weight, stroke, fill } = options;
  const size = Math.ceil(2 * radius + (stroke ? weight : 0)) + 2;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = Math.ceil(size * ratio);
  const context = canvas.getContext("2d");
  context.scale(ratio, ratio);
  context.lineCap = options.lineCap;
  context.lineDashOffset = Number(options.dashOffset) || 0;
  context.beginPath();
  context.arc(size / 2, size / 2, radius, 0, Math.PI * 2);
  if (fill) {
    context.globalAlpha = options.fillOpacity;
    context.fillStyle = options.fillColor || options.color;
    context.fill();
  }
  if (stroke && weight > 0) {
    context.globalAlpha = options.opacity;
    context.strokeStyle = options.color;
    context.lineWidth = weight;
    context.setLineDash(
      options.dashArray ? String(options.dashArray).split(/[, ]+/) : []
    );
    context.stroke();
  }
  return canvas;
};

/**
 * Leaflet layer for displaying a very large number of equally styled points.
 *
 * L.Canvas needs an object for each point and draws every single one of them
 * whenever the map is moved or zoomed. This only draws points which are
 * visible, and only one of those which are on top of each other.
 */
export default L.Renderer.extend({
  options: { pane: "locationPoints" },

  /**
   * @param {Object} style Leaflet circle marker options
   * @param {Object} [options] Leaflet renderer options
   */
  initialize(style, options) {
    L.Renderer.prototype.initialize.call(this, options);
    // Includes inherited options, i.e. Leaflet's defaults
    this._style = L.extend({}, L.CircleMarker.prototype.options, style);
    this._points = new Float64Array(0);
  },

  onAdd(map) {
    if (!map.getPane(this.options.pane)) {
      // Above lines and circles (400), below markers (600)
      const pane = map.createPane(this.options.pane);
      pane.style.zIndex = 450;
      // Clicks are handled by the map
      pane.style.pointerEvents = "none";
    }
    L.Renderer.prototype.onAdd.call(this);
    this._updatePaths();
  },

  /**
   * @param {{lat: Number, lon: Number}[]} locations Locations to display
   */
  setLocations(locations) {
    // Project once, only scaling and translation depend on the map view
    const crs = L.CRS.EPSG3857;
    this._points = new Float64Array(locations.length * 2);
    locations.forEach(({ lat, lon }, i) => {
      // Keep the index of locations without valid coordinates, but as NaN is
      // never inside of anything they are neither drawn nor found
      const isValid = isFinite(parseFloat(lat)) && isFinite(parseFloat(lon));
      const { x, y } = isValid
        ? crs.latLngToPoint(L.latLng(lat, lon), 0)
        : { x: NaN, y: NaN };
      this._points[2 * i] = x;
      this._points[2 * i + 1] = y;
    });
    if (this._map) this._updatePaths();
  },

  /**
   * Find the topmost point at a position.
   *
   * @param {L.LatLng} latLng Position
   * @returns {Number} Index of the location, -1 if there is none
   */
  findIndex(latLng) {
    const { radius, weight, stroke } = this._style;
    const { x, y } = this._map.latLngToLayerPoint(latLng);
    const scale = this._map.getZoomScale(this._map.getZoom(), 0);
    const origin = this._map.getPixelOrigin();
    const tolerance = radius + (stroke ? weight / 2 : 0);
    // Compare unscaled coordinates to not have to convert each point
    const px = (x + origin.x) / scale;
    const py = (y + origin.y) / scale;
    const max = (tolerance / scale) ** 2;
    for (let i = this._points.length - 2; i >= 0; i -= 2) {
      const dx = this._points[i] - px;
      const dy = this._points[i + 1] - py;
      if (dx * dx + dy * dy <= max) return i / 2;
    }
    return -1;
  },

  _initContainer() {
    this._container = document.createElement("canvas");
    this._context = this._container.getContext("2d");
  },

  _destroyContainer() {
    L.DomUtil.remove(this._container);
    delete this._container;
    delete this._context;
    delete this._view;
  },

  _update() {
    if (this._map._animatingZoom && this._bounds) return;
    L.Renderer.prototype._update.call(this);
    // This also resets the scale set by zoom animations
    L.DomUtil.setPosition(this._container, this._bounds.min);

    const size = this._bounds.getSize();
    const topLeft = this._map.getPixelOrigin().add(this._bounds.min);
    const ratio = window.devicePixelRatio || 1;
    // Leaflet and vue2-leaflet cause multiple updates per movement, don't draw
    // the same again
    const view = [this._zoom, topLeft.x, topLeft.y, size.x, size.y, ratio];
    if (String(view) === String(this._view)) return;
    this._view = view;
    // The map can already be at another zoom level when drawing
    this._scale = this._map.getZoomScale(this._zoom, 0);
    this._topLeft = topLeft;
    this._ratio = ratio;
    this._container.width = Math.round(size.x * this._ratio);
    this._container.height = Math.round(size.y * this._ratio);
    this._container.style.width = `${size.x}px`;
    this._container.style.height = `${size.y}px`;
    this.fire("update");
  },

  _updatePaths() {
    const size = this._bounds.getSize();
    const scale = this._scale;
    const sprite = createSprite(this._style, this._ratio);
    const spriteSize = sprite.width / this._ratio;
    const margin = Math.ceil(spriteSize / 2);
    const columns = Math.ceil((size.x + 2 * margin) / CELL_SIZE);
    const rows = Math.ceil((size.y + 2 * margin) / CELL_SIZE);
    const drawn = new Uint8Array(columns * rows);
    const offsetX = this._topLeft.x - margin;
    const offsetY = this._topLeft.y - margin;

    this._context.clearRect(
      0,
      0,
      this._container.width,
      this._container.height
    );
    // From last to first and behind existing content, so that the last points,
    // which are the newest ones of a device, are at the top and being kept
    this._context.globalCompositeOperation = "destination-over";
    for (let i = this._points.length - 2; i >= 0; i -= 2) {
      const x = this._points[i] * scale - offsetX;
      const y = this._points[i + 1] * scale - offsetY;
      const column = Math.floor(x / CELL_SIZE);
      const row = Math.floor(y / CELL_SIZE);
      const isVisible =
        column >= 0 && row >= 0 && column < columns && row < rows;
      if (!isVisible) continue;
      if (drawn[row * columns + column]) continue;
      drawn[row * columns + column] = 1;
      this._context.drawImage(
        sprite,
        Math.round((x - margin - spriteSize / 2) * this._ratio),
        Math.round((y - margin - spriteSize / 2) * this._ratio)
      );
    }
  },
});
