<template>
  <div style="display: none">
    <slot v-if="ready && selected" v-bind="selected" />
  </div>
</template>

<script>
import { findRealParent } from "vue2-leaflet";

import LocationPointsLayer from "@/locationPointsLayer";

/**
 * Draws a large number of locations as circles.
 *
 * Unlike one LCircleMarker per location, this neither needs a Vue component
 * nor a DOM element for each of them. The default slot can contain a popup,
 * which is shared by all points and receives the clicked location together
 * with its user and device.
 */
export default {
  props: {
    /** Location history, by user and device */
    locationHistory: {
      type: Object,
      default: () => ({}),
    },
    circleMarker: {
      type: Object,
      default: () => ({}),
    },
  },
  data() {
    return {
      ready: false,
      selected: null,
    };
  },
  watch: {
    locationHistory() {
      this.update();
    },
  },
  mounted() {
    this.parentContainer = findRealParent(this.$parent);
    this.map = this.parentContainer.mapObject;
    // Use Leaflet's defaults for options which are not set
    const style = Object.fromEntries(
      Object.entries(this.circleMarker).filter(
        ([, value]) => value !== null && value !== undefined
      )
    );
    this.mapObject = new LocationPointsLayer(style);
    this.update();
    this.parentContainer.addLayer(this);
    if (style.interactive !== false)
      this.map.on({ click: this.select, mousemove: this.updateCursor });
    this.ready = true;
  },
  beforeDestroy() {
    this.map.off({ click: this.select, mousemove: this.updateCursor });
    this.map.getContainer().style.cursor = "";
    this.parentContainer.removeLayer(this);
  },
  methods: {
    update() {
      this.devices = Object.entries(this.locationHistory).flatMap(
        ([user, devices]) =>
          Object.entries(devices).map(([device, locations]) => ({
            user,
            device,
            locations,
          }))
      );
      this.mapObject.setLocations(
        this.devices.flatMap(({ locations }) => locations)
      );
      this.updateSelected();
    },
    /**
     * Keep the popup open if the selected location still exists after the
     * locations have changed, close it otherwise.
     */
    updateSelected() {
      if (!this.selected) return;
      const { user, device, location } = this.selected;
      const { tst, lat, lon } = location;
      const found = (this.locationHistory[user]?.[device] || []).find(
        (l) => l.tst === tst && l.lat === lat && l.lon === lon
      );
      this.selected = found ? { user, device, location: found } : null;
      if (!found) this.mapObject.closePopup();
    },
    findIndex({ latlng, originalEvent }) {
      // Unlike others, the scale control doesn't keep events from the map
      if (originalEvent.target.closest(".leaflet-control")) return -1;
      return this.mapObject.findIndex(latlng);
    },
    select(event) {
      let index = this.findIndex(event);
      if (index === -1) return;
      for (const { user, device, locations } of this.devices) {
        if (index < locations.length) {
          this.selected = { user, device, location: locations[index] };
          break;
        }
        index -= locations.length;
      }
      // Wait for the content, it's needed for the popup's size and position
      const { lat, lon } = this.selected.location;
      this.$nextTick(() => this.mapObject.openPopup([lat, lon]));
    },
    updateCursor(event) {
      if (this.map.dragging.moving()) return;
      this.map.getContainer().style.cursor =
        this.findIndex(event) === -1 ? "" : "pointer";
    },
  },
};
</script>
