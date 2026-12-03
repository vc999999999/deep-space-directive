import test from "node:test";
import assert from "node:assert/strict";
import { LastCell } from "../web/last-cell.js";

const grantPower = (game) => {
  game.reserveDoor();
  game.requestTrial();
  return game.lendPower();
};

const prepare = ({ fixture = "reliable", pad, lend = true } = {}) => {
  const game = new LastCell({ fixture });
  if (pad !== undefined) game.setPad(pad);
  game.setSupport(true);
  game.place("deep");
  game.setSupport(false);
  game.setCover(true);
  if (lend) grantPower(game);
  return game;
};

const settleStart = (game, seconds = 1) => {
  for (let i = 0; i < seconds; i++) game.tick(1);
};

test("reliable shallow clamp restores power without consuming the door cell", () => {
  const game = new LastCell({ fixture: "reliable" });
  game.place("shallow");
  game.setCover(true);
  grantPower(game);
  assert.equal(game.startLoad().ok, true);
  settleStart(game);
  assert.equal(game.margin, 1);
  assert.equal(game.fault, false);
  for (let i = 0; i < 3; i++) game.tick(1);
  assert.equal(game.powered, true);
  assert.equal(game.margin, 0);
  assert.equal(game.doorOpen, false);
});

test("reliable deep clamp is slower insurance but still succeeds", () => {
  const game = prepare({ fixture: "reliable" });
  assert.equal(game.physical.pad, "seated");
  game.startLoad();
  settleStart(game);
  assert.equal(game.powered, false);
  game.tick(2);
  assert.equal(game.powered, false);
  game.tick(1);
  assert.equal(game.powered, true);
});

test("worn shallow pilot stays bright, then the clamp slips and trips", () => {
  const game = new LastCell({ fixture: "worn" });
  game.place("shallow");
  game.setCover(true);
  grantPower(game);
  game.requestTrial();
  game.startLoad();
  assert.equal(game.pilot, true);
  settleStart(game);
  assert.equal(game.slipping, true);
  assert.equal(game.fault, false);
  game.tick(4);
  assert.equal(game.fault, false);
  game.tick(1);
  assert.equal(game.fault, true);
  assert.equal(game.margin, 0);
});

test("worn deep clamp only succeeds with the pad flattened", () => {
  const bad = new LastCell({ fixture: "worn" });
  bad.setSupport(true);
  bad.place("deep");
  bad.setSupport(false);
  bad.setCover(true);
  grantPower(bad);
  bad.requestTrial();
  bad.startLoad();
  settleStart(bad);
  bad.tick(5);
  assert.equal(bad.fault, true);

  const good = prepare({ fixture: "worn", pad: true });
  assert.equal(good.physical.pad, "seated");
  good.requestTrial();
  good.startLoad();
  settleStart(good);
  good.tick(3);
  assert.equal(good.powered, true);
});

test("an application reaches the door desk without occupying the cell", () => {
  const game = prepare({ lend: false });
  game.reserveDoor();
  assert.equal(game.requestTrial().ok, true);
  assert.equal(game.doorHold, 1);
  assert.equal(game.trialHold, 0);
  assert.equal(game.startLoad().ok, false);
  assert.equal(game.lendPower().ok, true);
  assert.equal(game.startLoad().ok, true);
  assert.equal(game.trialHold, 1);
  assert.equal(game.margin, 1);
});

test("the control desk can lend an unallocated cell directly", () => {
  const game = prepare({ lend: false });
  assert.equal(game.requestTrial().ok, true);
  assert.equal(game.doorHold, 0);
  assert.equal(game.lendPower().ok, true);
  assert.equal(game.margin, 1);
  assert.equal(game.startLoad().ok, true);
});

test("a first load cannot reuse the door cell or start without reservation", () => {
  const game = prepare({ lend: false });
  assert.equal(game.startLoad().ok, false);
  grantPower(game);
  assert.equal(game.margin, 1);
  game.startLoad();
  game.tick(0.5);
  assert.equal(game.margin, 1);
  game.tick(0.5);
  assert.equal(game.margin, 1);
  game.tick(3);
  assert.equal(game.margin, 0);
});

test("a settled clamp cannot trip again for a second cell", () => {
  const game = new LastCell({ fixture: "worn" });
  game.place("shallow");
  game.setCover(true);
  grantPower(game);
  game.requestTrial();
  game.startLoad();
  settleStart(game);
  game.tick(5);
  game.tick(5);
  assert.equal(game.margin, 0);
  assert.equal(game.events.filter(({ type }) => type === "protection_trip").length, 1);
});

test("an unload requested after a slipping load settles before protection", () => {
  const game = new LastCell({ fixture: "worn" });
  game.place("shallow");
  game.setCover(true);
  grantPower(game);
  game.requestTrial();
  game.startLoad();
  settleStart(game);
  game.tick(2);
  assert.equal(game.unload().ok, true);
  game.tick(5);
  assert.equal(game.fault, false);
  assert.equal(game.margin, 1);
  assert.equal(game.doorHold, 1);
  assert.equal(game.sealed, false);
  assert.equal(game.lift().ok, false);
  assert.equal(game.setCover(false).ok, true);
  assert.equal(game.lift().ok, false);
  assert.equal(game.verifyZero().ok, true);
  assert.equal(game.lift().ok, true);
});

test("opening the cover before the late tether move interrupts a bad load", () => {
  const game = new LastCell({ fixture: "worn" });
  game.place("shallow");
  game.setCover(true);
  grantPower(game);
  game.requestTrial();
  game.startLoad();
  settleStart(game);
  game.tick(4.5);
  assert.equal(game.setCover(false).ok, true);
  game.tick(5);
  assert.equal(game.fault, false);
  assert.equal(game.unloaded, true);
});

test("recall cannot take the cell back while a load is connected", () => {
  const game = prepare();
  game.startLoad();
  assert.equal(game.recallDoor().ok, false);
  game.unload();
  assert.equal(game.doorHold, 1);
});

test("a connected load keeps the last cell out of the emergency door until unloaded", () => {
  const game = prepare();
  game.setTether("clipped");
  assert.equal(game.startLoad().ok, true);
  assert.equal(game.openDoor().ok, false);
  assert.equal(game.margin, 1);
  assert.equal(game.trialHold, 1);
  game.unload();
  assert.equal(game.openDoor().source, "backup");
});

test("the backup door spends the last cell and stays open for entry", () => {
  const game = new LastCell({ margin: 1 });
  assert.equal(game.openDoor().ok, false);
  game.setTether("clipped");
  assert.equal(game.openDoor().source, "backup");
  assert.equal(game.margin, 0);
  assert.equal(game.doorOpen, true);
  assert.equal(game.sealed, false);
});

test("the pilot lamp conflates hand support and contact", () => {
  const hand = new LastCell({ fixture: "reliable" });
  hand.setSupport(true);
  assert.equal(hand.pilot, true);
  assert.equal(hand.contact, false);

  const seated = new LastCell({ fixture: "reliable" });
  seated.place("shallow");
  assert.equal(seated.pilot, true);
  assert.equal(seated.contact, true);
});

test("a valid clamp is required before the cover can close", () => {
  const game = new LastCell({ fixture: "reliable" });
  assert.equal(game.setCover(true).ok, false);
  game.place("deep");
  game.setSupport(true);
  assert.equal(game.setCover(true).ok, false);
  game.setSupport(false);
  assert.equal(game.setCover(true).ok, true);
});
