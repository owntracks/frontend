import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

// jsdom neither supports SVG nor canvas nor layout. This has to happen before
// Leaflet is loaded, as that's when it checks for SVG support.
const drawImage = vi.hoisted(() => {
  SVGSVGElement.prototype.createSVGRect = () => ({});
  const drawImage = vi.fn();
  const context = new Proxy(
    { drawImage },
    { get: (target, key) => target[key] || (() => {}), set: () => true }
  );
  HTMLCanvasElement.prototype.getContext = () => context;
  window.scrollTo = () => {};
  const size = { get: () => 1000 };
  Object.defineProperty(HTMLElement.prototype, "clientWidth", size);
  Object.defineProperty(HTMLElement.prototype, "clientHeight", size);
  return drawImage;
});

import L from "leaflet";
import Vue from "vue";

import config from "@/config";
import i18n from "@/i18n";
import LocationPointsLayer from "@/locationPointsLayer";
import store from "@/store";
import * as types from "@/store/mutation-types";

const LAYERS = ["heatmap", "last", "line", "poi", "points"];

const wait = (ms = 50) => new Promise((resolve) => setTimeout(resolve, ms));

const createLocations = (count) =>
  Array.from({ length: count }, (_, i) => ({
    topic: "owntracks/alice/phone",
    lat: 52 + (i % 100) * 0.01,
    lon: 13,
    tst: i,
    addr: `Address ${i}`,
  }));

const setHistory = (alice, bob = []) =>
  store.commit(types.SET_LOCATION_HISTORY, {
    alice: { phone: alice },
    bob: { phone: bob },
  });

const showLayers = (...layers) =>
  LAYERS.forEach((layer) =>
    store.commit(types.SET_MAP_LAYER_VISIBILITY, {
      layer,
      visibility: layers.includes(layer),
    })
  );

const getPopups = () =>
  [...document.querySelectorAll(".leaflet-popup")].map((e) => e.textContent);

