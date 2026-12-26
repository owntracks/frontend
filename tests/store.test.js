import { describe, expect, test } from "vitest";
import Vue from "vue";

import store from "@/store";
import * as types from "@/store/mutation-types";

const createHistory = (count) => ({
  alice: {
    phone: Array.from({ length: count }, (_, i) => ({
      lat: 52 + i * 1e-5,
      lon: 13,
      tst: i,
    })),
  },
  bob: { phone: [{ lat: 48, lon: 2, tst: 0 }], tablet: [] },
});

describe("location history", () => {
  test("getters return all coordinates", () => {
    store.commit(types.SET_LOCATION_HISTORY, createHistory(3));
    const { filteredLocationHistoryLatLngs, filteredLocationHistory } =
      store.getters;
    expect(filteredLocationHistory.alice.phone).toHaveLength(3);
    expect(filteredLocationHistoryLatLngs).toHaveLength(4);
    expect(
      store.getters.filteredLocationHistoryLatLngGroups.map((g) => g.length)
    ).toEqual([3, 1, 0]);
  });

  test("getters update when a new history is loaded", () => {
    store.commit(types.SET_LOCATION_HISTORY, createHistory(3));
    expect(store.getters.filteredLocationHistoryLatLngs).toHaveLength(4);
    store.commit(types.SET_LOCATION_HISTORY, createHistory(5));
    expect(store.getters.filteredLocationHistoryLatLngs).toHaveLength(6);
  });

  test("getters return frozen coordinates", () => {
    store.commit(types.SET_LOCATION_HISTORY, createHistory(3));
    const { getters } = store;
    [
      getters.filteredLocationHistory.alice.phone,
      getters.filteredLocationHistoryLatLngs,
      ...getters.filteredLocationHistoryLatLngGroups,
    ].forEach((array) => expect(Object.isFrozen(array)).toBe(true));
  });

  test("individual locations are not made reactive", () => {
    store.commit(types.SET_LOCATION_HISTORY, createHistory(3));
    const locations = store.state.locationHistory.alice.phone;
    expect(locations.__ob__).toBeUndefined();
    expect(locations[0].__ob__).toBeUndefined();
    expect(Vue.observable({}).__ob__).toBeDefined();
  });
});
