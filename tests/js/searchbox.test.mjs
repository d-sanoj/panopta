// The search box: which words are a numbered address, to be looked up only once they are submitted.
import { test } from "node:test";
import assert from "node:assert/strict";
import { addressQuery } from "../../app/views/static/earth/net.js";

test("numbered addresses are distinct from map commands and coordinates", () => {
  for (const text of ["1600 Pennsylvania Ave NW, Washington DC", "12A High St", "10-14 Baker Road"]) assert.equal(addressQuery(text), true);
  for (const text of ["40 N, 74 W", "32.5, -96.5", "5 fastest aircraft", "150 km of Dallas", "5 flights in India"]) assert.equal(addressQuery(text), false);
});