describe("Map", () => {
  let vm, map, errors;

  beforeEach(async () => {
    // Used as a global by LCustomMarker
    window.L = L;
    const { default: MapView } = await import("@/views/Map.vue");
    errors = [];
    Vue.config.errorHandler = (error) => errors.push(error);
    Vue.prototype.$config = config;
    setHistory([]);
    showLayers();
    const element = document.body.appendChild(document.createElement("div"));
    vm = new Vue({ store, i18n, render: (h) => h(MapView) }).$mount(element);
    await wait();
    map = vm.$children[0].$refs.map.mapObject;
  });

  afterEach(() => {
    vm.$destroy();
    document.body.innerHTML = "";
    expect(errors).toEqual([]);
  });

  const click = async (element, { lat, lon }) => {
    const { x, y } = map.latLngToContainerPoint([lat, lon]);
    ["mousedown", "mouseup", "click"].forEach((type) =>
      element.dispatchEvent(
        new MouseEvent(type, { bubbles: true, clientX: x, clientY: y })
      )
    );
    await wait();
  };

  const getLayer = () => {
    const layers = [];
    map.eachLayer((l) => l instanceof LocationPointsLayer && layers.push(l));
    expect(layers).toHaveLength(1);
    return layers[0];
  };

  // Where points are drawn, relative to the map
  const getDrawnPoints = () => {
    const canvas = map.getPane("locationPoints").querySelector("canvas");
    const offset = L.DomUtil.getPosition(canvas);
    return drawImage.mock.calls.map(([sprite, x, y]) =>
      map.layerPointToContainerPoint([
        x + sprite.width / 2 + offset.x,
        y + sprite.height / 2 + offset.y,
      ])
    );
  };

  const clickPoint = (location) => click(map.getContainer(), location);

  const showPoints = async (alice, bob) => {
    setHistory(alice, bob);
    showLayers("points", "poi");
    await wait();
    map.setView([52.01, 13], 12, { animate: false });
    await wait();
  };

  test("doesn't exceed the call stack size with many locations", async () => {
    setHistory(createLocations(400000));
    await wait();
    expect(errors).toEqual([]);
  });

  test("shows one popup with the clicked location", async () => {
    const alice = createLocations(3);
    const bob = [{ ...alice[0], lon: 13.05, addr: "Bob's address" }];
    await showPoints(alice, bob);
    for (const location of [alice[0], alice[2], alice[2], bob[0], alice[1]]) {
      await clickPoint(location);
      const popups = getPopups();
      // Leaflet fades out popups before removing them
      expect(popups[popups.length - 1]).toContain(location.addr);
    }
    await wait(300);
    expect(getPopups()).toHaveLength(1);
  });

  test("keeps the popup open as long as its location exists", async () => {
    const locations = createLocations(3);
    await showPoints(locations);
    await clickPoint(locations[1]);
    setHistory(createLocations(4));
    await wait(300);
    expect(getPopups()).toHaveLength(1);
    expect(getPopups()[0]).toContain("Address 1");
    setHistory(createLocations(1));
    await wait(300);
    expect(getPopups()).toHaveLength(0);
  });

  test("opens no popup when clicking next to a point", async () => {
    await showPoints(createLocations(3));
    await clickPoint({ lat: 52.005, lon: 13 });
    expect(getPopups()).toHaveLength(0);
  });

  test("shows a popup when clicking on a point of interest", async () => {
    const locations = createLocations(2);
    locations[1].poi = "Somewhere";
    await showPoints(locations);
    expect(map.getPane("tooltipPane").textContent).toContain("Somewhere");
    const circle = map.getPane("markerPane").querySelector("path");
    await click(circle, locations[1]);
    expect(getPopups()).toHaveLength(1);
    expect(getPopups()[0]).toContain("Address 1");
  });

  test("draws only visible points, and each place once", async () => {
    const here = createLocations(1);
    await showPoints([
      ...here,
      ...here,
      { ...here[0], lat: 52.02 },
      { ...here[0], lat: 60 },
    ]);
    drawImage.mockClear();
    map.panBy([1, 0], { animate: false });
    expect(drawImage).toHaveBeenCalledTimes(2);
  });

  test("draws points where they are", async () => {
    const locations = createLocations(3);
    await showPoints(locations);
    for (const move of [
      () => map.panBy([70, 30], { animate: false }),
      () => map.setZoom(11, { animate: false }),
    ]) {
      drawImage.mockClear();
      move();
      const points = getDrawnPoints().reverse();
      expect(points).toHaveLength(3);
      points.forEach((point, i) => {
        const { lat, lon } = locations[i];
        const expected = map.latLngToContainerPoint([lat, lon]);
        expect(point.distanceTo(expected)).toBeLessThan(2);
      });
    }
  });

  test("draws new locations without moving the map", async () => {
    await showPoints(createLocations(1));
    // New locations are moved into view, which would also draw them
    vi.spyOn(map, "fitBounds").mockReturnValue(map);
    drawImage.mockClear();
    setHistory(createLocations(3));
    await wait();
    expect(drawImage).toHaveBeenCalledTimes(3);
  });

  test("draws once per movement", async () => {
    await showPoints(createLocations(1));
    for (const move of [
      () => map.panBy([10, 0], { animate: false }),
      () => map.setZoom(13, { animate: false }),
      () => map.setView([52, 13], 12, { animate: false }),
    ]) {
      drawImage.mockClear();
      move();
      // The new position gets back to the map via the store
      await wait(300);
      expect(drawImage).toHaveBeenCalledTimes(1);
    }
  });

  test("draws new locations correctly while zooming", async () => {
    await showPoints(createLocations(1));
    drawImage.mockClear();
    getLayer()._updatePaths();
    const zoom = vi.spyOn(map, "getZoom").mockReturnValue(15);
    getLayer()._updatePaths();
    zoom.mockRestore();
    const [before, after] = drawImage.mock.calls;
    expect(after.slice(1)).toEqual(before.slice(1));
  });

  test("selects the newest of multiple points in the same place", async () => {
    const [first, second] = createLocations(2);
    await showPoints([first, { ...second, lat: first.lat }]);
    await clickPoint(first);
    expect(getPopups()[0]).toContain("Address 1");
  });

  test("opens the popup at the point, not where it was clicked", async () => {
    const [location] = createLocations(1);
    await showPoints([location]);
    const { x, y } = map.latLngToContainerPoint([location.lat, location.lon]);
    const { lat, lng } = map.containerPointToLatLng([x + 3, y + 2]);
    await clickPoint({ lat, lon: lng });
    const { lat: popupLat, lng: popupLng } = map._popup.getLatLng();
    expect([popupLat, popupLng]).toEqual([location.lat, location.lon]);
  });

  test("skips locations without coordinates", async () => {
    const locations = createLocations(4);
    delete locations[1].lat;
    delete locations[1].lon;
    locations[2].lat = null;
    await showPoints(locations);
    drawImage.mockClear();
    map.panBy([1, 0], { animate: false });
    expect(drawImage).toHaveBeenCalledTimes(2);
    await clickPoint(locations[3]);
    expect(getPopups()[0]).toContain("Address 3");
  });

  test("ignores clicks on controls", async () => {
    const locations = createLocations(1);
    await showPoints(locations);
    const scale = document.querySelector(".leaflet-control-scale");
    await click(scale, locations[0]);
    expect(getPopups()).toHaveLength(0);
  });

  test("opens no popup if points are not interactive", async () => {
    vm.$children[0].circleMarker.interactive = false;
    const locations = createLocations(1);
    await showPoints(locations);
    await clickPoint(locations[0]);
    expect(getPopups()).toHaveLength(0);
  });

  test("removes everything when hiding the points", async () => {
    const count = () => {
      let layers = 0;
      map.eachLayer(() => layers++);
      const listeners = ["click", "mousemove", "moveend", "viewreset"].map(
        (type) => (map._events[type] || []).length
      );
      return [layers, ...listeners];
    };
    const before = count();
    await showPoints(createLocations(1));
    expect(count()).not.toEqual(before);
    showLayers();
    await wait();
    expect(count()).toEqual(before);
    expect(map.getPane("locationPoints").children).toHaveLength(0);
  });

  test("ignores unset circle marker options", async () => {
    vm.$children[0].circleMarker.fillOpacity = null;
    await showPoints(createLocations(1));
    // Leaflet's default
    expect(getLayer()._style.fillOpacity).toBe(0.2);
    expect(getLayer()._style.radius).toBe(config.map.circleMarker.radius);
  });
});
